import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";
import type { TranslationContext } from "../src/shared/translation-context.js";

const original = "The loan was approved for a new house.";
const changed = "Water was running high after the heavy rain.";
const shared = "They made their way to the bank.";
const distant = "Our train left early the following morning.";
const island = "Morning light fell across a different neighbourhood.";

function writing() {
  const dom = new JSDOM(`<main><article><h1>Spring</h1><p>${original}</p>
    <p>${shared}</p><p>The path went past a row of houses.</p><p>${distant}</p></article>
    <article><p>${island}</p></article></main>`, { pretendToBeVisual: true });
  const doc = dom.window.document;
  const requests: { text: string; context?: TranslationContext }[] = [];
  const translator = new PageTranslator(doc, {
    async translate(_job, _revision, blocks, options) {
      return { ok: true, result: blocks.map(({ id, text }, i) => {
        const context = options?.contexts?.[i];
        requests.push({ text, context });
        return { id, text: context?.previous?.includes(changed) ? "河岸" : "银行" };
      }) };
    },
    async cancel() {},
  });
  const start = async (useContext = true, action: "start" | "polish" = "start") => {
    requests.length = 0;
    translator.setSchedule({ workers: 2, individual: true, useContext });
    translator.handle(action, "round", "settings");
    await translator.whenIdle();
    assert.equal(translator.getState().completed, 6);
    return requests.map(entry => entry.text);
  };
  const close = () => { translator.dispose(); dom.window.close(); };
  const restore = async () => {
    translator.handle("restore");
    await translator.whenIdle();
  };
  return { doc, start, restore, requests, close, paragraph: (i: number) => doc.querySelectorAll("p")[i] };
}

test("a changed neighbour invalidates only the paragraphs that used it, even on the same DOM nodes", async () => {
  const f = writing();
  try {
    await f.start();
    assert.equal(f.paragraph(1).querySelector(".folio-translation")?.textContent, "银行");
    await f.restore();
    f.paragraph(0).firstChild!.nodeValue = changed;
    const called = await f.start();
    assert.ok(called.includes(shared));
    assert.equal(f.paragraph(1).querySelector(".folio-translation")?.textContent, "河岸");
    assert.ok(!called.includes(island));
    assert.ok(!called.includes(distant));
    await f.restore();
    assert.deepEqual(await f.start(), []);
  } finally { f.close(); }
});

test("a new article heading invalidates a distant paragraph but never a neighbouring story", async () => {
  const f = writing();
  try {
    await f.start();
    await f.restore();
    f.doc.querySelector("h1")!.firstChild!.nodeValue = "Autumn by the river";
    const called = await f.start();
    assert.ok(called.includes(distant));
    assert.equal(f.requests.find(r => r.text === distant)?.context?.heading, "Autumn by the river");
    assert.ok(!called.includes(island));
  } finally { f.close(); }
});

test("a deliberate refinement survives restore, and a context-free transport keeps its old reuse scope", async () => {
  const f = writing();
  try {
    await f.start(true, "polish");
    assert.ok(f.requests.every(r => r.context?.polish));
    await f.restore();
    assert.deepEqual(await f.start(), []);
    await f.restore();
    assert.equal((await f.start(false)).length, 6);
    await f.restore();
    f.paragraph(0).firstChild!.nodeValue = changed;
    assert.deepEqual(await f.start(false), [changed]);
    await f.restore();
    assert.equal((await f.start(true)).length, 6);
  } finally { f.close(); }
});

test("a later story keeps its own heading even beyond the first page of the feed", async () => {
  const dom = new JSDOM("<main>" + ["Money", "Rivers"].map(title =>
    "<article><h1>" + title + "</h1>" +
    Array.from({length: 12}, (_, i) => "<p>Another line of article text with index " + i + ".</p>").join("") +
    "<p>" + shared + "</p></article>").join("") + "</main>", { pretendToBeVisual: true });
  const headings: (string | undefined)[] = [];
  const translator = new PageTranslator(dom.window.document, {
    async translate(_job, _revision, rows, options) {
      rows.forEach(({text}, i) => { if (text === shared) headings.push(options?.contexts?.[i].heading); });
      return { ok: true, result: rows.map(({id}) => ({ id, text: "记录" })) };
    },
    async cancel() {},
  });
  try {
    translator.setSchedule({workers: 2, individual: true, useContext: true});
    translator.handle("start", "stories", "one");
    await translator.whenIdle();
    assert.deepEqual(headings.sort(), ["Money", "Rivers"]);
  } finally { translator.dispose(); dom.window.close(); }
});
