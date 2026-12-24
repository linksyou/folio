import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ReadingPreferences } from "../src/extension/reading-channel.js";
import { QuickMemory } from "../src/extension/page/quick-memory.js";
import type { QuickSource } from "../src/extension/page/quick-sources.js";

const memory = new QuickMemory();
afterEach(() => memory.clear());
const url = "https://folio.test/read";
const preferences: ReadingPreferences = {quickEpoch:"enabled", revision:"model-A", target:"zh-CN"};
const spot = {node:{} as Node, start:5};
const original: QuickSource = {
  text:"cell", spot, valid: () => true, rect: () => { throw new Error("unnecessary layout read"); },
};
const ask = (source = original, prefs = preferences, route = url) => memory.lookup(source,prefs,route,false);
function remember(source = original, text = "细胞") {
  const result = ask(source);
  assert(result?.save);
  result.save(text);
}

test("one short final draft belongs to the same text, node and character offset", () => {
  remember();
  assert.equal(ask()?.text,"细胞");
  assert.equal(ask({...original,spot:{...spot,node:{} as Node}})?.text,undefined);
  assert.equal(ask()?.text,"细胞");
  assert.equal(ask({...original,spot:{...spot,start:8}})?.text,undefined);
  remember();
  assert.equal(ask({...original,text:"cells"})?.text,undefined);
  assert.equal(ask()?.text,undefined);
});

test("reading settings, policy, page and service changes invalidate the last selection", () => {
  for (const diff of [
    {quickEpoch:undefined}, {quickEpoch:"restarted"}, {revision:""}, {revision:"model-B"}, {target:"en" as const},
  ]) {
    remember();
    assert.equal(ask(original,{...preferences,...diff})?.text,undefined);
    assert.equal(ask()?.text,undefined);
  }
  remember();
  assert.equal(ask(original,preferences,url + "#other")?.text,undefined);
  assert.equal(ask()?.text,undefined);
});

test("never cache form fields, markers, long passages, multi-node ranges or polished replies", () => {
  for (const change of [
    {replace:()=>undefined}, {text:"a".repeat(513)}, {spot:undefined},
    {protectedText:[{token:"⟪FOLIO:0⟫",text:"x"}]},
  ]) assert.equal(ask({...original,...change}),undefined);
  remember(original,"   ");
  remember(original,"a".repeat(1025));
  remember();
  assert.equal(memory.lookup(original,preferences,url,true),undefined);
  assert.equal(ask()?.text,undefined);
});

test("discard a late completion after clearing, and rotate at 48 entries", () => {
  const pending = ask();
  memory.clear();
  pending?.save?.("迟到");
  remember();
  for (let i=0;i<47;i++) remember({...original,spot:{node:{} as Node,start:i}});
  assert.equal(ask()?.text,"细胞");
  remember({...original,spot:{node:{} as Node,start:48}});
  assert.equal(ask()?.text,undefined);
});

test("a suspended page cannot extend the 2 minute lifetime by reopening a draft", t => {
  let now = 100;
  t.mock.method(Date,"now",()=>now);
  remember();
  now += 119999;
  assert.equal(ask()?.text,"细胞");
  now += 1;
  assert.equal(ask()?.text,undefined);
});
