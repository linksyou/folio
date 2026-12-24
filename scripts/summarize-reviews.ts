/** Reveal assignments only after both orders have been recorded. Per-passage
 * wins use all three dimensions equally, never discard ties or missing output. */
import assert from "node:assert/strict";
import type { ProtectedText } from "../src/shared/protected-text.js";
import { applyMissingRule, partitionReviews, verifyPairs, type ScoreRow, type Scores } from "./review/integrity.js";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const [raw,review=raw] = process.argv.slice(2);
assert(raw, "usage: tsx scripts/summarize-reviews.ts translations-dir [review-dir]");
const read = (dir: string, file:string) => readFile(resolve(dir,file),"utf8");
const source = await read(raw,"pairs.json");
assert.equal(await read(review,"pairs.json"),source);
const digest = createHash("sha256").update(source).digest("hex");
type Side = "A"|"B";
type Verdict = Record<Side,Scores> & {why:string};
type Pair = {id:string; genre:string; source:string; markers:ProtectedText[]; A:string; B:string};
type Rating = {id:string;reverse:boolean;hash:string;verdict?:Verdict};
const pairs: Pair[] = JSON.parse(source);
assert.equal(new Set(pairs.map(x=>x.id)).size,pairs.length);
const ratings: Rating[] = (await read(review,"reviews.jsonl")).trim().split("\n").map(s=>JSON.parse(s));
assert.equal(ratings.length,pairs.length*2);
const byOrder = new Map(ratings.map(x=>[x.id+"/"+x.reverse,x]));
assert.equal(byOrder.size,ratings.length);
assert(ratings.every(r=>r.hash===digest && typeof r.reverse==="boolean"));
assert(pairs.every(p=>byOrder.has(p.id+"/false") && byOrder.has(p.id+"/true")));
const labels: {id:string;A:string;B:string}[] = JSON.parse(await read(raw,"key.json"));
const reviewer = await read(review,"observations.json").catch((error:NodeJS.ErrnoException)=>{
  if (error.code !== "ENOENT") throw error;
  return "";
});
const recorded = reviewer ? JSON.parse(reviewer) : null;
if (recorded?.hash !== undefined) assert.equal(recorded.hash, digest, "Samples changed since review");
const observations: (Verdict & {id:string})[] = recorded?.rows ?? [];
assert.equal(new Set(observations.map(r => r.id)).size, observations.length);
assert(observations.every(r => pairs.some(p => p.id === r.id)));
const integrity = verifyPairs(pairs,labels,JSON.parse(await read(raw,"raw.json")));

function ordered(id:string, side:Side) {
  const one = byOrder.get(id+"/false")?.verdict;
  const two = byOrder.get(id+"/true")?.verdict;
  if (!one || !two) return;
  return [one[side],two[side==="A"?"B":"A"]];
}
const sum = (list:number[])=>list.reduce((a,b)=>a+b,0);
function score(values:Scores,dimension:number) {
  return dimension===3 ? sum(values.slice(0,3)) : values[dimension];
}
const outcome = (base:Scores[],next:Scores[],d:number) =>
  Math.sign(sum(next.map(s=>score(s,d))) - sum(base.map(s=>score(s,d))));
function signTest(a:number,b:number) {
  const n = a+b;
  let s = 0, mass = 2**(-n);
  for (let k=0;k<=Math.min(a,b);k++) { s+=mass; mass*=(n-k)/(k+1); }
  return Math.min(1,2*s);
}
function summarize(rows: ScoreRow[]) {
  const valid = rows.filter(row=>row.baseline.length && row.candidate.length);
  const measures = ["faithfulness","clarity","register","overall"].map((dimension,d)=>{
    const scores = valid.map(row=>outcome(row.baseline,row.candidate,d));
    const wins = scores.filter(n=>n>0).length, losses=scores.filter(n=>n<0).length;
    const byVersion = (which:"baseline"|"candidate") => {
      const values = valid.flatMap(row=>row[which].map(s=>score(s,d)));
      return values.length ? sum(values)/values.length : null;
    };
    return {dimension, wins, ties:valid.length-wins-losses, losses, baseline:byVersion("baseline"),
      candidate:byVersion("candidate"), pTwoSided:signTest(wins,losses)};
  });
  const severe = (which:"baseline"|"candidate")=>({
    either:valid.filter(r=>r[which].some(x=>x[3])).map(x=>x.id),
    both:valid.filter(r=>r[which].every(x=>x[3])).map(x=>x.id),
  });
  return {count:rows.length,paired:valid.length,missing:rows.length-valid.length,measures,
    severe:{baseline:severe("baseline"),candidate:severe("candidate")},
    orderFlips:valid.filter(r=>r.baseline.length===2 && [0,1].map(i=>outcome([r.baseline[i]],[r.candidate[i]],3)).reduce((a,b)=>a*b,1)<0).length};
}
const rows:ScoreRow[] = [], own:ScoreRow[] = [];
for (const {id,genre} of pairs) {
  const key = labels.find(x=>x.id===id);
  assert(key && [key.A,key.B].sort().join("/") === "baseline/candidate");
  const base = key.A==="baseline" ? "A":"B";
  const next = base==="A"?"B":"A";
  rows.push({id,genre,baseline:ordered(id,base)??[],candidate:ordered(id,next)??[]});
  const obs = observations.find(x=>x.id===id);
  if (obs) own.push({id,genre,baseline:[obs[base]],candidate:[obs[next]]});
}
const missing = new Set([...integrity.baseline.missing,...integrity.candidate.missing]);
const groups = partitionReviews(rows,pairs,missing);
const {adjusted, corrections} = applyMissingRule(rows, integrity);
const result = {
  missingRule:{overall:summarize(adjusted), corrections},
  comparisons:{
    delivered:summarize(groups.delivered),
    changed:summarize(groups.changed), identical:summarize(groups.identical),
    incomplete:groups.incomplete.map(row=>row.id),
  },
  digest, integrity, responses:ratings.length, validResponses:ratings.filter(x=>x.verdict).length,
  identical:groups.identical.length, overall:summarize(rows),
  genres:Object.fromEntries([...new Set(rows.map(x=>x.genre))].map(g=>[g,summarize(rows.filter(r=>r.genre===g))])),
  spot:own.length?summarize(own):undefined, rows,
};
await writeFile(resolve(review,"summary.json"),JSON.stringify(result,null,2)+"\n");
console.log(result.validResponses,"valid responses for",result.overall.paired,"pairs");
console.table(result.overall.measures);
