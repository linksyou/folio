import { test } from "node:test";
import assert from "node:assert/strict";
import { pageOrder, type Glyph } from "../src/extension/files/pdf-order.js";
import { printable } from "../src/extension/files/pdf-export.js";
import { passage, type ReadingFile } from "../src/extension/files/document.js";
import { JSDOM } from "jsdom";

const run = (x: number, y: number, text: string, width = 220, height = 10): Glyph => ({x, y, width, height, text});
const layout = (...items: Glyph[]) => pageOrder(items, 600, 800);

test("PDF · full-width abstract, interleaved columns and footer are distinct regions", () => {
  const page = layout(
    run(563, 29, "1", 7), run(40, 25, "Report", 520, 18),
    run(70, 45, "Overview of the findings.", 460),
    run(330, 70, "Readers"), run(330, 82, "follow this"), run(330, 94, "lane last."),
    run(50, 82, "the left"), run(50, 70, "Start with"), run(50, 94, "column."),
    run(90, 125, "A full-width note.", 410), run(250, 784, "58", 10));
  assert.deepEqual(page.map(p => p.text),
    ["Report","Overview of the findings.","Start with the left column.","Readers follow this lane last.","A full-width note."]);
  assert(page[0].heading);
  assert(page[2].box[2] < .5 && page[3].box[0] > .5);
});

test("PDF · cross-column continuation keeps both selectable rectangles and joins soft wraps", () => {
  const page = layout(
    run(60, 58, "An early"), run(60, 70, "route to the"), run(60, 82, "har-"),
    run(324, 58, "bour runs"), run(324, 70, "through"), run(324, 82, "the woods."));
  assert.equal(page.length, 1);
  assert.equal(page[0].text, "An early route to the harbour runs through the woods.");
  assert(page[0].continuation && page[0].continuation[0] > .5);
  const terms = layout(run(43,50,"A round-trip ticket."), run(43,90,"The round-"), run(43,102,"trip price."));
  assert.equal(terms[1].text,"The round-trip price.");
});

test("PDF · embedded indices stay with prose, display formulas stay out of translation", () => {
  const page = layout(run(40, 40, "The value of y", 100), run(141, 36, "2", 6, 6),
    run(150, 40, "has changed.",110), run(41, 68, "Ω = 2πf", 90), run(55, 80, "+ X",60),
    run(40,105,"Consider the boundary values."));
  assert.deepEqual(page.map(p=>p.math), [false,true,false]);
  assert(page[0].text.includes("y2") && page[1].text.includes("X"));
  assert.equal(page[2].text,"Consider the boundary values.");
});

test("PDF · CJK wraps, unaligned columns, RTL and off-page glyphs", () => {
  assert.deepEqual(layout(run(52,42,"清风拂"),run(52,54,"过湖面。"), run(680,65,"Outside")).map(x=>x.text), ["清风拂过湖面。"]);
  const pieces: Glyph[] = [];
  for (let y=20; y<=80; y+=12) {
    pieces.push({...run(345,y,"اليمين"), rtl:true}, {...run(30,y+5,"اليسار"), rtl:true});
  }
  const a = layout(...pieces.reverse());
  assert(a[0].text.startsWith("اليمين") && a.at(-1)?.text.startsWith("اليسار"));
  assert.equal(layout().length,0);
});

test("PDF · offline output treats file, partial source and model output as text", async () => {
  const dom = new JSDOM();
  const old = globalThis.document;
  Object.assign(globalThis,{document:dom.window.document});
  const snippet = '</p><img src="https://invalid.example" onerror="demo()">';
  const pdf: ReadingFile = {
    format:"txt", raw:snippet, passages:["Translated",snippet].map(s=>({...passage(s,0,s.length),page:0})),
    pdf: {pages:[{width:600,height:800}], draw:async()=>assert.fail("No page bitmap in translation-only output"), close(){}},
  };
  try {
    const signal = new AbortController();
    const result = await printable(pdf,new Map([[0,snippet]]),false,"</title><script>demo()</script>.pdf",signal.signal);
    const doc = new JSDOM(await result.text()).window.document;
    assert.equal(doc.querySelectorAll("script,img,link,iframe").length,0);
    assert.equal(doc.querySelectorAll("p").length,2);
    assert.equal(doc.querySelector("p")?.textContent, snippet);
    assert(doc.querySelector("meta[http-equiv]")?.getAttribute("content")?.includes("default-src 'none'"));
    signal.abort();
    await assert.rejects(printable(pdf,new Map(),true,"doc",signal.signal), {name:"AbortError"});
  } finally { Object.assign(globalThis,{document:old}); dom.window.close(); }
});
