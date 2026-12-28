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
    assert.equal(root.querySelector(".badge,.progress"), null);
    const status = root.querySelector('[role="status"]')!;
    const titles = new dom.window.MutationObserver(() => {});
    titles.observe(trigger, {attributeFilter:["title"]});
    for (const completed of [9,10,99,100]) {
      const state = {status:"running", completed, total:108, failed:0, message:""} as const;
      ui.update(state);
      assert.equal(trigger.getAttribute("aria-label"), "查看翻译状态");
      const node = status.firstChild;
      assert.equal(node?.textContent, "翻译中…");
      ui.update(state);
      assert.equal(status.firstChild, node);
    }
    for (const statusName of ["partial", "failed"] as const) {
      ui.update({status:statusName, completed:statusName === "partial" ? 107 : 0, total:108, failed:1,
        message:"108 段失败", error:{code:"TIMEOUT",message:"网络连接失败"}});
      assert.equal(root.querySelector<HTMLElement>(".panel")!.hidden, true);
      assert.equal(status.textContent,"");
      (trigger as HTMLElement).click();
      assert.doesNotMatch(root.querySelector(".panel")!.textContent!, /段|失败|108|重试/);
      (trigger as HTMLElement).click();
    }
    assert.equal(titles.takeRecords().length, 0);
    titles.disconnect();
  } finally {
    ui.dispose();
    dom.window.close();
  }
});
