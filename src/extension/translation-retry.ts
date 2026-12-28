import { publicError } from "../shared/errors.js";

// The provider already handles short Retry-After windows. Never retry account,
// quota, permission, settings or cancellation errors at the presentation layer.
const connection = new Set(["NETWORK_ERROR", "TIMEOUT", "PROVIDER_ERROR", "HOST_UNAVAILABLE", "NATIVE_DISCONNECTED"]);
const content = new Set(["INVALID_RESPONSE", "INCOMPLETE_RESPONSE", "UNTRANSLATED", "VALUE_CHANGED"]);

export function isConnectionError(code: string): boolean {
  return connection.has(code);
}

export function isContentError(code: string): boolean {
  return content.has(code);
}

export function retryDelay(code: string, retries: number, live = false): number | undefined {
  if (!isConnectionError(code) && !isContentError(code)) return;
  if (live) return retries === 0 ? 120 : undefined;
  if (isContentError(code) && code !== "INCOMPLETE_RESPONSE") return retries === 0 ? 160 : undefined;
  return [400, 1_400][retries];
}

/** Stop waiting immediately when the user leaves, stops or changes the source. */
export function waitForRetry(ms: number, signal?: AbortSignal, code?: string): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  // Save the last attempt for reconnection when the browser itself is offline.
  // A loopback model still gets its first retry on the normal short delay.
  const offline = code === "NETWORK_ERROR" && ms > 400 && typeof window !== "undefined" && !window.navigator.onLine;
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      if (offline) window.removeEventListener("online", finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, offline ? 60_000 : ms);
    if (offline) window.addEventListener("online", finish, { once: true });
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function retryTranslation<T>(send: () => Promise<T>, active: () => boolean,
  signal?: AbortSignal, live = false): Promise<T> {
  for (let retries = 0; ; retries++) {
    try { return await send(); }
    catch (error) {
      const { code } = publicError(error);
      const delay = retryDelay(code, retries, live);
      if (!delay || signal?.aborted || !active()) throw error;
      await waitForRetry(delay, signal, code);
      if (signal?.aborted || !active()) throw error;
    }
  }
}
