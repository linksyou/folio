import { contextFor, type TranslationContext } from "../shared/translation-context.js";
import { textDigest } from "../shared/text-digest.js";
import { ensureSuccess, providerFailure, StreamFallback } from "./provider-http.js";
import { AppError } from "../shared/errors.js";
import type { Model, TextBlock, Translation, TranslationKind } from "../shared/protocol.js";
import { reasoningMetadataForModel, resolveReasoningEffort } from "../shared/reasoning.js";
import { normalizeBaseUrl, type Settings } from "./connection-settings.js";
import { record } from "../shared/validation.js";
import { dedicatedModel, loopbackEndpoint } from "../shared/capacity.js";
import { readJson, responseEvents } from "./response-stream.js";
import { TranslationExchange } from "./translation-exchange.js";
export { responseEvents } from "./response-stream.js";
export { parseTranslations } from "./translation-exchange.js";

const API_ROOT = "https://api.openai.com/v1";
const MODEL_CACHE_MS = 60_000;
export type ProviderObserver = (stage: string, values?: Record<string, number | boolean>) => void;

function observeSafely(observe: ProviderObserver | undefined, stage: string, values?: Record<string, number | boolean>): void {
  try { observe?.(stage, values); } catch { /* Diagnostics must not affect translation. */ }
}

function terminalUsage(observe: ProviderObserver | undefined, response: unknown, completed: boolean): void {
  const usage = record(response) && record(response.usage) ? response.usage : {};
  const outputDetails = record(usage.output_tokens_details) ? usage.output_tokens_details :
    record(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
  const inputDetails = record(usage.input_tokens_details) ? usage.input_tokens_details :
    record(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const candidates = {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens,
    outputTokens: usage.output_tokens ?? usage.completion_tokens,
    reasoningTokens: outputDetails.reasoning_tokens,
    cachedTokens: inputDetails.cached_tokens,
  };
  const values: Record<string, number | boolean> = { completed };
  for (const [key, value] of Object.entries(candidates)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) values[key] = value;
  }
  observeSafely(observe, "terminal", values);
}

export interface TokenSource {
  accessToken(signal?: AbortSignal): Promise<string>;
}

function completedText(response: unknown): string {
  if (!record(response) || !Array.isArray(response.output)) return "";
  return response.output.flatMap((item) => record(item) && Array.isArray(item.content) ? item.content : [])
    .filter((part) => record(part) && part.type === "output_text" && typeof part.text === "string")
    .map((part) => part.text).join("");
}

function hasRefusal(response: unknown): boolean {
  if (!record(response) || !Array.isArray(response.output)) return false;
  return response.output.some((item) => record(item) && Array.isArray(item.content) &&
    item.content.some((part) => record(part) && (part.type === "refusal" || typeof part.refusal === "string")));
}

function customChoice(body: unknown): Record<string, unknown> | undefined {
  return record(body) && Array.isArray(body.choices) && record(body.choices[0]) ? body.choices[0] : undefined;
}

function customJsonText(body: unknown): string {
  const choice = customChoice(body);
  if (choice && record(choice.message) &&
      (typeof choice.message.refusal === "string" || choice.finish_reason === "content_filter")) {
    throw new AppError("INVALID_RESPONSE", "模型拒绝返回这一段的译文。");
  }
  if (!choice || choice.finish_reason !== "stop" ||
      !record(choice.message) || typeof choice.message.content !== "string") {
    throw new AppError("INCOMPLETE_RESPONSE", "模型输出被截断或未正常结束，请重试这些段落。");
  }
  return choice.message.content;
}

export class ModelProviders {
  private readonly buffered = new StreamFallback();
  private readonly modelCache = new Map<string, { expiresAt: number; models: Model[] }>();

  constructor(
    private readonly auth: TokenSource,
    private readonly fetcher: typeof fetch = fetch,
    private readonly apiRoot = API_ROOT,
    private readonly prepareConnection?: (origin: string, signal?: AbortSignal) => Promise<boolean>,
  ) {}

  /** Prepare the selected server without sending credentials or refreshing tokens. */
  async prepare(settings: Settings, signal: AbortSignal): Promise<boolean> {
    if (!this.prepareConnection) return false;
    if (settings.provider === "custom" && (!settings.customBaseUrl || !settings.customModel)) return false;
    if (settings.provider === "chatgpt" && !settings.chatgptModel) return false;
    const base = settings.provider === "chatgpt" ? this.apiRoot : normalizeBaseUrl(settings.customBaseUrl);
    return this.prepareConnection(new URL(base).origin, signal);
  }

  async listModels(callerSignal?: AbortSignal): Promise<Model[]> {
    const signal = AbortSignal.any([callerSignal ?? new AbortController().signal, AbortSignal.timeout(30_000)]);
    try {
      signal.throwIfAborted();
      return await this.fetchModels(signal);
    } catch (error) {
      if (callerSignal?.aborted) throw new AppError("CANCELLED", "模型目录读取已停止。");
      if (signal.aborted) throw new AppError("TIMEOUT", "读取模型目录超时，请检查网络和代理设置后重试。");
      if (error instanceof AppError) throw error;
      // Never expose raw fetch/TLS errors, which can include URLs and credentials.
      throw new AppError("NETWORK_ERROR", "无法连接模型服务，请检查网络、系统代理或 HTTPS_PROXY 设置后重试。");
    }
  }

  private async fetchModels(signal: AbortSignal): Promise<Model[]> {
    const token = await this.auth.accessToken(signal);
    const cacheKey = await textDigest(token);
    const cached = this.modelCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.models.map((model) => ({ ...model }));
    const response = await this.fetcher(`${this.apiRoot}/models`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal,
    });
    await ensureSuccess(response);
    const body = await readJson(response);
    if (!record(body) || !Array.isArray(body.models)) {
      throw new AppError("INVALID_RESPONSE", "无法读取该账号的模型列表。");
    }
    const models = body.models.filter((model) => record(model) && model.visibility === "list" &&
      typeof model.slug === "string" && model.slug.trim().length > 0)
      .map((model) => {
        const id = (model.slug as string).trim();
        const name = typeof model.display_name === "string" && model.display_name.trim()
          ? model.display_name.trim() : id;
        return { id, name, ...reasoningMetadataForModel(id) };
      });
    if (!models.length) throw new AppError("INVALID_RESPONSE", "该账号没有返回可选择的模型，请重新登录或稍后重试。");
    const now = Date.now();
    for (const [key, entry] of this.modelCache) {
      if (entry.expiresAt <= now) this.modelCache.delete(key);
    }
    this.modelCache.set(cacheKey, { expiresAt: now + MODEL_CACHE_MS, models });
    return models.map((model) => ({ ...model }));
  }

  async translate(
    settings: Settings,
    blocks: TextBlock[],
    callerSignal: AbortSignal,
    onProgress?: (translations: Translation[]) => void,
    observe?: ProviderObserver,
    kind?: TranslationKind,
    context?: TranslationContext,
  ): Promise<Translation[]> {
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(180_000)]);
    try {
      const translate = async (items: TextBlock[], reference = context) => {
        let repair: AppError | undefined;
        for (;;) {
          signal.throwIfAborted();
          const exchange = new TranslationExchange(settings, items, kind, onProgress,
            () => observeSafely(observe, "first.delta"), reference, repair);
          try {
            const result = settings.provider === "chatgpt"
              ? await this.chatgpt(settings, exchange, signal, observe)
              : await this.custom(settings, exchange, signal, observe);
            signal.throwIfAborted();
            return result;
          } catch (error) {
            // One alternative marker representation on an explicit loopback
            // endpoint only. The retry shares cancellation and the deadline.
            if (repair || !loopbackEndpoint(settings)) throw error;
            repair = exchange.alternateMarkers(error);
            if (!repair) throw error;
          }
        }
      };
      if (blocks.length === 1 || !dedicatedModel(settings)) return await translate(blocks);
      // Prefetched captions and older clients may still group requests. Keep
      // the group in one queue slot, preserving source ids and cancellation.
      const result: Translation[] = [];
      let reference = context;
      for (const block of blocks) {
        result.push(...await translate([block],reference));
        if (kind === "subtitle" && reference?.genre === "dialogue") {
          // Unlike a JSON batch, each MT request sees only one caption.
          // Advance its reference alongside the original timing order.
          reference = contextFor("dialogue", undefined, [...(reference.previous ?? []),block.text],reference.polish);
        }
      }
      return result;
    } catch (error) {
      if (callerSignal.aborted) throw new AppError("CANCELLED", "翻译已停止。");
      if (signal.aborted) throw new AppError("TIMEOUT", "这批翻译等待超时，请重试。");
      if (error instanceof AppError) throw error;
      throw new AppError("NETWORK_ERROR", "无法连接模型服务，请检查地址和网络后重试。");
    }
  }

  private async chatgpt(
    settings: Settings,
    exchange: TranslationExchange,
    signal: AbortSignal,
    observe?: ProviderObserver,
  ): Promise<Translation[]> {
    const model = settings.chatgptModel;
    if (!model) throw new AppError("CONFIG_REQUIRED", "请先选择 ChatGPT 模型并测试连接。");
    observeSafely(observe, "auth.start");
    let token: string;
    try { token = await this.auth.accessToken(signal); }
    finally { observeSafely(observe, "auth.end"); }
    const known = this.cachedModel(await textDigest(token), model) ?? { id: model, name: model, ...reasoningMetadataForModel(model) };
    const effort = resolveReasoningEffort(settings.chatgptReasoningEffort, known);
    observeSafely(observe, "request.dispatch", { stream: true });
    const response = await this.fetcher(`${this.apiRoot}/responses`, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        model, instructions: exchange.prompt,
        input: [{ role: "user", content: exchange.input }],
        ...(effort ? { reasoning: { effort } } : {}),
        store: false, stream: true,
      }),
    });
    observeSafely(observe, "request.headers", { status: response.status });
    await ensureSuccess(response);
    for await (const event of responseEvents(response)) {
      signal.throwIfAborted();
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
        exchange.append(event.delta);
      }
      if (event.type === "response.completed") {
        terminalUsage(observe, event.response, true);
        if (hasRefusal(event.response)) {
          throw new AppError("INVALID_RESPONSE", "模型拒绝返回这一段的译文。");
        }
        return exchange.finish(completedText(event.response) || undefined);
      }
      if (["response.failed", "response.incomplete", "error"].includes(String(event.type))) {
        terminalUsage(observe, event.response ?? event, false);
        if (exchange.plain && event.type === "response.incomplete") {
          throw new AppError("INCOMPLETE_RESPONSE", "模型输出被截断，请重试这一段。");
        }
        const detail = record(event.response) ? event.response : event;
        const code = record(detail.error) ? detail.error.code : detail.code;
        throw providerFailure(0, typeof code === "string" ? code : undefined);
      }
    }
    throw new AppError("INCOMPLETE_RESPONSE", "连接在翻译完成前中断，请重试这些段落。");
  }

  private async custom(
    settings: Settings,
    exchange: TranslationExchange,
    signal: AbortSignal,
    observe?: ProviderObserver,
  ): Promise<Translation[]> {
    if (!settings.customBaseUrl || !settings.customModel) {
      throw new AppError("CONFIG_REQUIRED", "请先填写自定义 API 地址与模型。");
    }
    const request = async (stream: boolean) => {
      signal.throwIfAborted();
      observeSafely(observe, "request.dispatch", { stream });
      const response = await this.fetcher(`${settings.customBaseUrl}/chat/completions`, {
        method: "POST", redirect: "error", signal,
        headers: {
          "Content-Type": "application/json",
          Accept: stream ? "text/event-stream" : "application/json",
          ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: settings.customModel,
          // A server can reject the field itself, even when set to false.
          stream: !stream && exchange.progress ? undefined : stream,
          ...(settings.customReasoningEffort && settings.customReasoningEffort !== "auto"
            ? { reasoning_effort: settings.customReasoningEffort } : {}),
          messages: exchange.dedicated ? [{ role: "user", content: exchange.input }]
            : [{ role: "system", content: exchange.prompt }, { role: "user", content: exchange.input }],
        }),
      });
      observeSafely(observe, "request.headers", { status: response.status });
      return response;
    };
    const jsonResult = async (response: Response) => {
      const body = await readJson(response);
      signal.throwIfAborted();
      terminalUsage(observe, body, customChoice(body)?.finish_reason === "stop");
      return exchange.finish(customJsonText(body));
    };

    const stream = !!exchange.progress && !this.buffered.matches(settings);
    const response = await request(stream);
    if (await ensureSuccess(response, stream) === "retry-buffered") {
      signal.throwIfAborted();
      const retry = await request(false);
      await ensureSuccess(retry);
      const result = await jsonResult(retry);
      if (!signal.aborted) this.buffered.remember(settings);
      return result;
    }
    if (!stream || response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      return jsonResult(response);
    }

    for await (const event of responseEvents(response)) {
      signal.throwIfAborted();
      if (record(event.error)) {
        const code = typeof event.error.code === "string" ? event.error.code : undefined;
        throw providerFailure(0, code);
      }
      const choice = customChoice(event);
      if (!choice) continue;
      if (record(choice.delta) && typeof choice.delta.refusal === "string") {
        throw new AppError("INVALID_RESPONSE", "模型拒绝返回这一段的译文。");
      }
      if (record(choice.delta) && typeof choice.delta.content === "string") {
        exchange.append(choice.delta.content);
      }
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        terminalUsage(observe, event, choice.finish_reason === "stop");
        if (choice.finish_reason !== "stop") {
          throw new AppError("INCOMPLETE_RESPONSE", "模型输出被截断或未正常结束，请重试这一段。");
        }
        // A valid terminal chunk is sufficient. Do not wait for the server to
        // close an SSE connection after finish_reason or [DONE]. Returning from
        // for-await closes the generators and cancels the response body reader.
        return exchange.finish();
      }
    }
    throw new AppError("INCOMPLETE_RESPONSE", "连接在翻译完成前中断，请重试这一段。");
  }

  private cachedModel(cacheKey: string, modelId: string): Model | undefined {
    const cached = this.modelCache.get(cacheKey);
    if (!cached || cached.expiresAt <= Date.now()) return undefined;
    return cached.models.find((model) => model.id === modelId);
  }
}
