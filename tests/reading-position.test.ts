import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { holdPosition } from "../src/extension/page/reading-position.js";
import type { PageBlock } from "../src/extension/page/batches.js";

type Rect = { top: number; bottom: number };

function setup(rects: Rect[]) {
  const dom = new JSDOM(`<!doctype html><html><body>${rects.map(() => "<p></p>").join("")}</body></html>`);
  Object.defineProperty(dom.window, "scrollY", { value: 500, configurable: true });
  // jsdom does not expose a scrolling element; the document scrollport is html.
  Object.defineProperty(dom.window.document, "scrollingElement", {
    value: dom.window.document.documentElement, configurable: true,
  });
  const live = rects.map((rect) => ({ ...rect }));
  const elements = [...dom.window.document.querySelectorAll<HTMLElement>("p")];
  const index = new Map<Element, number>(elements.map((element, i) => [element, i]));
  dom.window.Element.prototype.getBoundingClientRect = function () {
    const rect = live[index.get(this) ?? -1] ?? { top: 0, bottom: 0 };
    return { ...rect, height: rect.bottom - rect.top, width: 0, left: 0, right: 0, x: 0, y: rect.top, toJSON() {} } as DOMRect;
  };
  const scrolls: number[] = [];
  dom.window.scrollBy = ((options: { top?: number }) => { scrolls.push(options.top ?? 0); }) as typeof dom.window.scrollBy;
  const blocks = elements.map((element, i) => ({ element, status: "pending", id: String(i) }) as unknown as PageBlock);
  return { dom, live, blocks, scrolls };
}

test("an unchanged paragraph inside the viewport stays put when a sliver above grows", () => {
  // 0: changed paragraph above the viewport, 1: sliver straddling the top, 2: paragraph being read.
  const { dom, live, blocks, scrolls } = setup([
    { top: -100, bottom: -20 },
    { top: -40, bottom: 30 },
    { top: 30, bottom: 200 },
  ]);
  try {
    const restore = holdPosition(blocks, [blocks[0]]);
    assert.equal(typeof restore, "function");
    // The changed paragraph grew by 60px, pushing both rows down.
    live[1].top += 60; live[1].bottom += 60;
    live[2].top += 60; live[2].bottom += 60;
    restore!();
    assert.deepEqual(scrolls, [60]);
  } finally { dom.window.close(); }
});

test("a changed sliver above the fold does not push the paragraph being read", () => {
  const { dom, live, blocks, scrolls } = setup([
    { top: -50, bottom: 10 },
    { top: 10, bottom: 200 },
  ]);
  try {
    const restore = holdPosition(blocks, [blocks[0]]);
    live[0].bottom += 60;
    live[1].top += 60; live[1].bottom += 60;
    restore!();
    assert.deepEqual(scrolls, [60]);
  } finally { dom.window.close(); }
});

test("a paragraph showing a line above the fold is held when it grows", () => {
  const { dom, live, blocks, scrolls } = setup([
    { top: -37, bottom: 23 },
    { top: 23, bottom: 200 },
  ]);
  try {
    const restore = holdPosition(blocks, [blocks[0]]);
    live[0].bottom += 40;
    live[1].top += 40; live[1].bottom += 40;
    restore!();
    // The anchor is the straddling paragraph itself; its top did not move.
    assert.deepEqual(scrolls, []);
  } finally { dom.window.close(); }
});

test("changes below the viewport need no scroll compensation", () => {
  const { dom, live, blocks, scrolls } = setup([
    { top: 100, bottom: 200 },
    { top: 200, bottom: 300 },
  ]);
  try {
    const restore = holdPosition(blocks, [blocks[0]]);
    live[0].bottom += 60;
    live[1].top += 60; live[1].bottom += 60;
    assert.equal(restore, undefined);
    assert.deepEqual(scrolls, []);
  } finally { dom.window.close(); }
});

test("with no row inside the viewport a straddling row is still held", () => {
  const { dom, live, blocks, scrolls } = setup([
    { top: -100, bottom: -20 },
    { top: -50, bottom: 20 },
  ]);
  try {
    const restore = holdPosition(blocks, [blocks[0]]);
    live[1].top += 60; live[1].bottom += 60;
    restore!();
    assert.deepEqual(scrolls, [60]);
  } finally { dom.window.close(); }
});
