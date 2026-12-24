import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { affectedHosts, changedParagraphs } from "../src/extension/page/changed-sources.js";
import type { PageBlock } from "../src/extension/page/batches.js";
import { collectRanges } from "../src/extension/page/extract.js";

test("an indexed mutation delivery covers each ancestor, attribute scope, and moved subtree", () => {
  const dom = new JSDOM('<main><article><p><b>Title</b> line.</p><p>Still.</p></article><aside><p>Aside.</p></aside><section><p>Last.</p></section><footer>Unrelated</footer></main>');
  try {
    const { document } = dom.window;
    const hosts = [...document.querySelectorAll<HTMLElement>("*")];
    const observe = new dom.window.MutationObserver(() => {});
    observe.observe(document, {subtree:true, childList:true, attributes:true, characterData:true});
    const verify = () => {
      const records = observe.takeRecords();
      assert(records.length);
      const touched = affectedHosts(records);
      for (const host of hosts) {
        const expected = records.some(r => host.contains(r.target)
          || (r.type === "attributes" && r.target.contains(host))
          || [...r.addedNodes,...r.removedNodes].some(node => node.contains(host)));
        assert.equal(touched(host), expected, host.outerHTML);
      }
    };
    document.querySelector("b")!.firstChild!.textContent = "Subtitle";
    verify();
    document.querySelector("article")!.toggleAttribute("hidden");
    verify();
    document.querySelector("p")!.prepend("Ahead of the label. ");
    document.querySelector("section")!.append(document.querySelector("aside")!);
    document.querySelector("article")!.remove();
    verify();
    observe.disconnect();
  } finally { dom.window.close(); }
});

test("many edits in the middle of paragraphs keep their owners and reading priorities", () => {
  const prose = "A long sentence from the newspaper is printed in the middle of the paragraph. ".repeat(2);
  const dom = new JSDOM("<main>" + ("<p>Yesterday <em>" + prose + "</em> noon.</p>").repeat(80) + "</main>");
  try {
    const { document } = dom.window;
    const ranges = collectRanges(document);
    assert.equal(ranges.length,80);
    const blocks = ranges.map((range,i) => {
      range.readingPriority = i % 2 ? 1 : 0;
      return { range, source:range.source, element:range.element, key:range.nodes[0] } as PageBlock;
    });
    const byNode = new Map(blocks.map(b=>[b.key,b]));
    const observer = new dom.window.MutationObserver(() => {});
    observer.observe(document,{characterData:true, subtree:true});
    for (const em of document.querySelectorAll("em")) em.firstChild!.textContent = prose + "Today.";
    const records = observer.takeRecords();
    const dirty = changedParagraphs(records, blocks, byNode, document);
    assert.equal(dirty?.size,80);
    for (const b of blocks) assert.equal(dirty?.get(b.element),b.range.readingPriority);
    document.querySelector("main")!.append(document.createElement("article"));
    assert.equal(changedParagraphs(records, blocks, byNode, document), undefined);
    document.querySelector("em")!.firstChild!.textContent = "Short";
    assert.equal(changedParagraphs(observer.takeRecords(), blocks, byNode, document), undefined);
    observer.disconnect();
  } finally { dom.window.close(); }
});
