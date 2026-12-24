import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTranslationCacheStore, TranslationCache } from "../src/extension/translation-cache.js";
import { TranslationReuse, type TranslationReuseRequest } from "../src/extension/translation-reuse.js";

const blocks = [{id:"1", text:"The bank is closed."}, {id:"2", text:"Cross the river."}];
const request: TranslationReuseRequest = {
  jobId:"visit",batchId:"lookup",settingsRevision:"session",origin:"https://folio.test",url:"https://folio.test/article",
  contexts:[{genre:"article",previous:["They went to deposit a cheque."]},{genre:"article",previous:[blocks[0].text]}],
  lookupRevisions:["model-and-terms","model"], blocks,
};

async function fixture() {
  const cache = new TranslationCache({store:new MemoryTranslationCacheStore()});
  let sent = 0;
  const reuse = new TranslationReuse(cache, {
    async translate({blocks:items}) {
      assert.equal(items.length,1);
      if (++sent > 2) throw Error("Unexpected upstream request");
      return [{id:items[0].id, text:sent === 1 ? "银行关门了。" : "过河。"}];
    },
    cancel() {},
  });
  for (const [i,b] of blocks.entries()) {
    await reuse.translate({...request, batchId:"seed-"+i, lookupRevisions:undefined,
      blocks:[b],cacheRevision:request.lookupRevisions![i],contexts:[request.contexts![i]]});
  }
  return {reuse, calls:()=>sent};
}

test("read a group under its separate contexts and glossary matches with one account check", async () => {
  const { reuse, calls } = await fixture();
  let checks = 0;
  const found = await reuse.translate({...request,verifyCache:async () => { checks++; }});
  assert.deepEqual(found,[{id:"1",text:"银行关门了。"},{id:"2",text:"过河。"}]);
  assert.equal(checks,1);
  assert.equal(calls(),2);
});

test("a changed neighbour, origin, term, bypass or cache setting falls back without a provider request", async () => {
  const { reuse,calls } = await fixture();
  const miss = (input: Partial<TranslationReuseRequest>) => reuse.translate({...request,...input});
  assert.deepEqual(await miss({lookupRevisions:["model","model"]}),[]);
  assert.deepEqual(await miss({contexts:[{genre:"article",previous:["Take a boat."]},request.contexts![1]]}),[]);
  assert.deepEqual(await miss({url:"https://folio.test/another"}),[]);
  assert.deepEqual(await miss({origin:"https://another.test"}),[]);
  assert.deepEqual(await miss({force:true}),[]);
  assert.deepEqual(await miss({enabled:false}),[]);
  reuse.setEnabled(false);
  assert.deepEqual(await miss({}),[]);
  assert.equal(calls(),2);
});

test("a failed account check exposes neither a partial hit nor a completed window", async () => {
  const { reuse } = await fixture();
  const previews: string[] = [];
  await assert.rejects(reuse.translate({...request,verifyCache:async()=>{ throw Error("account changed"); }},
    items => previews.push(...items.map(x => x.text))), /account changed/);
  assert.deepEqual(previews,[]);
});

for (const action of ["clear-site","clear-all","disable","cancel"] as const) {
  test(action+" while verifying a window prevents publication", async () => {
    const { reuse, calls } = await fixture();
    let started!:()=>void, release!:()=>void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const pending = reuse.translate({...request, verifyCache:async()=>{started();await gate;}});
    await ready;
    if (action === "clear-site") await reuse.clear(request.origin);
    if (action === "clear-all") await reuse.clear();
    if (action === "disable") { reuse.setEnabled(false); reuse.setEnabled(true); }
    if (action === "cancel") reuse.cancelBatch(request.jobId,request.batchId);
    release();
    if (action === "cancel") await assert.rejects(pending, {code:"CANCELLED"});
    else assert.deepEqual(await pending,[]);
    assert.equal(calls(),2);
  });
}
