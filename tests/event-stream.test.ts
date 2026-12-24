import { test } from "node:test";
import assert from "node:assert/strict";
import { responseEvents } from "../src/host/providers.js";

const bytes = (s: string) => new TextEncoder().encode(s);
function response(chunks: Uint8Array[]) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }));
}
async function read(input: Response) {
  const events = [];
  for await (const event of responseEvents(input)) events.push(event);
  return events;
}

test("SSE events survive CR, LF, CRLF, split UTF-8, multiline data and empty chunks", async () => {
  for (const eol of ["\r\n", "\n", "\r"]) {
    const wire = bytes(["\uFEFF: ok", "event: message", 'data: {"line":', 'data:"渡船🛶"}', "",
      "id: 12", ": ping", "", 'data: {"line":2}', "", 'data: {"partial":true}', ""].join(eol));
    for (let i = 0; i <= wire.length; ++i) {
      const input = response([wire.slice(0,i), new Uint8Array(), wire.slice(i)]);
      assert.deepEqual(await read(input), [{line:"渡船🛶"}, {line:2}]);
      assert.equal(input.body!.locked, false);
    }
  }
});

test("a marker ends the wire without accepting a missing terminal event or later data", async () => {
  const input = response([bytes('data: {"delta":"ok"}\r\n\ndata: [DONE]\n\ndata: {"late":true}\n\n')]);
  assert.deepEqual(await read(input), [{ delta:"ok" }]);
});

test("a complete result releases its reader even if the peer never acknowledges cancellation", async () => {
  let cancelled = 0;
  let release!: () => void;
  const input = new Response(new ReadableStream({
    start(controller) { controller.enqueue(bytes('data: {"ok":true}\n\n')); },
    cancel() { ++cancelled; return new Promise<void>(resolve => { release = resolve; }); },
  }));
  const events = responseEvents(input);
  assert.deepEqual((await events.next()).value, {ok:true});
  const closing = events.return(undefined);
  try {
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(cancelled, 1);
    assert.equal(input.body!.locked, false);
  } finally { release(); await closing; }
});

test("reject non-objects, damaged events and oversized responses without leaking text", async () => {
  for (const payload of ["null", "[]", "bad-private", " ".repeat(1048576)]) {
    const input = response([bytes("data: " + payload + "\n\n")]);
    await assert.rejects(read(input), (e: Error) => !e.message.includes("private") && "code" in e && e.code==="INVALID_RESPONSE");
    assert(!input.body!.locked);
  }
});
