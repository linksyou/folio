import { createServer, request } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";

/** The HTTP timestamp belongs only to the requested passages. Matching a
 * sentence quoted as context would understate the wait after a jump. */
export function requestedText(messages: { content: string }[]): string {
  const message = messages.at(-1)!.content;
  if (messages.length === 1) return message.split("\n\n").at(-1)!;
  const line = message.startsWith("上下文：") ? message.split(/\n目标(?:词句|段落)：/u)[1] : undefined;
  try {
    const parsed = JSON.parse(line ?? message);
    const value = parsed.translate ?? parsed;
    if (Array.isArray(value)) return value.map(row => row.text ?? row[1]).join("\n");
    return typeof value === "string" ? value : Object.values(value).join("\n");
  } catch { return message; }
}

/** Observe requests at a real loopback HTTP socket. No model replies are generated here. */
export async function modelTap(endpoint: string, passages: string[], match: "includes" | "exact" = "includes") {
  assert(/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(endpoint), "Set FOLIO_LOCAL_MODEL_URL to a local server.");
  const calls: { received: number; first?: number; sent?: number; done?: number; status?: number; ids: number[] }[] = [];
  const server = createServer(async (incoming, response) => {
    if (incoming.method === "OPTIONS") { response.writeHead(204).end(); return; }
    if (incoming.method !== "POST" || incoming.url !== "/v1/chat/completions" || incoming.headers.authorization) {
      response.writeHead(400).end();
      return;
    }
    const received = Date.now();
    const body: Buffer[] = [];
    for await (const item of incoming) body.push(item);
    const raw = Buffer.concat(body);
    const { messages } = JSON.parse(raw.toString("utf-8"));
    const target = requestedText(messages);
    const ids = passages.flatMap((p, i) => (match === "exact" ? p === target : target.includes(p)) ? [i] : []);
    const call: typeof calls[number] = { received, ids };
    calls.push(call);
    const next = request(endpoint + "/chat/completions", { method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": raw.length, Accept: incoming.headers.accept ?? "*/*" } },
    upstream => {
      call.status = upstream.statusCode;
      response.writeHead(call.status ?? 502, { "Content-Type": upstream.headers["content-type"] ?? "text/event-stream" });
      upstream.once("data", () => { call.first = Date.now(); });
      upstream.on("error", () => response.destroy());
      upstream.pipe(response);
    });
    response.once("close", () => { call.done = Date.now(); next.destroy(); });
    next.on("error", () => response.destroy());
    call.sent = Date.now();
    next.end(raw);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return { url: `http://127.0.0.1:${address.port}/v1`, calls, close: () => server.close() };
}
