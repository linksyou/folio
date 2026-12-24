import assert from "node:assert/strict";
import { test } from "node:test";
import { articleProblems, streamTiming } from "../scripts/article-integrity.js";

test("count incomplete, missing scroll, cache misses and timeouts in article measurements",()=>{
  const ok = {completed:100,first:82,firstScreen:2298,jumpText:100,full:12_121,requests:101};
  assert.deepEqual(articleProblems(ok),[]);
  assert.deepEqual(articleProblems({...ok,completed:10,full:null,jumpText:null}),["incomplete","missing jump"]);
  assert.deepEqual(articleProblems({...ok,firstScreen:null}),["missing initial viewport"]);
  assert.deepEqual(articleProblems({...ok,navigation:"still",jumpText:null}),[]);
  assert.deepEqual(articleProblems({...ok,timeout:true}),["timeout"]);
  assert.deepEqual(articleProblems({...ok,warm:true,jumpText:null,requests:1}),["cache miss"]);
  assert.deepEqual(articleProblems({...ok,warm:true,jumpText:null,requests:0}),[]);
});

test("separate first text, a short completed response, intervals within a stream and missing observations",()=>{
  assert.deepEqual(streamTiming([[100,3],[120,15],[460,18],[500,20]],90,520),{readable:370,gap:340});
  assert.deepEqual(streamTiming([[112,8]],100,147),{readable:47,gap:null});
  assert.deepEqual(streamTiming([[112,8]],100,0),{readable:null,gap:null});
  assert.deepEqual(streamTiming([[100,16]],110,100),{readable:null,gap:null});
  assert.deepEqual(streamTiming([[100,16]],0,110),{readable:null,gap:null});
});
