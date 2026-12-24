import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import type { PageBlock } from "../src/extension/page/batches.js";
import { ReadingWindow } from "../src/extension/page/ReadingWindow.js";

test("short scrolls have a covered viewport, jumps, resizes and previous observers cannot reuse stale bounds", () => {
  const { window } = new JSDOM("<main></main>");
  const callbacks: ((el: HTMLElement) => void)[] = [];
  Object.assign(window, {
    innerWidth: 1320, innerHeight: 600, scrollX: 0, scrollY: 0,
    IntersectionObserver: class {
      constructor(notify: (entries: { isIntersecting: boolean; target: HTMLElement }[]) => void) {
        callbacks.push(el => notify([{ isIntersecting: true, target: el }]));
      }
      observe() {}
      disconnect() {}
    },
  });
  const blocks = Array.from({ length: 200 }, (_, i): PageBlock => {
    const element = window.document.createElement("p"), source = String(i);
    const key = element.appendChild(window.document.createTextNode(source));
    return { element, key, id: source, source, sourceRevision: 1, lastDispatched: 0,
      chunks: [], translatedChunks: new Map(), partialChunks: new Map(), status: "completed",
      range: { element, source, nodes: [key], before: null, after: null } };
  });
  const viewport = new ReadingWindow(window.document);
  const measure = (block: PageBlock) => {
    const top = Number(block.id) * 100 - window.scrollY;
    return { top, bottom: top + 50 };
  };
  viewport.reset(blocks, measure);
  assert(viewport.coversScroll());
  Object.assign(window, { scrollY: 599 });
  assert(viewport.coversScroll());
  Object.assign(window, { scrollY: 600 });
  assert(!viewport.coversScroll());
  Object.assign(window, { scrollY: 9500 });
  viewport.recenter(measure);
  assert(viewport.coversScroll());
  assert(![...viewport.nearby].includes(blocks[0]));
  assert([...viewport.nearby].includes(blocks[95]));
  Object.assign(window, { scrollX: 20 });
  assert(!viewport.coversScroll());
  Object.assign(window, { innerHeight: 480 });
  viewport.recenter(measure);
  assert.equal(callbacks.length, 2);
  callbacks[0](blocks[1].element);
  assert(![...viewport.nearby].includes(blocks[1]));
  callbacks[1](blocks[1].element);
  assert([...viewport.nearby].includes(blocks[1]));
  Object.assign(window, { innerWidth: 786 });
  assert(!viewport.coversScroll());
  viewport.clear();
  assert(!viewport.coversScroll());
  window.close();
});
