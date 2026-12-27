import assert from "node:assert/strict";
import { story } from "../tests/fixtures/reading.js";
import type { FileActions } from "./check-files.js";
import { pass } from "./reading-checks.js";

/** Exercise the live interactive reader, including a document beyond the
 * lazy-rendering threshold. Keep the same textarea and selection during a reflow. */
export async function checkProofreading({reader, pick, translate, worker, download}: FileActions) {
  const book = Array.from({ length: 257 }, (_, i) => story[1 + i % 5][0]).join("\n\n");
  await pick("Proof.txt", book);
  await translate();
  const action = (id: string) => reader.locator("#"+id).click();
  const calls = () => worker.evaluate(() => [nativeFixture.requests.length, nativeFixture.calls.length]);
  const before = await calls();
  const column = reader.locator("#columns");
  const input = reader.locator("#edit-text");
  const row = reader.locator('#passages section[data-index="130"]');
  const page = reader.locator("#reading");
  const top = async () => {
    await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return (await row.boundingBox())!.y;
  };
  const bounds = () => row.evaluate(async r => {
    // Measure alignment in the final layout, including the end of the short
    // slide. The in-flight translation can be up to 7px from its final edge.
    await Promise.all(r.getAnimations({subtree:true})
      .filter(a => a.id === "folio-layout").map(a => a.finished));
    const src = r.querySelector(".source")!.getBoundingClientRect();
    const out = (r.querySelector("#editor[open]") ?? r.querySelector(".result"))!.getBoundingClientRect();
    return { stack: src.bottom <= out.top && Math.abs(src.left-out.left) < 1,
      split: src.right < out.left && Math.abs(src.top-out.top) < 1 };
  });
  assert.equal(await column.getAttribute("aria-pressed"), "false");
  await row.scrollIntoViewIfNeeded();
  await row.locator(".edit-action").waitFor();
  await row.evaluate(e => window.scrollBy(0, e.getBoundingClientRect().top - 188));
  assert((await bounds()).stack);
  const pen = row.locator(".edit-action");
  const point = (await pen.boundingBox())!;
  const opacity = () => pen.evaluate(async node => {
    // A scroll can defer Chromium's :hover update until the next frame,
    // even after elementFromPoint already hits the correct paragraph.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    getComputedStyle(node).opacity;
    await Promise.allSettled(node.getAnimations().map(a => a.finished));
    return Number(getComputedStyle(node).opacity);
  });
  for (const dx of [-15, -2, 8]) {
    await reader.mouse.move(point.x + dx, point.y + 16);
    assert.equal(await opacity(), 1, "the pencil stays visible between the text and its margin");
  }
  assert(await row.locator(".result").evaluate(e => {
    const font = document.documentElement.dataset.font === "serif" ? "--song" : "--text";
    const sample = document.createElement("span");
    sample.style.fontFamily = "var(" + font + ")";
    e.append(sample);
    const matches = getComputedStyle(e).fontFamily === getComputedStyle(sample).fontFamily;
    sample.remove();
    return matches;
  }), "reader must use the selected typeface");
  pass("file · proofreading pencil has no hover gap and the selected typeface is applied");
  await action("translation-only");
  assert(await row.locator(".source").isHidden());
  await reader.keyboard.down("o");
  assert(await row.locator(".result").isHidden());
  assert.match(await reader.locator("#download").getAttribute("aria-label") ?? "", /下载译文/);
  await reader.keyboard.up("o");
  await column.click();
  assert((await bounds()).split, "one step from translation-only to proofreading");
  const y = await top();
  await row.locator(".edit-action").click();
  const draft = await input.inputValue();
  const control = await input.elementHandle();
  await input.evaluate(text => (text as HTMLTextAreaElement).setSelectionRange(2,2));
  await reader.keyboard.insertText("甲");
  const initial = await input.boundingBox();
  for (const layout of ["上下", "左右", "上下", "左右"]) {
    await column.click();
    await top();
    assert.match(await column.getAttribute("title") ?? "", layout === "上下" ? /左右/ : /上下/);
    assert.deepEqual(await control.evaluate(node => {
      const t = node as HTMLTextAreaElement;
      return [t.isConnected, document.activeElement === t, t.selectionStart, t.selectionEnd, t.value];
    }), [true,true,3,3,draft.slice(0,2)+"甲"+draft.slice(2)]);
    assert(Math.abs((await input.boundingBox())!.y - initial!.y) <= 2, "editing position moved");
  }
  for (const width of [920, 390, 320, 1280]) {
    await reader.setViewportSize({ width, height: 800 });
    await top();
    const rect = (await input.boundingBox())!;
    assert(rect.y >= 54 && rect.y + rect.height < 800, `editor left the viewport at ${width}px`);
    assert.equal(await input.evaluate(e => (e as HTMLTextAreaElement).selectionStart), 3);
    assert.equal((await bounds()).split, width > 920);
  }
  await reader.emulateMedia({reducedMotion:"reduce"});
  for (let i = 0; i < 2; i++) {
    await column.click();
    assert.equal(await reader.evaluate(() => document.getAnimations().some(a => a.id === "folio-layout")), false);
  }
  await reader.emulateMedia({reducedMotion:"no-preference"});
  await reader.keyboard.insertText("乙");
  const corrected = draft.slice(0,2) + "甲乙" + draft.slice(2);
  await input.dispatchEvent("keydown", {key:"Enter", ctrlKey:true, isComposing:true});
  assert(await input.isVisible());
  await input.press("Control+Enter");
  await input.waitFor({state:"hidden"});
  assert.equal(await row.locator(".result").textContent(),corrected);
  await row.evaluate((el,y) => window.scrollBy(0, el.getBoundingClientRect().top - y), y);
  await action("bilingual");
  assert((await bounds()).split, "selecting an active tab should be idempotent");
  await reader.keyboard.down("o");
  assert(await row.locator(".result").isHidden());
  await reader.keyboard.up("o");
  assert((await bounds()).split);
  await reader.keyboard.press("Control+f");
  await reader.locator("#find-text").fill("甲乙");
  assert.equal(await reader.locator("#find-count").innerText(),"1 / 1");
  await column.click();
  assert((await bounds()).stack);
  await action("source-only");
  assert.equal(await reader.locator("#find-count").innerText(),"无匹配");
  await action("bilingual");
  assert.equal(await reader.locator("#find-count").innerText(),"1 / 1");
  await reader.locator("#find-text").press("Escape");
  await column.click();
  await reader.setViewportSize({width: 320,height: 720});
  await column.waitFor({state:"hidden"});
  assert((await bounds()).stack);
  await reader.locator("#compact-mode").selectOption("translation-only");
  assert(await row.locator(".source").isHidden());
  await reader.locator("#compact-mode").selectOption("bilingual");
  await reader.locator("#file-menu summary").click();
  await action("menu-types");
  await reader.locator("#type-panel").waitFor();
  await reader.locator("#reader-spacing").selectOption("open");
  await reader.keyboard.press("Escape");
  await reader.locator("#type-panel").waitFor({state:"hidden"});
  await reader.setViewportSize({width:1280,height:900});
  await column.waitFor();
  assert((await bounds()).split);
  assert.equal(await row.locator(".result").innerText(), corrected);
  assert((await download()).includes(corrected));
  assert.deepEqual(await calls(),before);
  await pick("Next.txt", story[1][0]);
  await translate();
  assert.equal(await column.getAttribute("aria-pressed"),"false");
  assert(!await page.evaluate(p=>p.classList.contains("columns")));
  pass("proofreading · 257 rows, same caret and preview through layout changes, local save and export, no repeat requests");
}
