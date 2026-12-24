/** Preserve natural paragraphs or group complete sentences, without executing site scripts. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

export const technicalURL = "https://www.sqlite.org/atomiccommit.html";

function wholeSentences(paragraphs: string[]) {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const text: string[] = [];
  for (const paragraph of paragraphs) {
    let current = "";
    for (const { segment } of segmenter.segment(paragraph)) {
      if (current.length >= 117 || current.length > 50 && current.length + segment.length > 220) {
        text.push(current.trim());
        current = "";
      }
      current += segment;
    }
    if (current) text.push(current.trim());
  }
  return text.filter(p => p.length >= 32);
}

export function articleFromHtml(source: string, mode: "paragraphs" | "sentences") {
  const dom = new JSDOM(source);
  const paragraphs = [...dom.window.document.querySelectorAll("p")]
    .map(el => el.textContent!.replace(/\s+/gu, " ").trim()).filter(t => t.length >= 32 && /[.?!]$/.test(t));
  dom.window.close();
  const passages = (mode === "paragraphs" ? paragraphs : wholeSentences(paragraphs)).slice(0, 100);
  if (new Set(passages).size !== 100) throw Error("Expected 100 distinct complete passages.");
  return {
    title: "Atomic Commit In SQLite", source: technicalURL, mode, passages, chars: passages.join("").length,
    sha256: createHash("sha256").update(JSON.stringify(passages)).digest("hex"),
  };
}

export async function technicalCorpus() {
  const source = process.env.FOLIO_ARTICLE_HTML
    ? await readFile(process.env.FOLIO_ARTICLE_HTML, "utf-8") : await (await fetch(technicalURL)).text();
  return articleFromHtml(source, process.env.FOLIO_ARTICLE_PARAGRAPHS === "1" ? "paragraphs" : "sentences");
}
