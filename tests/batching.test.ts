import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";

test("a long paragraph heads a shared request so following short passages do not each repeat the prompt", async () => {
  const long = "A long paragraph that takes more than six hundred characters to describe the harbor at dawn, " +
    "the ferries leaving one after another, and the people who wait on the pier for the first crossing. ".repeat(4);
  const dom = new JSDOM("<article>" +
    Array.from({ length: 8 }, (_, index) => index === 1
      ? `<p>${long} Section ${index}.</p>`
      : `<p>A short passage about the morning ferry. Section ${index}.</p>`).join("") +
    "</article>", { pretendToBeVisual: true });
  const requests: string[][] = [];
  const translator = new PageTranslator(dom.window.document, {
    async translate(_job, _revision, blocks) {
      requests.push(blocks.map(block => block.text));
      return { ok: true, result: blocks.map(({ id }) => ({ id, text: "清晨的渡船。" })) };
    },
    async cancel() {},
  });
  try {
    translator.setSchedule({ workers: 6, individual: false, useContext: true });
    translator.handle("start", "article", "revision");
    await translator.whenIdle();
    assert.equal(translator.getState().completed, 8);
    assert.equal(requests[0].length, 1, "the lead still streams alone");
    const second = requests[1];
    assert.ok(second.length > 1, "the long paragraph shares its request with following short ones");
    assert.match(second[0], /Section 1\./);
    assert.ok(second[1].includes("Section 2."));
    assert.equal(new Set(requests.flat()).size, 8);
  } finally {
    translator.dispose();
    dom.window.close();
  }
});
