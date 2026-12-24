import assert from "node:assert/strict";
import { test } from "node:test";
import { singlePairs, summarizeOrder } from "../scripts/single-order.js";

const baseline = { id:"1", round:1, variant:"baseline" as const, paired:true, error:"", first:55, total:100 };
const candidate = { ...baseline, variant:"candidate" as const, first:10, total:110 };

test("single timing respects left/right in each round and separates position effects", () => {
  const first = singlePairs([baseline, candidate, {...candidate, round:2}, {...baseline, round:2}], {rounds:2});
  const second = singlePairs([{...candidate, first:30}, baseline], {rounds:1,reverse:true});
  const result = summarizeOrder([...first,...second]);
  assert.equal(result.bySentence["1"].baselineFirst,1);
  assert.equal(result.candidateFirst.first.candidate,20);
  assert.equal(result.baselineFirst.first.delta,-45);
  assert.equal(result.all.first.faster,3);
  assert.equal(result.all.total.delta,10);
  assert.equal(result.all.total.faster,0);
});

test("missing stream events and failed calls never win on time", () => {
  const rows = [
    baseline, {...candidate,first:null},
    {...candidate,id:"2",error:"FAILED"}, {...baseline,id:"2"},
    {...baseline,id:"3",paired:false}, {...candidate,id:"3",paired:false},
  ];
  const result = summarizeOrder(singlePairs(rows, {rounds:1}));
  assert.equal(result.all.first.paired,0);
  assert.equal(result.all.first.candidate,null);
  assert.equal(result.all.first.missing,2);
  assert.equal(result.all.total.missing,1);
  assert.deepEqual(Object.keys(result.bySentence),["1","2"]);
});

test("reject misaligned single timing data before pooling groups", () => {
  assert.throws(()=>singlePairs([candidate,baseline], {rounds:1}));
  assert.throws(()=>singlePairs([baseline,{...candidate,id:"2"}], {rounds:1}));
  assert.throws(()=>singlePairs([baseline,{...candidate,paired:false}], {rounds:1}));
  assert.throws(()=>singlePairs([baseline,{...candidate,first:999}], {rounds:1}));
});

test("continuous runs preserve send order, pairing and the alternating first version", () => {
  const a = [baseline, {...baseline,id:"2",first:61}];
  const b = [candidate, {...candidate,id:"2",first:32}];
  const raw = [...a,...b, ...[...b,...a].map(r => ({...r,round:2}))];
  const options = {rounds:2, continuous:true};
  const measured = summarizeOrder(singlePairs(raw,options));
  assert.equal(measured.bySentence["2"].first.delta,-29);
  assert.equal(measured.bySentence["1"].baselineFirst,1);
  assert.equal(measured.candidateFirst.first.paired,2);
  assert.throws(() => singlePairs(raw,{rounds:2}));
  assert.throws(() => singlePairs(raw,{...options,reverse:true}));
  assert.throws(() => singlePairs(raw.toSpliced(3,1,b[0]),options));
  assert.throws(() => singlePairs(raw.slice(1),options));
});
