import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { FloatingControls } from "../src/extension/page/FloatingControls.js";

test("hovering the progress control does not restart a tooltip or repeat a live announcement", () => {
  const dom = new JSDOM("<!doctype html><main></main>");
  const doc = dom.window.document;
  const ui = new FloatingControls(doc, {action:async () => {}});
  try {
    const root = doc.querySelector('[data-folio-ui="floating"]')!.shadowRoot!;
    const trigger = root.querySelector(".trigger")!;
    const counter = root.querySelector<HTMLElement>(".badge")!;
    const status = root.querySelector('[role="status"]')!;
    const titles = new dom.window.MutationObserver(() => {});
    titles.observe(trigger, {attributeFilter:["title"]});
    for (const completed of [9,10,99,100]) {
      const state = {status:"running", completed, total:108, failed:0, message:""} as const;
      ui.update(state);
      assert.equal(counter.textContent, completed + " / 108");
      assert.equal(counter.style.getPropertyValue("--digits"), "3");
      const node = status.firstChild;
      assert(node?.textContent?.includes(String(completed)));
      ui.update(state);
      assert.equal(status.firstChild, node);
    }
    assert.equal(titles.takeRecords().length, 0);
    titles.disconnect();
  } finally {
    ui.dispose();
    dom.window.close();
  }
});
