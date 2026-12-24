import { validParallelism } from "../shared/capacity.js";
import { AppError } from "../shared/errors.js";
import type { PublicSettings, SaveSettings } from "../shared/protocol.js";
import { normalizeReasoningChoice } from "../shared/reasoning.js";
import { isDisplayMode, isTargetLanguage, type TargetLanguage } from "../shared/languages.js";
import { checkGlossaryBase, normalizeGlossary } from "../shared/glossary.js";

export interface Settings extends Omit<PublicSettings, "hasApiKey"> {
  apiKey: string;
  revision: string;
  /** Link a glossary-only version to the same model. An older host may
   * carry unknown fields through a write, so always verify the owner. */
  cacheParent?: {revision:string; model:string};
}

export function normalizeBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new AppError("INVALID_CONFIG", "请输入完整的 API 基础地址，例如 https://example.com/v1。");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new AppError("INVALID_CONFIG", "API 地址须为 HTTPS；本机服务可用 HTTP，地址中不能包含凭证、查询参数或片段。");
  }
  if (/\/(?:chat\/completions|responses)\/?$/.test(url.pathname)) {
    throw new AppError("INVALID_CONFIG", "请填写 API 基础地址（通常以 /v1 结尾），不要包含 /chat/completions。");
  }
  return url.href.replace(/\/+$/, "");
}

export function publicSettings(settings: Settings): PublicSettings {
  const { apiKey, revision: _revision, cacheParent: _parent, ...safe } = settings;
  return { ...safe, hasApiKey: apiKey.length > 0 };
}

/** Presentation preferences are readable for migration, but do not identify model work. */
export function sameGenerationSettings(left: Settings, right: Settings): boolean {
  const baseUrl = (value: string) => {
    try { return value.trim() ? normalizeBaseUrl(value.trim()) : ""; }
    catch { return value.trim(); } // A repaired legacy URL still changes identity.
  };
  const values = (settings: Settings) => [
    settings.provider, settings.targetLanguage ?? "zh-CN", settings.glossary ?? "",
    ...(settings.provider === "chatgpt"
      ? [settings.chatgptModel.trim(), normalizeReasoningChoice(settings.chatgptReasoningEffort)]
      : [baseUrl(settings.customBaseUrl), settings.customModel.trim(), settings.apiKey.trim(), normalizeReasoningChoice(settings.customReasoningEffort)]),
  ];
  return JSON.stringify(values(left)) === JSON.stringify(values(right));
}

export function modelRevision(settings: Settings) {
  const parent = settings.cacheParent;
  return parent?.revision === settings.revision && typeof parent.model === "string" && parent.model
    ? parent.model : settings.revision;
}

/** Always retire live jobs on glossary changes. Already completed prose
 * that saw the same terms can still be read under the earlier model key. */
export function advanceRevision(previous: Settings, next: Settings, fresh: () => string) {
  if (sameGenerationSettings(previous,next)) {
    if (previous.cacheParent) next.cacheParent = previous.cacheParent;
    return;
  }
  next.revision = fresh();
  if (sameGenerationSettings(previous,{...next,glossary:previous.glossary})) {
    next.cacheParent = {revision:next.revision, model:modelRevision(previous)};
  } else {
    delete next.cacheParent;
  }
}

/** The settings rules are shared. Persistence, locks and secrets are
 * owned by the selected transport. */
export abstract class ConnectionSettings {
  abstract read(): Promise<Settings>;
  protected abstract update(edit: (previous: Settings) => Settings): Promise<Settings>;

  async save(input: SaveSettings): Promise<Settings> {
    if ((input.targetLanguage !== undefined && !isTargetLanguage(input.targetLanguage)) ||
        (input.displayMode !== undefined && !isDisplayMode(input.displayMode))) {
      throw new AppError("INVALID_CONFIG", "请选择支持的目标语言和显示方式。");
    }
    const preferences = (previous: Settings) => {
      checkGlossaryBase(input.glossaryBase, previous.glossary);
      return {
        parallelism: input.parallelism === undefined ? previous.parallelism : validParallelism(input.parallelism) ? input.parallelism : undefined,
        glossary: input.glossary === undefined ? previous.glossary : normalizeGlossary(input.glossary),
        targetLanguage: input.targetLanguage ?? previous.targetLanguage ?? "zh-CN",
        displayMode: input.displayMode ?? previous.displayMode ?? "bilingual",
      } as const;
    };
    if (input.keepConnection) return this.update(previous => ({...previous,...preferences(previous)}));
    const baseUrl = input.customBaseUrl.trim() ? normalizeBaseUrl(input.customBaseUrl.trim()) : "";
    if (input.provider === "custom" && (!baseUrl || !input.customModel.trim())) {
      throw new AppError("INVALID_CONFIG", "请填写 API 基础地址和模型 ID。");
    }
    return this.update(previous => ({
      provider: input.provider,
      ...preferences(previous),
      chatgptModel: input.chatgptModel.trim(),
      customBaseUrl: baseUrl,
      customModel: input.customModel.trim(),
      chatgptReasoningEffort: normalizeReasoningChoice(input.chatgptReasoningEffort ?? previous.chatgptReasoningEffort),
      customReasoningEffort: normalizeReasoningChoice(input.customReasoningEffort ?? previous.customReasoningEffort),
      apiKey: input.apiKey === undefined ? previous.apiKey : input.apiKey.trim(),
      revision: previous.revision,
    }));
  }

  setModel(provider: Settings["provider"], model: string, revision: string): Promise<Settings> {
    return this.update(previous => {
      if (previous.provider !== provider || previous.revision !== revision) {
        throw new AppError("CONFIG_REQUIRED", "连接已变化，请重新选择模型。");
      }
      if (!model.trim() || model.length > 200) throw new AppError("INVALID_CONFIG", "模型名称无效。");
      return provider === "custom" ? { ...previous, customModel: model.trim(), customReasoningEffort: "auto" }
        : { ...previous, chatgptModel: model.trim(), chatgptReasoningEffort: "auto" };
    });
  }

  setLanguage(targetLanguage: TargetLanguage): Promise<Settings> {
    if (!isTargetLanguage(targetLanguage)) throw new AppError("INVALID_CONFIG", "请选择支持的语言。");
    return this.update(previous => ({ ...previous, targetLanguage }));
  }
}
