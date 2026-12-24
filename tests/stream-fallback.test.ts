import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelProviders } from "../src/host/providers.js";
import type { Settings } from "../src/host/settings.js";

const settings: Settings = { provider:"custom", customModel:"local", customBaseUrl:"http://127.0.0.1:8080/v1",
  revision:"r1", apiKey:"", chatgptModel:"", targetLanguage:"zh-CN" };
const blocks = [{id:"1",text:"The tide is rising."}];
const unsupported = () => Response.json({error:{param:"stream",code:"unsupported_parameter"}},{status:400});
const valid = () => Response.json({choices:[{finish_reason:"stop",message:{content:"潮水在涨。"}}]});
const controller = () => new AbortController();
function setup(reply: (stream:boolean | undefined) => Response) {
  const calls: (boolean | undefined)[] = [];
  const engine = new ModelProviders({accessToken:async () => { throw Error("No account"); }},async (_,init) => {
    const stream = JSON.parse(String(init!.body)).stream;
    calls.push(stream);
    return reply(stream);
  });
  return {
    calls,
    translate: (changes:Partial<Settings>={},signal = controller().signal) =>
      engine.translate({...settings,...changes},blocks,signal,()=>{}),
  };
}

test("remember only a validated buffered fallback for one endpoint, model and settings revision", async t => {
  t.mock.timers.enable({apis:["Date"],now:1234});
  for (const change of [{customModel:"other"}, {customBaseUrl:"http://127.0.0.1:8001/v1"}, {revision:"r2"}]) {
    const {translate,calls}=setup(stream=>stream ? unsupported() : valid());
    for (let n=0; n<3; ++n) assert.equal((await translate())[0].text,"潮水在涨。");
    assert.deepEqual(calls,[true,undefined,undefined,undefined]);
    await translate(change);
    assert.deepEqual(calls.slice(4),[true,undefined]);
    t.mock.timers.tick(60_001);
    await translate(change);
    assert.deepEqual(calls.slice(6),[true,undefined]);
  }
});

test("a provider that rejects the parameter itself receives no stream field on retries",async()=>{
  const {translate,calls}=setup(value=>value === undefined ? valid() : unsupported());
  await translate();
  await translate();
  assert.deepEqual(calls,[true,undefined,undefined]);
});

test("unrelated parameters, errors, refusals, throttling and broken streams do not trigger another request", async () => {
  for (const reply of [
    () => Response.json({error:{message:"Invalid parameter",param:"stream"}},{status:400}),
    () => Response.json({error:{message:"Unsupported streaming mode",param:"model"}},{status:422}),
    () => Response.json({error:{message:"Unknown stream parameter",code:"insufficient_quota"}},{status:429}),
    () => Response.json({error:{message:"Unsupported streaming",code:"bad_request"}},{status:403}),
    () => Response.json({choices:[{finish_reason:"stop",message:{refusal:"no"}}]}),
    () => new Response("data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}}),
  ]) {
    const {translate,calls}=setup(reply);
    await assert.rejects(translate());
    assert.deepEqual(calls,[true]);
  }
});

test("a failed or cancelled fallback cannot train the next call", async () => {
  const {translate,calls}=setup(stream=>stream?unsupported():Response.json({choices:[]}));
  await assert.rejects(translate());
  await assert.rejects(translate());
  assert.deepEqual(calls,[true,undefined,true,undefined]);
  const c=controller();
  const interrupted=setup(()=>{ c.abort(); return unsupported(); });
  await assert.rejects(interrupted.translate({},c.signal));
  assert.deepEqual(interrupted.calls,[true]);
});

test("rejecting a streaming response releases its body and does not expose server text",async()=>{
  let cancelled=false;
  const {translate,calls}=setup(()=>new Response(new ReadableStream({
    start(s){s.enqueue(new TextEncoder().encode("private reply"));},
    cancel(){cancelled=true;},
  }),{status:401}));
  await assert.rejects(translate(), (e:Error)=>!e.message.includes("private") && "code" in e && e.code==="AUTH_REQUIRED");
  assert(cancelled);
  assert.deepEqual(calls,[true]);
});
