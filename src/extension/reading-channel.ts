import type { TranslationContext } from "../shared/translation-context.js";
import { AppError } from "../shared/errors.js";
import type { TargetLanguage } from "../shared/languages.js";
import type { PublicError, TextBlock, Translation, TranslationPriority } from "../shared/protocol.js";

export const VIDEO_RESUME = "folio:caption-resume:";
export const QUICK_PORT = "folio:selection";
export const FILE_PORT = "folio:file";
export interface ReadingPreferences {
  workers?: number;
  useContext?: boolean;
  individual?: boolean;
  retryMath?: boolean;
  quickEpoch?: string;
  target: TargetLanguage;
  revision: string;
}
export type ReadingRequest =
  | { type: "translate"; context?: TranslationContext; id: string; blocks: TextBlock[]; priority: TranslationPriority }
  | { type: "cancel"; id: string }
  | { type: "video.retry"; seconds: number };
export type ReadingReply =
  | { type: "ready"; preferences: ReadingPreferences }
  | { type: "progress" | "result"; id: string; translations: Translation[] }
  | { type: "error"; id?: string; error: PublicError };

interface Pending {
  progress?: (output: Translation[]) => void;
  finish(result?: Translation[], error?: AppError): void;
}

/** A port lasts as long as one file run or one caption session. No source is persisted. */
export class ReadingSession {
  private port: chrome.runtime.Port;
  private pending = new Map<string, Pending>();
  private next = 0;
  private closed = false;
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private start!: (prefs: ReadingPreferences) => void;
  private reject!: (error: AppError) => void;
  readonly ready = new Promise<ReadingPreferences>((resolve, reject) => {
    this.start = resolve;
    this.reject = reject;
  });

  constructor(name: string, private readonly onLost?: (error: AppError) => void) {
    this.port = chrome.runtime.connect({ name });
    this.port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      this.close(new AppError("NATIVE_DISCONNECTED", "翻译连接已断开。"));
    });
    this.port.onMessage.addListener((reply: ReadingReply) => {
      if (this.closed) return;
      if (reply.type === "ready") return this.start(reply.preferences);
      if (reply.type === "error") {
        const error = new AppError(reply.error.code, reply.error.message);
        if (reply.id) this.pending.get(reply.id)?.finish(undefined, error);
        else this.close(error);
        return;
      }
      const request = this.pending.get(reply.id);
      if (reply.type === "progress") request?.progress?.(reply.translations);
      else request?.finish(reply.translations);
    });
  }

  async translate(blocks: TextBlock[], priority: TranslationPriority,
    progress?: Pending["progress"], signal?: AbortSignal, context?: TranslationContext): Promise<Translation[]> {
    const { useContext } = await this.ready;
    if (this.closed || signal?.aborted) throw new AppError("CANCELLED", "翻译已停止。");
    const id = String(++this.next);
    return new Promise((resolve, reject) => {
      const finish = (output?: Translation[], error?: AppError) => {
        this.pending.delete(id);
        signal?.removeEventListener("abort", cancel);
        if (output) resolve(output);
        else reject(error);
      };
      const cancel = () => {
        finish(undefined, new AppError("CANCELLED", "翻译已停止。"));
        this.send({ type: "cancel", id });
      };
      this.pending.set(id, { progress, finish });
      signal?.addEventListener("abort", cancel, { once: true });
      this.send({ type: "translate", id, blocks, priority, ...(useContext && context ? { context } : {}) });
    });
  }

  get isClosed() { return this.closed; }

  retryVideo(seconds: number) {
    if (!this.closed) this.send({type:"video.retry", seconds});
  }

  private send(message: ReadingRequest) {
    try { this.port.postMessage(message); }
    catch { this.close(new AppError("NATIVE_DISCONNECTED", "翻译连接已断开。")); }
  }

  close(error?: AppError) {
    if (this.closed) return;
    this.closed = true;
    const reason = error ?? new AppError("CANCELLED", "翻译已停止。");
    this.lifetime.abort(reason);
    this.reject(reason);
    for (const request of this.pending.values()) request.finish(undefined, reason);
    this.port.disconnect();
    if (error) this.onLost?.(error);
  }
}
