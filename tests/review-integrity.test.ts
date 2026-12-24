import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMissingRule, partitionReviews, verifyPairs, type ScoreRow } from "../scripts/review/integrity.js";

test("review counts missing markers and distinguishes movement from loss", () => {
  const id = "one";
  const markers = [0,1].map(i=>({token:`⟪FOLIO:${i}⟫`,text:"x"+i}));
  const pair = { id, markers, source: "Compare ⟪FOLIO:0⟫ with ⟪FOLIO:1⟫", A:"", B:"将 ⟪FOLIO:1⟫ 和 ⟪FOLIO:0⟫ 对照" };
  const key = {id,A:"candidate",B:"baseline"};
  const a = {id,text:pair.A,variant:key.A,error:"INVALID_RESPONSE",preserved:false};
  const b = {id,text:pair.B,variant:key.B,error:"",preserved:true};
  const report = verifyPairs([pair],[key],[a,b]);
  assert.deepEqual(report.candidate.missing,[id]);
  assert.equal(report.candidate.required, 2);
  assert.equal(report.candidate.preserved, 0);
  assert.equal(report.baseline.preserved, 2);
  assert.equal(report.baseline.sameOrder, 0);
  assert.deepEqual(report.baseline.reordered,[id]);
  assert.throws(() => verifyPairs([pair],[{id,A:key.B,B:key.A}],[a,b]));
  assert.throws(() => verifyPairs([pair],[key],[a,a]));
  assert.throws(() => verifyPairs([pair],[key],[a,{...b,preserved:false}]));
});

test("report identical output separately from double failures and single failures", () => {
  const pairs = [
    { id: "a", A: "好", B: "好" },
    { id: "b", A: " ", B: "" },
    { id: "c", A: "好", B: "好" },
    { id: "d", A: "好", B: "好的" },
    { id: "e", A: "好", B: "" },
  ];
  const rows = pairs.map(({id}) => ({id})).reverse();
  const result = partitionReviews(rows,pairs,new Set(["c"]));
  assert.deepEqual(result.delivered,[{id:"d"},{id:"a"}]);
  assert.deepEqual(result.changed,[{id:"d"}]);
  assert.deepEqual(result.identical,[{id:"a"}]);
  assert.deepEqual(result.incomplete,[{id:"e"},{id:"c"},{id:"b"}]);
  assert.throws(() => partitionReviews([{id:"missing"}],pairs,new Set()));
});

test("a blank has zero credit, with original bad scores preserved and missing reviews still absent", () => {
  const input: ScoreRow[] = [
    { id:"a", genre:"news", baseline:[[5,5,5,0],[0,0,0,1]], candidate:[[3,3,2,0],[4,4,3,0]] },
    { id:"b", genre:"academic", baseline:[], candidate:[] },
  ];
  const pairs = ["a","b"].map(id => ({id, source:"Source", markers:[], A:"", B:"有译文"}));
  const check = verifyPairs(pairs, pairs.map(p=>({id:p.id,A:"baseline",B:"candidate"})),
    pairs.flatMap(p=>[
      {id:p.id,variant:"baseline",text:"",error:"failed",preserved:true},
      {id:p.id,variant:"candidate",text:p.B,error:"",preserved:true},
    ]));
  const {adjusted,corrections} = applyMissingRule(input,check);
  assert.deepEqual(corrections,[{id:"a",variant:"baseline",order:0,original:[5,5,5,0]}]);
  assert.deepEqual(input[0].baseline[0],[5,5,5,0]);
  assert.deepEqual(adjusted[0].baseline,[[0,0,0,1],[0,0,0,1]]);
  assert.deepEqual(adjusted[0].candidate,input[0].candidate);
  assert.deepEqual(adjusted[1],input[1]);
});
