import assert from "node:assert/strict";
import { test } from "node:test";
import { articleFromHtml } from "../scripts/technical-corpus.js";

test("keep natural paragraph boundaries and distinguish the shorter benchmark", () => {
  const paragraphs = Array.from({ length: 101 }, (_, i) => [
    `Passage ${i} describes a distant headland, the shipping lanes around it, and a ferry that leaves the small harbor at the same time every evening.`,
    `The captain's log at stop ${i} records fog near the headland that morning.`,
  ]);
  const html = "<p>Contents</p>" + paragraphs.map(([a, b]) => `<p><i>${a}</i>\n   ${b}</p>`).join("");
  const natural = articleFromHtml(html, "paragraphs");
  const short = articleFromHtml(html, "sentences");
  assert.deepEqual(natural.passages, paragraphs.slice(0, 100).map(p => p.join(" ")));
  assert.deepEqual(short.passages, paragraphs.slice(0, 50).flat());
  assert.notEqual(natural.sha256, short.sha256);
  assert.equal(natural.chars, natural.passages.join("").length);
  assert.throws(() => articleFromHtml("<p>Only a page heading</p>", "paragraphs"), /100 distinct/);
});
