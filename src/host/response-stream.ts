import { AppError } from "../shared/errors.js";
import { record } from "../shared/validation.js";

const MAX_RESPONSE_BYTES = 1_048_576;

async function* responseChunks(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new AppError("INVALID_RESPONSE", "模型服务返回了空响应。");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new AppError("INVALID_RESPONSE", "模型响应过大，已停止读取。");
      yield decoder.decode(chunk.value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    // Cancel immediately, but do not keep a complete translation waiting for
    // a remote peer (or service worker) to acknowledge cancellation.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readJson(response: Response): Promise<unknown> {
  let text = "";
  for await (const chunk of responseChunks(response)) text += chunk;
  try { return JSON.parse(text); }
  catch { throw new AppError("INVALID_RESPONSE", "模型服务没有返回有效的 JSON。"); }
}

/** WHATWG event-stream lines can end in CR, LF or CRLF, even across chunks.
 * Scan incoming bytes once. An unfinished frame at EOF must never be committed. */
export async function* responseEvents(response: Response): AsyncGenerator<Record<string, unknown>> {
  let partial = "", skipLF = false;
  const data: string[] = [];
  for await (const chunk of responseChunks(response)) {
    let start = 0;
    for (let i = 0; i < chunk.length; ++i) {
      if (skipLF) {
        skipLF = false;
        if (chunk[i] === "\n") { start = i + 1; continue; }
      }
      if (chunk[i] !== "\r" && chunk[i] !== "\n") continue;
      skipLF = chunk[i] === "\r";
      const line = partial + chunk.slice(start, i);
      partial = "";
      start = i + 1;
      if (line) {
        if (line === "data") data.push("");
        else if (line.startsWith("data:")) data.push(line.slice(line[5] === " " ? 6 : 5));
        continue;
      }
      if (!data.length) continue;
      const payload = data.join("\n");
      data.length = 0;
      if (!payload) continue;
      if (payload.trim() === "[DONE]") return;
      let event: unknown;
      try { event = JSON.parse(payload); }
      catch { throw new AppError("INVALID_RESPONSE", "模型返回了损坏的流式响应。"); }
      if (!record(event)) throw new AppError("INVALID_RESPONSE", "模型返回了无效事件。");
      yield event;
    }
    partial += chunk.slice(start);
  }
}
