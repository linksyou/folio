import { test } from "node:test";
import assert from "node:assert/strict";
import { TranslationCache, MemoryTranslationCacheStore } from "../src/extension/translation-cache.js";

const origin = "https://example.test";
const row = (key: string, text = "已译") => ({key, origin, text});
const cost = (r: ReturnType<typeof row>) => new TextEncoder().encode(r.key + r.origin + r.text).length + 64;

test("a long page below the byte budget survives a fresh worker and sequential reads", async () => {
  const store = new MemoryTranslationCacheStore();
  const page = Array.from({length: 3000}, (_,i) => row(("0000"+i).slice(-4), "段落 "+i));
  const writer = new TranslationCache({store});
  await writer.put(page);
  const reader = new TranslationCache({store});
  const stats = await reader.stats();
  assert.equal(stats.bytes, page.reduce((total,r)=>total+cost(r),0));
  assert.equal(stats.entries,page.length);
  for (let i=0; i<page.length; i+=50) {
    const part = page.slice(i,i+50);
    const found = await reader.getMany(part.map(r => r.key));
    for (const r of part) assert.equal(found.get(r.key),r.text);
  }
  await reader.clear(origin);
  assert.equal((await reader.stats()).entries,0);
  assert.equal((await store.all()).length,0);
});

test("cache pressure keeps the last actual read, even when touches have equal timestamps", async () => {
  const store = new MemoryTranslationCacheStore();
  const cache = new TranslationCache({store,maxBytes:cost(row("a"))*2,now:()=>10});
  await cache.put([row("a"),row("b")]);
  await cache.get("a");
  await cache.get("b");
  await cache.get("a");
  await cache.put([row("c")]);
  assert.deepEqual((await store.all()).map(r=>r.key).sort(),["a","c"]);
  const bigger = row("a","更长的译文");
  await cache.put([bigger]);
  assert.deepEqual(await cache.stats(), {entries:1,bytes:cost(bigger),origins:[origin]});
  await cache.put([row("a"),row("b")]);
  assert.equal((await cache.stats()).bytes,cost(row("a"))*2);
});

test("an old entry read recently still expires and cannot be restored by deferred writes", async () => {
  let now = 5;
  const store = new MemoryTranslationCacheStore();
  const first = new TranslationCache({store,now:()=>now,ttlMs:10});
  await first.put([row("a")]);
  now += 3;
  await first.put([row("b")]);
  const reopened = new TranslationCache({store,now:()=>now,ttlMs:10});
  await reopened.get("a");
  now += 7;
  await reopened.put([row("c")]);
  assert.deepEqual((await store.all()).map(r=>r.key).sort(),["b","c"]);
  await reopened.get("b");
  await reopened.clear(origin);
  await reopened.put([{...row("b"),origin:"https://other.test"}]);
  assert.deepEqual((await reopened.stats()).origins,["https://other.test"]);
  now += 10;
  assert.equal((await reopened.stats()).entries,0);
});
