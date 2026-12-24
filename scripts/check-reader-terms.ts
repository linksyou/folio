import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { FileActions } from "./check-files.js";
import { pass, snap } from "./reading-checks.js";

async function openPanel(page: Page) {
  await page.locator("#file-menu summary").click();
  await page.locator("#term-open").click();
  await page.locator("#terms").waitFor();
}

export async function checkReaderTerms({reader, calls, download}: FileActions) {
  const before = (await calls()).length;
  const body = reader.locator(".result");
  const initial = await body.allTextContents();
  const sources = await reader.locator(".source").allTextContents();
  const edit = reader.locator(".edit-action").first();
  await edit.click();
  await reader.locator("#edit-text").fill("湖上的早晨");
  await reader.locator("#save-edit").click();
  const edited = await body.allTextContents();
  const from = reader.locator("#term-from");
  const to = reader.locator("#term-to");
  const one = reader.locator("#term-one");
  const undo = reader.locator("#term-undo");
  const exit = () => reader.locator("#term-close").click();
  await openPanel(reader);
  await from.fill("keep-local");
  await reader.getByText("未找到",{exact:true}).waitFor();
  assert(await one.isDisabled());
  await from.fill("湖");
  assert.equal(await reader.locator("#term-count").textContent(),"1 / 4");
  await from.press("Enter");
  assert(await to.evaluate(el => document.activeElement === el));
  await to.fill("镜湖");
  await to.dispatchEvent("keydown",{key:"Enter",isComposing:true});
  assert.equal(await reader.locator("#term-count").textContent(),"1 / 4");
  await to.press("Enter");
  await reader.locator("#term-next").click();
  assert.equal(await reader.locator("#term-count").textContent(),"3 / 4");
  assert((await reader.locator("#term-sample").textContent())!.includes("镜湖水"));
  await reader.screenshot({path:snap("term-sample")});
  await one.click();
  await undo.waitFor();
  assert.equal((await body.allTextContents()).join("").match(/镜湖/g)?.length,1);
  assert.equal(await reader.locator("#term-count").textContent(), "3 / 3");
  await undo.click();
  assert.deepEqual(await body.allTextContents(),edited);
  await to.fill("青海");
  await reader.locator("#term-all").click();
  await reader.getByText("已替换 4 处",{exact:true}).waitFor();
  await reader.screenshot({path:snap("term-done")});
  await one.click();
  assert(!await reader.locator("#terms").isVisible());
  assert.deepEqual(await reader.locator(".source").allTextContents(),sources);
  assert.deepEqual(await body.allTextContents(),edited.map(text=>text.replaceAll("湖","青海")));
  assert.equal(await reader.locator("[data-edited]").count(),3);
  const result = await download();
  assert(result.includes("青海上的早晨") && result.includes("青海水") && result.includes("https://example.org/keep-local"));
  await reader.keyboard.press("Control+Alt+f");
  await undo.click();
  await from.press("Escape");
  assert.deepEqual(await body.allTextContents(),edited);
  assert.equal(await reader.locator("[data-edited]").count(),1);
  await openPanel(reader);
  assert(await undo.isHidden());
  await exit();
  await edit.click();
  await reader.locator("#undo-edit").click();
  await reader.locator("#save-edit").click();
  assert.deepEqual(await body.allTextContents(),initial);
  assert.equal(await reader.locator("[data-edited]").count(),0);
  assert.equal((await calls()).length,before);
  pass("reader · correct one or all, preserve previous edits, download, reopen undo, IME and protected spans with no requests");

  // Deliver the shortcut before the queued close event, independent of machine speed.
  for (const button of ["save-edit", "cancel-edit", "term-close"]) {
    if (button === "term-close") await openPanel(reader);
    else await edit.click();
    const focus = await reader.locator("#" + button).evaluate(async action => {
      const dialog = action.closest("dialog")!;
      const settled = new Promise<void>(resolve => dialog.addEventListener("close", () => resolve(), {once: true}));
      (action as HTMLButtonElement).click();
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key:"/", bubbles:true, cancelable:true}));
      const first = document.activeElement?.id;
      await settled;
      return [first, document.activeElement?.id];
    });
    assert.deepEqual(focus, ["find-text", "find-text"], "find should keep focus after " + button);
    await reader.locator("#find-text").press("Escape");
  }
  assert.equal((await calls()).length,before);
  pass("reader · find immediately after saving, cancelling or closing term replacement keeps focus");
}

export async function checkLargeCorrection(page: Page, total: number) {
  await openPanel(page);
  await page.locator("#term-from").fill("模拟译文");
  await page.locator("#term-to").fill("沿途记录");
  const count = page.locator("#term-count");
  await count.filter({hasText: "1 / " + total}).waitFor();
  await page.evaluate(() => performance.mark("correction.begin"));
  await page.locator("#term-all").click();
  await page.getByText("已替换 " + total + " 处",{exact:true}).waitFor();
  await page.locator("#term-one").click();
  await page.waitForFunction(() => !document.querySelector("[data-saving]"));
  console.log("batch edit through save", await page.evaluate(() =>
    Math.round(performance.measure("corrected","correction.begin").duration)));
  await page.reload();
  await page.locator("#download").waitFor();
  assert.equal(await page.locator("[data-edited] .result").filter({hasText:"沿途记录"}).count(),total);
  await page.locator(".edit-action").first().click();
  const target = await page.locator("#editor").evaluate(dialog=>dialog.parentElement!.dataset.index);
  assert(target);
  await page.locator("#undo-edit").click();
  await page.locator("#save-edit").click();
  await page.waitForFunction(() => !document.querySelector("[data-saving]"));
  assert.equal(await page.locator("[data-edited]").count(),total-1);
  const reverted = page.locator(`[data-index="${target}"] .result`);
  await reverted.scrollIntoViewIfNeeded();
  assert.match(await reverted.innerText(),/模拟译文/);
  assert.equal(await page.locator(".result").filter({hasText:"沿途记录"}).count(),total-1);
  pass("shelf · 3000 corrections survive reload with per-paragraph undo");
}
