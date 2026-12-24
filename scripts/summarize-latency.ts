/** Summarize measured samples only. Missing times are counted, never replaced with zero. */
import assert from "node:assert/strict";
import { articleProblems, checkArticle } from "./article-integrity.js";
import { singlePairs, summarizeOrder } from "./single-order.js";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

type Observation = Record<string, unknown>;
const singles = process.argv.includes("--singles");
const directories = process.argv.slice(2).filter(arg => arg !== "--singles");
assert(directories.length, "tsx scripts/summarize-latency.ts [--singles] <result dir> ...");
const load = async (dir: string, name: string) => JSON.parse(await readFile(resolve(dir, name + ".json"), "utf8"));
const rows: Observation[] = [];
const pairs: ReturnType<typeof singlePairs> = [];
const conditions = new Set<string>();
const builds = new Map<string,string>();

for (const dir of directories) {
  if (singles) {
    const meta = await load(dir, "versions");
    assert(meta.singles, "Expected fixed single-sentence measurements");
    conditions.add(JSON.stringify([meta.model, meta.input, meta.profiles, meta.continuous ? "continuous" : "alternating"]));
    const samples = await load(dir, "raw");
    pairs.push(...singlePairs(samples, meta));
    rows.push(...samples);
  } else {
    const article = await load(dir, "article");
    assert.equal(article.sha256, createHash("sha256").update(JSON.stringify(article.passages)).digest("hex"));
    const current = await load(dir, "results");
    const first = await load(dir, current[0].variant + "-" + current[0].round);
    assert.equal(first.article, article.sha256);
    for (const row of current) {
      checkArticle(row);
      conditions.add(JSON.stringify([first.model, first.version, article.sha256, row.navigation ?? "jump"]));
      const stamp = row.build ?? "unrecorded";
      if (builds.has(row.variant)) assert.equal(builds.get(row.variant),stamp,"Build changed between runs");
      builds.set(row.variant,stamp);
    }
    rows.push(...current);
  }
}
assert.equal(conditions.size, 1, "Keep different experiment conditions separate");
function distribution(rows: Observation[], key: string) {
  const values = rows.map(row => row[key]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  values.sort((a,b) => a-b);
  const n = values.length;
  return {
    n, missing: rows.length - n,
    median: n ? (values[(n-1) >> 1] + values[n >> 1]) / 2 : null,
    p95: n ? values[Math.ceil(n * 0.95)-1] : null,
  };
}
const keys = singles ? ["first", "total"]
  : ["http", "first", "firstFrame", "firstReadable", "firstGap", "firstDone", "firstScreen", "screenFrame",
    "jumpHTTP", "jumpText", "jumpFrame", "jumpReadable", "jumpGap", "jumpDone", "full", "requests"];
const grouped = new Map<string, Observation[]>();
for (const r of rows) {
  assert(["baseline", "candidate"].includes(String(r.variant)));
  const groups = singles ? (r.paired ? ["all", "historical"] : ["all"]) : [r.warm ? "warm" : "fresh"];
  for (const group of groups) {
    const key = [r.variant, group, r.direct ? "direct" : "native", r.slots || "auto"].join("/");
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(r);
  }
}
const results = Object.fromEntries([...grouped].map(([name, samples]) => [name, {
  runs: samples.length,
  failures: samples.filter(s => singles ? !!s.error : articleProblems(s).length > 0).length,
  ...Object.fromEntries(keys.map(key => [key, distribution(samples,key)])),
}]));
console.log(JSON.stringify({ conditions: JSON.parse([...conditions][0]), builds:Object.fromEntries(builds), results,
  order: singles ? summarizeOrder(pairs) : undefined }, null, 2));
