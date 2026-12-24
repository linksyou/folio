import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostService } from "../src/host/service.js";
import { SettingsStore } from "../src/host/settings.js";
import type { ModelProviders } from "../src/host/providers.js";
import { PageTerms } from "../src/extension/page-terms.js";
import { modelRevision } from "../src/host/connection-settings.js";
import type { AuthStatus, HostStatus } from "../src/shared/protocol.js";
import { MemoryTranslationCacheStore, TranslationCache } from "../src/extension/translation-cache.js";
import { TranslationReuse } from "../src/extension/translation-reuse.js";

const config = { provider:"custom" as const, chatgptModel:"", customBaseUrl:"http://127.0.0.1:12345/v1", customModel:"reader" };
test("only a glossary edit can retain the page cache identity, even across a host restart", async t => {
  const dir = await mkdtemp(join(tmpdir(),"folio-term-cache-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store = new SettingsStore(dir);
  let id = "test-one";
  async function status() {
    const auth = { cancelSignIn() {}, status:async () => ({
      state:"signed_in", profile:{id,label:"Temporary"}, planEnabled:true, profiles:[],
    } as AuthStatus) } as ConstructorParameters<typeof HostService>[1];
    const service = new HostService(new SettingsStore(dir),auth,{} as ModelProviders);
    try { return await service.status(); } finally { service.close(); }
  }
  await store.save(config);
  const initial = await status();
  assert(initial.cacheRevision);
  for (const glossary of ["green=青","green=绿","green=绿\ndusk=黄昏",""]) {
    await store.save({...config,glossary});
    const next = await status();
    assert.notEqual(next.settingsRevision,initial.settingsRevision);
    assert.equal(next.cacheRevision,initial.cacheRevision);
    assert(!("cacheParent" in next.settings));
    assert(!("revision" in next.settings));
  }
  await store.save({...config,parallelism:1,displayMode:"translation-only"});
  assert.equal((await status()).cacheRevision, initial.cacheRevision);
  id = "test-two";
  assert.notEqual((await status()).cacheRevision, initial.cacheRevision);
  for (const change of [{targetLanguage:"en" as const},{customModel:"new"},{apiKey:"changed"},
    {customBaseUrl:"http://127.0.0.1:12346/v1"}, {customReasoningEffort:"high" as const}]) {
    await store.save({...config,apiKey:"",targetLanguage:"zh-CN",customReasoningEffort:"auto"});
    const before = await status();
    await store.save({...config,...change,glossary:"night=夜"});
    assert.notEqual((await status()).cacheRevision,before.cacheRevision);
  }
});

test("a changed glossary only invalidates paragraphs that consume its terms", async () => {
  const cache=new TranslationCache({ store:new MemoryTranslationCacheStore() });
  const calls:string[]=[];
  const reuse=new TranslationReuse(cache,{
    async translate({blocks}) {
      calls.push(...blocks.map(b=>b.text));
      return blocks.map(b=>({id:b.id,text:"成稿"}));
    },cancel(){}
  });
  const origin="https://example.test";
  let id=0;
  const translate=async (text:string,settingsRevision:string,cacheRevision:string)=>{
    await reuse.translate({ jobId:"test",batchId:String(++id),origin,url:origin+"/trip",
      blocks:[{id:"1",text}],settingsRevision,cacheRevision });
    await cache.stats();
  };
  await translate("The boat rests.","old","clean");
  await translate("A bridge.","old","clean");
  await translate("The boat rests.","new","clean");
  await translate("A bridge.","new","with term");
  assert.deepEqual(calls,["The boat rests.","A bridge.","A bridge."]);
});

test("an older writer carrying metadata through a model switch cannot reuse it", () => {
  const saved = {...config,revision:"latest",apiKey:"",cacheParent:{revision:"previous",model:"old-key"}};
  assert.equal(modelRevision(saved),"latest");
});

test("cache matching follows the provider's exact spelling, literals and word boundaries", () => {
  const terms = new PageTerms();
  const key = (glossary:string, ...texts:string[]) => {
    terms.observe({settings:{glossary},settingsRevision:glossary,cacheRevision:"basis"} as HostStatus);
    return terms.cacheKey(glossary,texts.map((text,i)=>({text,id:String(i)})));
  };
  const none = key("","A C compiler.");
  assert(none);
  assert.equal(none,key("port=港口","The airport closes."));
  assert.equal(none,key("port=港口","Port Louis"));
  const exact = key("port=港口","The port closes.");
  assert.notEqual(none,exact);
  assert.equal(exact,key("port=港口\nhigh=高","The port closes."));
  assert.notEqual(exact,key("port=端口","The port closes."));
  assert.notEqual(none,key("C++=语言","Starting C++ today"));
  assert.notEqual(none,key("林=木","森林"));
  assert.equal(none,key("port=端口","A library","A cafe"));
  assert.equal(undefined,key("port=端口","A port","A cafe"));
  assert.equal(none,key("port=端口","A ⟪FOLIO:0⟫"));
  assert.equal(none,key("FOLIO=书页","A ⟪FOLIO:0⟫"));
  assert.equal(exact,key("port=港口","The port⟪FOLIO:0⟫closed."));
  assert.equal(terms.cacheKey("another",[{id:"1",text:"The port"}]),undefined);
  terms.observe({settingsRevision:"legacy",settings:{}} as HostStatus);
  assert.equal(terms.cacheKey("legacy",[{id:"1",text:"A word"}]),undefined);
});

test("live sessions with different glossary revisions cannot join pending model work", async () => {
  const cache = new TranslationCache({store:new MemoryTranslationCacheStore()});
  let announce!: () => void, finish!: () => void, calledAgain!: () => void;
  const second = new Promise<void>(resolve=>{calledAgain=resolve;});
  const ready = new Promise<void>(resolve=>{announce=resolve;});
  const gate = new Promise<void>(resolve=>{finish=resolve;});
  const calls: string[] = [];
  const reuse = new TranslationReuse(cache,{
    async translate({blocks,settingsRevision}) {
      calls.push(settingsRevision);
      if (settingsRevision === "old") { announce(); await gate; }
      else calledAgain();
      return blocks.map(({id})=>({id,text:settingsRevision}));
    },cancel(){}
  });
  const begin = (id:string,settingsRevision=id) => reuse.translate({
    settingsRevision, cacheRevision:"stable", jobId:id,batchId:"b",origin:"https://folio.test",
    url:"https://folio.test/article",blocks:[{id:"1",text:"Unaffected text"}],
  });
  const slow=begin("old");
  await ready;
  const fast=begin("new");
  const failsafe = setTimeout(finish,3_000);
  try {
    await Promise.race([second,slow]);
    assert.deepEqual(calls,["old","new"]);
    assert.equal((await fast)[0].text,"new");
  } finally { clearTimeout(failsafe); finish(); }
  await slow;
  await cache.stats();
  assert.equal((await begin("read","new"))[0].text,"new");
  assert.equal(calls.length,2);
});
