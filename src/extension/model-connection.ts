import { AppError } from "../shared/errors.js";
import type { ExtensionRequest, HostCommand, Translation } from "../shared/protocol.js";
import { record } from "../shared/validation.js";
import { LocalConnection, localService } from "./local-connection.js";
import { localAccess } from "./loopback.js";
import { NativeClient } from "./native-client.js";
import { releaseLocalAccess } from "./site-rules.js";

const changed = () => new AppError("CONFIG_REQUIRED", "连接已切换，请重新打开设置。");

/** A single explicit route for all surfaces. Never send a failed request to
 * the other service, including when the browser revokes local access. */
export class ModelConnection {
  private readonly native = new NativeClient();
  private readonly store = LocalConnection.load();
  private service?: ReturnType<typeof localService>;
  private switching = false;
  private generation = 0;

  async describe() { return (await this.store).describe(); }

  async change(input: Extract<ExtensionRequest, { type:"local.change" }>) {
    if (this.switching) throw changed();
    this.switching = true;
    try {
      const store = await this.store;
      const release = store.acquired && !input.active;
      await store.change(input);
      this.generation++;
      this.service?.close();
      this.service = undefined;
      this.native.disconnect();
      if (release) await releaseLocalAccess();
    } finally { this.switching = false; }
  }

  async checkAccess() {
    if (this.service && !await localAccess()) this.service?.cancelAll();
  }

  async request<T>(command: HostCommand, progress?: (items: Translation[]) => void, expected?: boolean): Promise<T> {
    const epoch = this.generation;
    const store = await this.store;
    if (epoch !== this.generation || this.switching || expected !== undefined && expected !== store.active) throw changed();
    const live = progress && ((items: Translation[]) => {
      if (epoch === this.generation) progress(items);
    });
    if (!store.active) {
      const value = await this.native.request<T>(command, live);
      if (epoch !== this.generation) throw changed();
      return value;
    }
    if (command.type.startsWith("auth.") || command.type === "models.list"
      || command.type === "settings.save" && (command.settings.provider !== "custom" || command.settings.apiKey !== undefined)) {
      throw new AppError("INVALID_CONFIG", "本机直连不使用密钥。");
    }
    this.service ??= localService(store);
    const value = await this.service.handle(command, live);
    if (epoch !== this.generation) throw changed();
    if (record(value) && "protocolVersion" in value) {
      const needsLocalAccess = !await localAccess();
      if (epoch !== this.generation) throw changed();
      return { ...value, direct:true, needsLocalAccess } as T;
    }
    return value as T;
  }
}
