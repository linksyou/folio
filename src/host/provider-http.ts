import { AppError } from "../shared/errors.js";
import { record } from "../shared/validation.js";
import type { Settings } from "./connection-settings.js";
import { Throttled, retryDelay } from "./queue.js";
import { readJson } from "./response-stream.js";

export function providerFailure(status: number, code?: string): AppError {
  if (status === 429 || code === "subscription_sharing_usage_limit_exceeded") {
    return new AppError("LIMIT_REACHED", "达到用量或请求频率限制。请查看用量，稍后继续。");
  }
  if (status === 401) return new AppError("AUTH_REQUIRED", "认证未通过。请检查连接或重新登录。");
  if (status === 403) return new AppError("ACCESS_DENIED", "当前账号、模型或服务权限不允许此次请求，请检查连接设置。");
  if (status === 400) return new AppError("INVALID_CONFIG", "模型服务不支持当前请求，请检查模型和 API 协议。");
  return new AppError("PROVIDER_ERROR", `模型服务暂时未能完成请求${status ? `（HTTP ${status}）` : ""}，请稍后重试。`);
}

const billing = /quota|billing|credit|usage_limit|balance/i;
function rejectsStreaming(error: Record<string, unknown>, code: string) {
  if (billing.test(code)) return false;
  const message = typeof error.message === "string" ? error.message : "";
  const explicit = error.param == null || error.param === ""
    ? /\bstream(?:ing)?\b/i.test(message) : error.param === "stream";
  return explicit && (/(?:not supported|unsupported|unrecognized|unknown|not allowed)/i.test(message)
    || /^(?:unsupported|unrecognized|unknown)_(?:parameter|value)$/.test(code));
}

/** Read an error body at most once. A service can echo private input there. */
export async function ensureSuccess(response: Response, stream = false): Promise<"ok" | "retry-buffered"> {
  if (response.ok) return "ok";
  const mayFallback = stream && [400,415,422].includes(response.status);
  if (stream && !mayFallback && response.status !== 429) {
    void response.body?.cancel().catch(() => undefined);
    throw providerFailure(response.status);
  }
  const body = await readJson(response).catch(() => null);
  const error = record(body) && record(body.error) ? body.error : undefined;
  const code = typeof error?.code === "string" ? error.code : "";
  if (response.status === 429 && !billing.test(code)) {
    throw new Throttled(retryDelay(response.headers.get("retry-after")));
  }
  if (mayFallback && error && rejectsStreaming(error,code)) return "retry-buffered";
  throw providerFailure(response.status, code);
}

/** One short-lived capability observation per connection. Never retain the
 * API key or response body. A changed model, address or revision re-probes. */
export class StreamFallback {
  private recent?: { address: string; model: string; revision: string; until: number };

  matches(settings: Settings): boolean {
    const r = this.recent;
    return !!r && r.address === settings.customBaseUrl && r.model === settings.customModel &&
      r.revision === settings.revision && Date.now() < r.until;
  }

  remember(settings: Settings) {
    this.recent = { address: settings.customBaseUrl, model: settings.customModel,
      revision: settings.revision, until: Date.now() + 60_000 };
  }
}
