/** Freeze the test corpus without looking at translations. Fetch public documents
 * only on an explicit run. JSDOM does not execute remote scripts or load assets. */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { contextFor, type Genre } from "../src/shared/translation-context.js";
import type { ProtectedText } from "../src/shared/protected-text.js";

import { corpora } from "./holdout-sources.js";

const name = process.env.FOLIO_HOLDOUT_SET ?? "first";
if (!Object.hasOwn(corpora, name)) throw Error("Unknown holdout set " + name);
const {seed, prefix, sources} = corpora[name as keyof typeof corpora];
const fullSentences = ["station", "refine", "finish", "shipping"].includes(name);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function extract(el: Element, genre: Genre) {
  const protectedText: ProtectedText[] = [];
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll("script, style, [hidden], .ltx_tag, .ltx_note, .ltx_role_footnote").forEach(n => n.remove());
  const speaker = genre === "dialogue" ? copy.querySelector("strong") : null;
  speaker?.remove();
  for (const part of copy.querySelectorAll("code, math, kbd, var, samp, .tt")) {
    if (!copy.contains(part)) continue;
    const token = `⟪FOLIO:${protectedText.length}⟫`;
    const text = (part.getAttribute("alttext") || part.textContent || "").replace(/\s+/gu, " ").trim();
    if (!text) continue;
    protectedText.push({ text, token });
    part.replaceWith(token);
  }
  const text = copy.textContent!.replace(/\s+/gu, " ").trim();
  return { text, protectedText };
}

const out = resolve(process.env.FOLIO_HOLDOUT_FILE ?? "test-results/holdout/inputs.json");
const archive = process.env.FOLIO_CORPUS_DIR;
const documents = [];
const samples = [];
for (const [genre, url, title, selector, attribution] of sources) {
  const source = archive ? await readFile(resolve(archive, genre + ".html"), "utf8") : await (await fetch(url)).text();
  const dom = new JSDOM(source);
  const paragraphs = [...dom.window.document.querySelectorAll(selector)].map(node => extract(node, genre));
  dom.window.close();
  // Long-form reporting uses long paragraphs. Keep complete sentences
  // with their immediate neighbours, discarding credits and captions.
  if (genre === "news") {
    const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
    const lines = paragraphs.filter(p=>p.text.length > 70 && !/NASA\/|credits?:|\bphoto:/iu.test(p.text))
      .flatMap(p => [...segmenter.segment(p.text)].map(s => ({ text: s.segment.trim(), protectedText: [] })));
    paragraphs.splice(0, paragraphs.length, ...lines);
  }
  const seen = new Set<string>();
  const candidates = paragraphs.flatMap(({ text, protectedText }, index) => {
    if (genre === "academic" && protectedText.length === 0) return [];
    // Intl.Segmenter can end a sentence after an initial in a person's name.
    if (fullSentences && genre === "news" &&
        (/\b[A-Z]\.$/.test(text) || !/^[A-Z0-9]/.test(text) || /^(?:Left|Center|Right|Top|Bottom):/.test(text))) return [];
    if (genre === "literature" && (index < paragraphs.length * 0.08 || index > paragraphs.length * 0.93)) return [];
    if (genre === "dialogue" && (index < 18 || index >= paragraphs.length - 20)) return [];
    const maxLength = fullSentences && genre === "academic" ? 640 : 380;
    if (text.length < 55 || text.length > maxLength || (text.match(/[A-Za-z]+/g)?.length ?? 0) < 10 ||
      /https?:|Gutenberg|illustration:|photo credit|image credit|NASA\/|copyright|click here|^read more/iu.test(text) ||
      seen.has(text)) return [];
    seen.add(text);
    const id = prefix + genre + "-" + (index + 1);
    const context = contextFor(genre, title, paragraphs.slice(Math.max(0,index-2),index).map(p => p.text));
    return [{ id, index, genre, text, protectedText, context, rank: hash(seed + "/" + id) }];
  }).sort((a,b) => a.rank.localeCompare(b.rank, "en"));
  if (candidates.length < 20) throw Error(genre + " has only " + candidates.length + " eligible paragraphs");
  const subset = candidates.slice(0, 20);
  samples.push(...subset);
  console.log(genre, candidates.length, subset.length, subset.reduce((n,s) => n + s.protectedText.length, 0));
  documents.push({ genre, url, attribution, selector, title, sha256: hash(source), eligible: candidates.length });
}
await mkdir(resolve(out, ".."), { recursive: true });
const digest = hash(JSON.stringify(samples));
await writeFile(out, JSON.stringify({ seed, documents, digest, samples }, null, 2), { flag: "wx" });
console.log(samples.length, digest);
