import assert from "node:assert/strict";
import { test } from "node:test";
import { editInGlossary, takeTerm } from "../src/extension/term-transfer.js";
import { termPart } from "../src/shared/term-draft.js";

test("term editor accepts one short literal pair only", async () => {
  assert(termPart("rue de Rivoli"));
  assert(termPart("航".repeat(80)));
  for (const value of ["", null, undefined, "in\nplace","a=b","⟪FOLIO:4⟫"," b","a ".repeat(100),"a\u2029b"]) {
    assert(!termPart(value));
  }
  await assert.rejects(editInGlossary({source:"Oak",target:"a\nb=c"}),{code:"INVALID_REQUEST"});
});

test("a glossary draft never enters the URL, expires, and is consumed just once by settings", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const getURL = (p: string) => "chrome-extension://test/" + p;
  const tokens: string[] = [];
  let fail = false;
  Object.defineProperty(globalThis,"chrome",{configurable:true,value:{
    runtime: {getURL},
    tabs: { create: async ({url}:{url:string}) => {
      assert(!decodeURIComponent(url).includes("私有原文"));
      assert(!decodeURIComponent(url).includes("private-translation"));
      tokens.push(url.split("=")[1]);
      if (fail) throw Error("closed");
    } },
  }});
  t.after(()=>{ Reflect.deleteProperty(globalThis,"chrome"); });
  const first = {source:"私有原文",target:"private-translation"};
  await editInGlossary(first);
  await editInGlossary({source:"other",target:"另一项"});
  assert.notEqual(tokens[0],tokens[1]);
  assert.throws(()=>takeTerm(getURL("popup.html"),tokens[0]),{code:"INVALID_REQUEST"});
  const url = getURL("options.html#reading-settings");
  assert.deepEqual(takeTerm(url,tokens[0]),first);
  assert.throws(()=>takeTerm(url,tokens[0]),{code:"CANCELLED"});
  t.mock.timers.tick(30_000);
  assert.throws(()=>takeTerm(url,tokens[1]),{code:"CANCELLED"});
  fail = true;
  await assert.rejects(editInGlossary(first),/closed/);
  assert.throws(()=>takeTerm(url,tokens[2]),{code:"CANCELLED"});
});
