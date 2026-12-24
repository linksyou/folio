import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { strToU8, unzipSync, zipSync } from "fflate";
import { epubFile } from "../src/extension/files/archive.js";
import { plainFile, type ReadingFile } from "../src/extension/files/document.js";
import { markdownFile } from "../src/extension/files/markdown.js";
import { translateFile } from "../src/extension/files/translate.js";
import type { TranslationContext } from "../src/shared/translation-context.js";
import { epub } from "./fixtures/reading.js";

async function requests(file: ReadingFile, useContext = true, individual = true) {
  const calls: {text: string; ctx?: TranslationContext}[] = [];
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision: "1", workers: 1, useContext, individual }),
    async translate(blocks, _priority, _preview, _signal, ctx) {
      for (const block of blocks) calls.push({text: block.text, ctx});
      return blocks.map(b => ({ id: b.id, text: "译 " + b.text }));
    }, close() {},
  }, { visible: new Set(), completed: new Map(), retrySingles: false, update() {} });
  return calls;
}

test("only reuse an ambiguous file passage when its reading context agrees", async () => {
  const file = plainFile("I caught a fish.\nBank\nMy savings are safe.\nBank");
  const contextual = await requests(file);
  assert.deepEqual(contextual.filter(c => c.text === "Bank").map(c => c.ctx?.previous?.at(-1)),
    ["I caught a fish.", "My savings are safe."]);
  const legacy = await requests(file, false);
  assert.equal(legacy.filter(c => c.text === "Bank").length, 1);
  assert(legacy.every(c => c.ctx === undefined));
  const same = await requests(plainFile("Go.\n".repeat(200)));
  assert.equal(same.length, 3);
});

test("the reader recognizes papers and code documents using structure, falling back to prose", async () => {
  const doc = markdownFile("# Measuring rainfall\n\n## Abstract\n\nA new method.\n\n## Results\n\nMore rain.");
  const rows = await requests(doc);
  assert(rows.every(r => r.ctx?.genre === "academic"));
  assert.deepEqual(rows.at(-1)?.ctx?.previous, ["Results"]);
  assert.equal(rows.at(-1)?.ctx?.heading, "Measuring rainfall");
  assert.equal(rows.at(-2)?.ctx?.previous, undefined);
  const prose = await requests(plainFile("We talked about abstract art."));
  assert.equal(prose[0].ctx?.genre, "article");
  const code = await requests(markdownFile("# Configure the client\n\n```js\nrunPrivate()\n```\n\nDone."));
  assert.equal(code[0].ctx?.genre, "technical");
  assert(!JSON.stringify(code).includes("runPrivate"));
});

test("a table cell is isolated from prose in adjacent cells and below the table", async () => {
  const file = markdownFile("## Store\n\nCost | Quantity\n--- | ---\nLow | Few\n\nThis week only.");
  for (const individual of [true, false]) {
    const rows = await requests(file, true, individual);
    assert(rows.length >= 6);
    assert(rows.every(row => !row.ctx?.previous?.length));
  }
});

test("EPUB reads the subject locally, and never presents the preceding chapter as part of a new one", async () => {
  const dom = new JSDOM();
  const parser = globalThis.DOMParser;
  globalThis.DOMParser = dom.window.DOMParser;
  try {
    const archive = unzipSync(epub);
    const key = "Book/novel.opf";
    const book = new TextDecoder().decode(archive[key]);
    archive[key] = strToU8(book.replace("<manifest>",
      '<metadata><dc:subject xmlns:dc="http://purl.org/dc/elements/1.1/">Private shelf -- Fiction</dc:subject></metadata><manifest>'));
    archive["Book/b.xhtml"] = strToU8("<body><p>The gate closed.</p></body>");
    archive["Book/a.xhtml"] = strToU8("<body><p>Much later.</p><p>Winter came.</p></body>");
    const rows = await requests(epubFile(zipSync(archive)));
    assert(rows.every(row => row.ctx?.genre === "literature"));
    assert(!JSON.stringify(rows).includes("Private shelf"));
    assert.equal(rows[1].ctx?.previous, undefined);
    assert.deepEqual(rows[2].ctx?.previous, ["Much later."]);
  } finally {
    globalThis.DOMParser = parser;
    dom.window.close();
  }
});

test("math notation takes the scientific register and incomplete references do not leak into the next passage", async () => {
  const paper = markdownFile([
    "# Time at sea", "An independent clock was used. The reference value is $T_0$.",
    "The corrected value is $T_1$.", "Surveyors measured local time.", "A final reading at $t$ was recorded.",
  ].join("\n\n"));
  const rows = await requests(paper);
  const formula = rows.find(r=>r.text.startsWith("The corrected"))!;
  assert.equal(formula.ctx?.genre,"academic");
  assert.equal(formula.ctx?.heading,"Time at sea");
  assert.deepEqual(formula.ctx?.previous,["An independent clock was used."]);
  assert.equal(rows[3].ctx?.previous,undefined);
  assert.deepEqual(rows[4].ctx?.previous,["Surveyors measured local time."]);
  assert(!JSON.stringify(rows).includes("$T_"));
});

test("mathematical context excludes unfinished statements and long truncated fragments", async () => {
  const article = markdownFile([
    "Both terms are positive. We can infer from $v$ that",
    "The speed varies as $t$. The summation then yields:",
    "The mean is $m$.", "Small deviations ".repeat(15)+"cancel.",
    "A second value is $r$.",
  ].join("\n\n"));
  const rows = await requests(article);
  assert.deepEqual(rows[1].ctx?.previous,["Both terms are positive."]);
  assert.equal(rows[2].ctx?.previous,undefined);
  assert.equal(rows[4].ctx?.previous,undefined);
});
