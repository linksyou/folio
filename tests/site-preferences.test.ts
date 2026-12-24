import test from "node:test";
import assert from "node:assert/strict";
import { changePreference, sitePreference, validSelector } from "../src/extension/site-preferences.js";
import { siteForUrl } from "../src/extension/site-rules.js";

test("read rules by exact origin, defaulting to manual after malformed storage", () => {
  const origin = "https://news.test";
  const rule = { quick:true, selector:"main.story > section" };
  const data = {[origin]:rule};
  assert.deepEqual(sitePreference(data,origin), rule);
  for (const unrelated of ["http://news.test","https://news.test:8080","https://a.news.test","https://news.test.evil"]) {
    assert.deepEqual(sitePreference(data,unrelated), {});
  }
  assert.deepEqual(sitePreference(Object.create(data),origin),{});
  assert.deepEqual(sitePreference({[origin]:{quick:"yes",selector:12}},origin),{});
  assert.deepEqual(sitePreference({[origin]:{quick:true,blocked:true}},origin),{blocked:true});
  assert.deepEqual(siteForUrl(origin+"/article?q=1"),{origin,pattern:origin+":443/*"});
  assert.equal(siteForUrl("chrome://extensions"),undefined);
  assert.equal(siteForUrl("file:///local"),undefined);
});

test("blocking removes quick permission even after switching back to manual", () => {
  const blocked = changePreference({quick:true,selector:"article"}, {mode:"never",quick:true});
  assert.deepEqual(blocked,{blocked:true,selector:"article"});
  assert.deepEqual(changePreference(blocked,{quick:true}),blocked);
  assert.deepEqual(changePreference(blocked,{mode:"manual"}),{selector:"article"});
  assert.deepEqual(changePreference({selector:"article"},{selector:" "}),{});
});

test("restrict scopes without injecting page styles or accepting costly relational selectors", () => {
  for (const s of ["p:has(:has(*))", ":visited", "body{color:red}", "x\np","a\\"+"62","a".repeat(321)]) {
    assert.equal(validSelector(s),false);
    assert.throws(()=>changePreference({}, {selector:s}));
  }
  assert.deepEqual(changePreference({}, {selector:"  .story, #remarks  "}),{selector:".story, #remarks"});
});
