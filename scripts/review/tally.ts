/** Reveal the key for an exported review. Unscored dimensions stay unscored. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const [dir, file] = process.argv.slice(2);
assert(dir && file,"usage: tsx scripts/review/tally.ts pairs-dir ballot.json");
const [source, labels, review] = await Promise.all([
  readFile(resolve(dir,"pairs.json"),"utf8"), readFile(resolve(dir,"key.json"),"utf8"), readFile(file,"utf8"),
]);
type Key = {id:string, A:"baseline"|"candidate", B:"baseline"|"candidate"};
type Side = "A" | "B";
type Mark = [number|null,number|null,number|null,0|1];
type Vote = {id:string;preference:Side|"tie"|"both"|"";A:Mark;B:Mark};

const pairs:{id:string}[] = JSON.parse(source);
const key:Key[] = JSON.parse(labels);
const data = JSON.parse(review);
assert.equal(data.schema,"folio-review-1");
assert.equal(data.hash,createHash("sha256").update(source).digest("hex"));
assert.equal(pairs.length,key.length);
const valid = new Map(key.map(k=>[k.id,k]));
assert.equal(key.length,valid.size);
for (const p of pairs) {
  const k = valid.get(p.id);
  assert(k && [k.A,k.B].sort().join("/") === "baseline/candidate");
}
const votes:Vote[] = data.rows;
assert.equal(votes.length,new Set(votes.map(v=>v.id)).size);
const preference = {candidate:0,baseline:0,tie:0,both:0};
const severe = {candidate:0,baseline:0};
const scores = ["信","达","雅"].map(axis=>({axis,n:0,baseline:0,candidate:0}));
let rated = 0;
for (const row of votes) {
  const mapping = valid.get(row.id);
  assert(mapping && ["A","B","tie","both",""].includes(row.preference));
  if (!row.preference) continue;
  ++rated;
  const verdict = row.preference === "A" || row.preference === "B" ? mapping[row.preference] : row.preference;
  ++preference[verdict];
  for (const side of ["A","B"] as const) {
    const mark = row[side];
    assert(Array.isArray(mark) && mark.length===4 && [0,1].includes(mark[3]));
    severe[mapping[side]] += mark[3];
  }
  scores.forEach((s,i)=>{
    const a = row.A[i], b = row.B[i];
    if (a === null || b === null) return;
    assert([a,b].every(n=>Number.isInteger(n) && 0<=n && n<=5));
    ++s.n;
    s[mapping.A] += a;
    s[mapping.B] += b;
  });
}
const mean = scores.map(({axis,n,baseline,candidate})=>({
  axis, n, baseline:n?baseline/n:null, candidate:n?candidate/n:null,
}));
console.log(JSON.stringify({hash:data.hash,rated,pending:pairs.length-rated,preference,severe,mean},null,2));
