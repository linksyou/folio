/** Compare the exact final text captured by benchmark:article. No second
 * translation, hand picking or dependency on request order. */
import assert from "node:assert/strict";
import { createHash, randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { preservesProtectedText } from "../../src/shared/protected-text.js";
import { contextFor } from "../../src/shared/translation-context.js";
import { technicalURL } from "../technical-corpus.js";
import { verifyPairs } from "./integrity.js";

const [oldFile, newFile, destination] = process.argv.slice(2);
assert(oldFile && newFile && destination, "usage: npm run review:article -- old-run.json new-run.json new-folder");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function read(file: string) {
  const json = await readFile(file, "utf8");
  const { article, model, version, metrics, texts, state } = JSON.parse(json);
  const { passages, source, title } = JSON.parse(await readFile(resolve(dirname(file), "article.json"), "utf8"));
  assert.equal(source, technicalURL);
  assert.equal(sha(JSON.stringify(passages)), article);
  assert(passages.length === 100 && passages.every((s: unknown) => typeof s === "string"));
  assert(texts.length === passages.length && texts.every((s: unknown) => typeof s === "string"));
  assert.equal(metrics.completed, texts.filter(Boolean).length);
  assert(!metrics.warm && !metrics.change, "Use an initial translation, not a cache replay or glossary edit");
  assert.equal(state.done.length, passages.length);
  return {
    paragraphs: passages as string[], texts: texts as string[], title, url: source,
    metadata: { article, model, version, sha256: sha(json), metrics },
  };
}
const control = await read(oldFile);
const trial = await read(newFile);
assert.deepEqual(control.paragraphs, trial.paragraphs);
assert.equal(control.title, trial.title);
assert.notEqual(control.metadata.sha256, trial.metadata.sha256, "Both files describe the same run");

const documents = [{ genre: "technical", title: control.title, url: control.url, attribution: "SQLite" }];
const samples = control.paragraphs.map((text, i) => ({
  id: `passage-${i+1}`, genre: "technical", text,
  // The reviewer sees the same short source context for both versions.
  context: contextFor("technical", control.title, control.paragraphs.slice(Math.max(0, i-2), i)),
}));
const raw = [], keys = [], pairs = [];
for (const [i, {id, genre, text:source, context}] of samples.entries()) {
  const answers = [control, trial].map(({texts}, n) => ({
    id, variant: n ? "candidate" : "baseline", text: texts[i], error: texts[i] ? "" : "missing",
    preserved: preservesProtectedText(source, texts[i]),
  }));
  raw.push(...answers);
  const [a,b] = randomInt(2) ? answers.reverse() : answers;
  keys.push({ id, A:a.variant, B:b.variant });
  pairs.push({ id, genre, source, context, markers: [], A:a.text, B:b.text });
}
const integrity = verifyPairs(pairs, keys, raw);
const manifest = { documents, samples, digest: sha(JSON.stringify(samples)) };
const versions = { baseline: control.metadata, candidate: trial.metadata, integrity };
// Existing reviews and sealed assignments must never be overwritten.
await mkdir(destination);
for (const [name, value] of Object.entries({ inputs:manifest, versions, raw, key:keys, pairs })) {
  await writeFile(resolve(destination, name + ".json"), JSON.stringify(value, null, 2), {flag:"wx"});
}
console.log("Anonymous pairs", pairs.length, "Source", control.metadata.article);
