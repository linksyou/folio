/** Build an offline ballot. Deliberately read only the anonymized translations
 * and document manifest. The assignment key stays outside this HTML file. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const [manifest, file, out] = process.argv.slice(2);
assert(manifest && file && out, "usage: tsx scripts/review/build.ts inputs.json pairs.json review.html");
const local = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
const [html, script, source, body] = await Promise.all([
  local("form.html"), local("form.js"), readFile(manifest, "utf8"), readFile(file, "utf8"),
]);
const hash = createHash("sha256").update(body).digest("hex");
const {documents, samples} = JSON.parse(source);
const pairs = JSON.parse(body).map(({id,genre,source,context,markers,A,B}: {
  id:string; genre:string; source:string; context:unknown; markers:unknown; A?:string; B?:string;
}) => {
  const sample = samples.find((s: {id:string}) => s.id === id);
  assert(sample && sample.text === source && sample.genre === genre, "Mismatched source " + id);
  return {id,genre,source,context,markers,A,B};
});
assert(pairs.length > 0 && pairs.length === new Set(pairs.map((p:{id:string})=>p.id)).size, "Use a single paired round");
for (const doc of documents) assert(/^https?:$/.test(new URL(doc.url).protocol));
const data = JSON.stringify({hash, documents, pairs}).replaceAll("<","\\u003c");
await writeFile(out, html.replace("__SCRIPT__", () => script).replace("__DATA__", () => data));
console.log({pairs:pairs.length,hash});
