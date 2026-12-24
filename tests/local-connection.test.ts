import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelConnection } from "../src/extension/model-connection.js";
import { LOCAL_ACCESS, LOCAL_ROUTE, loopbackBase, loopbackPort } from "../src/extension/loopback.js";
import type { HostStatus } from "../src/shared/protocol.js";

test("loopback uses a fixed numeric host, one port and the standard endpoint", () => {
  for (const port of [1,80,11434,65535]) assert.equal(loopbackPort(loopbackBase(port)),port);
  for (const port of [0,-1,0.1,65536,Infinity,NaN,"8080"]) assert.throws(()=>loopbackBase(port as number));
  for (const url of ["http://localhost:1/v1", "http://user@127.0.0.1:2/v1", "http://127.0.0.1.invalid:3/v1",
    "http://127.0.0.1:021/v1", "http://127.0.0.1:4/v1?query", "http://127.0.0.1:5/v1#secret",
    "http://127.0.0.1:8080/v1/chat/completions", "https://example.org/v1"]) assert.throws(()=>loopbackPort(url));
});

test("an ungranted, revoked or invalid local route never falls back to an account", async t => {
  const store: Record<string,unknown> = {};
  let granted = false;
  let nativeAttempts = 0;
  let network = 0;
  Object.defineProperty(globalThis,"chrome",{configurable:true,value:{
    storage:{local:{
      get: async (key: string) => ({[key]:structuredClone(store[key])}),
      set: async (entry:Record<string,unknown>) => Object.assign(store,JSON.parse(JSON.stringify(entry))),
    }},
    runtime:{ connectNative(){ nativeAttempts++; throw Error(); } },
    permissions:{
      contains: async ({origins}:{origins:string[]}) => { assert.deepEqual(origins,[LOCAL_ACCESS]); return granted; },
      remove: async () => { granted = false; return true; },
    },
  }});
  t.after(()=>Reflect.deleteProperty(globalThis,"chrome"));
  t.mock.method(globalThis,"fetch",async (url:string,init:RequestInit)=>{
    assert.equal(url,"http://127.0.0.1:5555/v1/chat/completions");
    assert.equal(init.redirect,"error");
    assert.equal(init.credentials,"omit");
    assert.equal(init.referrerPolicy,"no-referrer");
    assert(!new Headers(init.headers).has("Authorization"));
    network++;
    return Response.json({choices:[{finish_reason:"stop",message:{content:'{"test":"欢迎来到双语空间。"}'}}]});
  });
  const first=new ModelConnection();
  const change={type:"local.change",active:true,port:5555,model:"test",acquired:true} as const;
  await assert.rejects(first.change(change),{code:"PERMISSION_REQUIRED"});
  assert(!store[LOCAL_ROUTE]);
  granted=true;
  await first.change(change);
  await first.request({type:"settings.language",targetLanguage:"de"},undefined,true);
  const second=new ModelConnection();
  const status=await second.request<HostStatus>({type:"status"});
  assert(status.direct && !status.needsLocalAccess && !status.settings.hasApiKey);
  assert.equal(status.settings.targetLanguage,"de");
  const edited = await second.request<HostStatus>({type:"settings.save",settings:{
    provider:"custom",chatgptModel:"",customBaseUrl:"",customModel:"",keepConnection:true,
    glossary:"pier=码头",glossaryBase:"",
  }},undefined,true);
  assert(status.cacheRevision && status.cacheRevision === edited.cacheRevision);
  assert.notEqual(edited.settingsRevision,status.settingsRevision);
  assert(!("cacheParent" in edited.settings));
  const connected = await new ModelConnection().request<HostStatus>({type:"status"});
  assert.equal(connected.cacheRevision,status.cacheRevision);
  assert.equal(connected.settings.glossary,"pier=码头");
  await assert.rejects(second.request({type:"settings.save",settings:{
    provider:"custom",chatgptModel:"",customBaseUrl:"",customModel:"",keepConnection:true,
    glossary:"port=港口",glossaryBase:"",
  }},undefined,true),{code:"GLOSSARY_CHANGED"});
  assert(!JSON.stringify(store).includes("apiKey"));
  await assert.rejects(second.request({type:"connection.test"},undefined,false),{code:"CONFIG_REQUIRED"});
  granted=false;
  await second.checkAccess();
  assert((await second.request<HostStatus>({type:"status"})).needsLocalAccess);
  await assert.rejects(second.request({type:"connection.test"}),{code:"LOCAL_ACCESS_REQUIRED"});
  assert.equal(network,0);
  granted=true;
  await second.request({type:"connection.test"});
  assert.equal(network,1);
  await second.change({type:"local.change",active:false});
  assert.equal(granted,false);
  assert(!(await second.describe()).active);
  store[LOCAL_ROUTE]={active:true,port:1,model:"test",acquired:true};
  await assert.rejects(new ModelConnection().request({type:"status"}),{code:"INVALID_CONFIG"});
  assert.equal(nativeAttempts,0);
});
