import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsStore } from "../src/host/settings.js";
import { glossaryMerge } from "../src/extension/glossary-merge.js";
import { validateCommand } from "../src/shared/validation.js";

const base = { provider:"custom" as const, customModel:"reader", chatgptModel:"", customBaseUrl:"http://127.0.0.1:9999/v1" };

test("saving a stale glossary fails under the lock without altering any other preference", async () => {
  const dir = await mkdtemp(join(tmpdir(),"folio-terms-"));
  try {
    const first = new SettingsStore(dir), second = new SettingsStore(dir);
    await first.save({...base,glossary:"oak=橡树"});
    const mine = {...base,glossaryBase:"oak=橡树",glossary:"oak=橡木",targetLanguage:"en" as const};
    const saved = await second.save({...base,glossary:"oak=橡树\nbay=海湾"});
    for (const keepConnection of [true,undefined] as const) {
      await assert.rejects(first.save({...mine,keepConnection}), { code:"GLOSSARY_CHANGED" });
      assert.deepEqual(await first.read(), saved);
    }
    const write = await first.save({...mine,glossaryBase:saved.glossary,glossary:"oak=橡木\nbay=海湾"});
    assert.equal(write.glossary,"oak=橡木\nbay=海湾");
    assert.equal(write.targetLanguage,"en");
    assert(!("glossaryBase" in write));
    assert(!("glossaryBase" in await second.read()));
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});

test("only a bounded glossary update can include its original value", () => {
  for (const settings of [
    {...base,glossaryBase:""}, {...base,glossary:"",glossaryBase:1},
    {...base,glossary:"",glossaryBase:"a".repeat(4001)},
  ]) assert.throws(() => validateCommand({type:"settings.save",settings}), {code:"INVALID_REQUEST"});
  validateCommand({type:"settings.save",settings:{...base,glossary:"",glossaryBase:""}});
});

test("independent term changes preserve a newer edit, spelling, removal and both additions", () => {
  const merge = glossaryMerge("Rose=玫瑰\npine=松木\ntea=茶\nsun=太阳",
    "Rose=玫瑰\npine=松树\nsun=太阳\nrose=升起", "Rose=玫瑰花\npine=松木\ntea=茶\nrain=雨");
  assert.deepEqual(merge.conflicts,[]);
  assert.equal(merge.resolve(),"Rose=玫瑰花\npine=松树\nrain=雨\nrose=升起");
  assert.equal(glossaryMerge("","a=b","a=b").resolve(),"a=b");
  assert.equal(glossaryMerge("c=d","","").resolve(),"");
});

test("simultaneous edits, additions or deletion vs edit require explicit choices", () => {
  const merge = glossaryMerge("a=1\nb=2\nc=3","a=4\nc=6\nd=7","a=5\nb=8\nd=9");
  assert.deepEqual(merge.conflicts.map(c=>c.source),["a","c","d","b"]);
  assert.throws(()=>merge.resolve(new Map([["a","mine"]])));
  assert.equal(merge.resolve(new Map([["a","mine"],["b","mine"],["c","saved"],["d","saved"]])),"a=4\nd=9");
  assert.equal(merge.resolve(new Map([["a","saved"],["b","saved"],["c","mine"],["d","mine"]])),"a=5\nb=8\nd=7\nc=6");
});

test("two individually valid edits cannot overflow the table when merged", () => {
  const full = Array.from({length:100}, (_,i) => i+"=文").join("\n");
  assert.throws(() => glossaryMerge("","leaf=叶",full).resolve(),{code:"INVALID_CONFIG"});
});
