import { advanceRevision, ConnectionSettings, type Settings } from "../host/connection-settings.js";
import { ModelProviders } from "../host/providers.js";
import { HostService } from "../host/service.js";
import { AppError } from "../shared/errors.js";
import { normalizeGlossary } from "../shared/glossary.js";
import type { ExtensionRequest, LocalRoute } from "../shared/protocol.js";
import { record, validateCommand } from "../shared/validation.js";
import { LOCAL_ROUTE, localAccess, localModel, loopbackBase, loopbackPort } from "./loopback.js";

type Change = Extract<ExtensionRequest, { type: "local.change" }>;
type LocalRecord = Omit<LocalRoute,"access"> & Pick<Settings,
  "revision" | "cacheParent" | "targetLanguage" | "parallelism" | "glossary" | "customReasoningEffort"> & { acquired: boolean };

function unavailable() {
  return new AppError("INVALID_CONFIG", "直连仅支持本机免密模型。");
}

function preferences(saved: LocalRecord): Settings {
  return {
    provider: "custom", chatgptModel: "", apiKey: "",
    customBaseUrl: loopbackBase(saved.port), customModel: saved.model,
    revision: saved.revision, cacheParent: saved.cacheParent, glossary: normalizeGlossary(saved.glossary ?? ""),
    targetLanguage: saved.targetLanguage ?? "zh-CN", parallelism: saved.parallelism,
    customReasoningEffort: saved.customReasoningEffort ?? "auto",
  };
}

/** Only the worker writes this record. Neither a general endpoint nor a
 * credential can be supplied via the page/reader translation protocols. */
export class LocalConnection extends ConnectionSettings {
  private writes = Promise.resolve();
  private constructor(private saved: LocalRecord) { super(); }

  static async load() {
    const saved: unknown = (await chrome.storage.local.get(LOCAL_ROUTE))[LOCAL_ROUTE];
    if (saved === undefined) {
      return new LocalConnection({ active:false, acquired:false, revision:"", port:11434, model:"" });
    }
    if (!record(saved) || typeof saved.active !== "boolean" || typeof saved.acquired !== "boolean"
      || typeof saved.revision !== "string" || !saved.revision.startsWith("direct-")
      || typeof saved.port !== "number" || typeof saved.model !== "string") throw unavailable();
    const stored = saved as unknown as LocalRecord;
    localModel(stored.model);
    const settings = preferences(stored);
    validateCommand({ type:"settings.save", settings });
    return new LocalConnection(stored);
  }

  get active() { return this.saved.active; }
  get stamp() { return this.saved.revision; }
  get acquired() { return this.saved.acquired; }

  async describe(): Promise<LocalRoute> {
    const { active, port, model } = this.saved;
    return { active, port, model, access:await localAccess() };
  }

  async read(): Promise<Settings> {
    if (!this.active) throw unavailable();
    return preferences(this.saved);
  }

  private transaction<T>(change: () => Promise<T>) {
    const next = this.writes.then(change);
    this.writes = next.then(() => {}, () => {});
    return next;
  }

  change(input: Change) {
    return this.transaction(async () => {
      if (typeof input.active !== "boolean") throw unavailable();
      if (!input.active && !this.active) return;
      if (input.active) {
        loopbackBase(input.port);
        localModel(input.model);
        if (typeof input.acquired !== "boolean") throw unavailable();
        if (!await localAccess()) throw new AppError("PERMISSION_REQUIRED", "请允许连接本机模型。");
      }
      const settings = preferences(this.saved);
      if (input.active) {
        settings.customBaseUrl = loopbackBase(input.port);
        settings.customModel = localModel(input.model);
      }
      settings.revision = "direct-" + crypto.randomUUID();
      delete settings.cacheParent;
      await this.write(settings, input.active, input.active && (this.acquired || input.acquired));
    });
  }

  protected update(edit: (previous: Settings) => Settings): Promise<Settings> {
    return this.transaction(async () => {
      const previous = await this.read();
      const next = edit(previous);
      if (next.provider !== "custom" || next.apiKey || next.customBaseUrl !== previous.customBaseUrl) throw unavailable();
      advanceRevision(previous,next,() => "direct-" + crypto.randomUUID());
      await this.write(next, true, this.acquired);
      return next;
    });
  }

  private async write(next: Settings, active: boolean, acquired: boolean) {
    // Keep a strict allowlist even if a future settings command grows new fields.
    const saved: LocalRecord = {
      port: loopbackPort(next.customBaseUrl), model: localModel(next.customModel),
      active, acquired, revision: next.revision, parallelism: next.parallelism,
      targetLanguage: next.targetLanguage, customReasoningEffort: next.customReasoningEffort,
      glossary: next.glossary, cacheParent: next.cacheParent,
    };
    await chrome.storage.local.set({[LOCAL_ROUTE]:saved});
    this.saved = saved;
  }
}

export function localService(store: LocalConnection) {
  const reject = async (): Promise<never> => { throw unavailable(); };
  const auth = {
    signIn:reject, signOut:reject, selectProfile:reject, accessToken:reject, cancelSignIn() {},
    status:async () => ({ state:"signed_out" as const, profiles:[], planEnabled:false }),
  };
  const providers = new ModelProviders(auth, async (url, init) => {
    if (!await localAccess()) throw new AppError("LOCAL_ACCESS_REQUIRED","请在设置中重新授权本机直连。");
    const expected = (await store.read()).customBaseUrl + "/chat/completions";
    if (url !== expected || init?.method !== "POST" || new Headers(init.headers).has("Authorization")) throw unavailable();
    return fetch(expected, { ...init, redirect:"error", credentials:"omit", cache:"no-store", referrerPolicy:"no-referrer" });
  });
  return new HostService(store, auth, providers, { stamp:() => store.stamp });
}
