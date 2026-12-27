import assert from "node:assert/strict";
import type { Page, Worker } from "playwright";
import { readFile } from "node:fs/promises";
import { eventually, fits, pass, snap } from "./reading-checks.js";
import { PROTOCOL_VERSION } from "../src/shared/protocol.js";
import type { TranslationStyle } from "../src/extension/translation-style.js";

async function checkReadingLayout(settings: Page) {
  await settings.setViewportSize({ width: 1652, height: 651 });
  await settings.locator("[data-preset=plain]").click();
  const current = settings.locator(".settings-nav [aria-current]");
  const appearance = () => current.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.color, getComputedStyle(el.querySelector("svg")!).color];
  });
  const selected = await appearance();
  await current.hover();
  assert.deepEqual(await appearance(), selected, "hover must preserve the selected section");
  const sample = settings.locator(".translation-preview-card");
  const rail = (await settings.locator(".settings-top").boundingBox())!;
  const form = (await settings.locator(".style-sheet").boundingBox())!;
  assert(form.x - rail.width < rail.width, "keep the form near the navigation");
  assert((await sample.boundingBox())!.width >= 400);
  assert(await settings.evaluate(() => document.documentElement.scrollHeight <= innerHeight));

  await settings.setViewportSize({ width: 1280, height: 515 });
  await settings.locator(".custom-colors summary").click();
  await settings.mouse.move(1040, 250);
  await settings.mouse.wheel(0, 640);
  await settings.waitForFunction(() => scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 1);
  const top = (await sample.boundingBox())!.y;
  assert(top >= 0);
  for (const [slider, key] of [["size", "End"], ["leading", "End"], ["size", "Home"]]) {
    await settings.locator("#translation-" + slider).press(key);
    assert.equal((await sample.boundingBox())!.y, top, "resizing the sample must not move it under the pointer");
  }
  await settings.setViewportSize({ width: 390, height: 844 });
  const address = settings.url();
  await settings.goto("about:blank");
  await settings.goto(address);
  await settings.locator("[data-preset=plain][aria-pressed=true]").waitFor();
  assert((await settings.locator(".settings-nav").boundingBox())!.y >= 0, "a direct link should retain the navigation");
  const size = settings.locator("#translation-size");
  const start = await size.boundingBox();
  await size.press("End");
  assert.deepEqual(await size.boundingBox(), start, "a wrapping sample must not push the slider down");
  await settings.setViewportSize({ width: 1280, height: 900 });
  await settings.locator("#translation-style-reset").click();
  pass("settings · selected navigation survives hover and a resized preview keeps controls steady");
}

async function checkModelLayout(settings: Page) {
  const model = settings.locator("#custom-model");
  const before = await model.inputValue();
  await model.focus();
  await model.evaluate((input: HTMLInputElement) => input.setSelectionRange(2, 2));
  await settings.keyboard.insertText("v");
  for (const width of [1440, 861, 390, 320]) {
    await settings.setViewportSize({ width, height: 651 });
    const { fields, actions, overflow } = await settings.evaluate(() => {
      const rows = ["custom-base-url", "api-key", "custom-model", "custom-reasoning", "target-language", "parallelism"];
      const bounds = [...rows, "test", "discard", "save"].map(id => {
        const { top, bottom, left, right, width } = document.getElementById(id)!.getBoundingClientRect();
        return { top, bottom, left, right, width };
      });
      return {
        fields: bounds.slice(0, rows.length), actions: bounds.slice(rows.length),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert(!overflow);
    for (const [i, field] of fields.entries()) {
      assert(field.width > 0);
      if (i > 0) assert(field.top >= fields[i-1].bottom, "follow the model fields top to bottom");
      if (width > 620 || i >= 2) assert(Math.abs(field.left - fields[2].left) <= 1);
    }
    for (const [i, action] of actions.entries()) {
      assert(action.top >= fields.at(-1)!.bottom, "actions never obscure the last field");
      assert(Math.abs(action.top - actions[0].top) <= 1);
      if (i > 0) assert(action.left >= actions[i-1].right);
    }
  }
  assert.equal(await model.inputValue(), before.slice(0, 2) + "v" + before.slice(2));
  assert(await model.evaluate((input: HTMLInputElement) => input === document.activeElement && input.selectionStart === 3));
  await settings.locator("#discard").click();
  assert.equal(await model.inputValue(), before);
  pass("model · aligned fields and actions, mid-word caret across resizing, undo without testing");
}

export async function checkSettings(settings: Page, worker: Worker, calls: () => Promise<string[]>) {
  assert(await settings.locator("#save").isHidden());
  assert.equal(await settings.locator("#test").textContent(), "测试连接");
  const modelInput = settings.locator("#custom-model");
  const originalModel = await modelInput.inputValue();
  await modelInput.fill(originalModel + "-trial");
  assert(await settings.locator("#save").isVisible());
  assert.equal(await settings.locator("#test").textContent(), "保存并测试");
  await modelInput.fill(originalModel);
  assert(await settings.locator("#save").isHidden());
  assert.equal(await settings.locator("#test").textContent(), "测试连接");
  await checkModelLayout(settings);
  await modelInput.blur();
  await settings.setViewportSize({ width: 320, height: 640 });
  await worker.evaluate(() => { nativeFixture.holdTest = true; });
  const check = settings.locator("#test");
  await check.scrollIntoViewIfNeeded();
  await settings.mouse.move(4, 4);
  const resting = (await check.boundingBox())!;
  await check.hover();
  assert.deepEqual(await check.boundingBox(), resting, "the cost hint should not move the button under the pointer");
  const checkWidth = resting.width;
  await check.click();
  await check.filter({ hasText: "测试中" }).waitFor();
  assert(await check.isDisabled());
  assert.equal((await check.boundingBox())!.width, checkWidth);
  await check.evaluate(button => (button as HTMLButtonElement).click());
  await settings.screenshot({ path: snap("connection-testing") });
  await worker.evaluate(() => {
    nativeFixture.holdTest = false;
    nativeFixture.resolveTest();
  });
  const sample = settings.locator("#test-result").filter({ hasText: "连接正常 · 测试译文" });
  await sample.waitFor();
  assert(await sample.evaluate(el => {
    const box = el.getBoundingClientRect();
    const button = document.getElementById("test")!.getBoundingClientRect();
    const hint = document.getElementById("test-hint")!.getBoundingClientRect();
    return box.left >= button.right && box.bottom <= hint.top + 3
      && box.top >= 0 && hint.bottom <= innerHeight && box.right <= innerWidth;
  }), "the test result should stay visible on a small scrolled screen");
  assert.equal(await check.textContent(), "测试连接");
  assert.equal(await worker.evaluate(() => nativeFixture.testCount), 1);
  await settings.screenshot({ path: snap("connection-sample") });
  await sample.waitFor({ state: "hidden", timeout: 7000 });
  assert.equal(await worker.evaluate(() => nativeFixture.status.settingsRevision), "fixture");
  await settings.setViewportSize({ width: 1280, height: 900 });
  await settings.reload();
  await settings.locator("#custom-section").waitFor();
  pass("settings · only show Save for changes, checking an unchanged fixture does not rewrite settings");
  await fits(settings, 390, 844, "dark", "settings-mobile");
  await fits(settings, 320, 640, "light", "settings-320");
  await fits(settings, 1440, 900, "dark", "settings-dark");
  await fits(settings, 1280, 900, "light", "settings-desktop");
  await settings.locator("a[href='#reading-settings']").click();
  await settings.locator("#term-raw-toggle").click();
  await settings.locator("#glossary").fill("water=水\nwater=海水");
  await settings.locator("#save").click();
  await settings.locator("#glossary-error").waitFor();
  assert.match(await settings.locator("#glossary-error").innerText(), /第 2 行.*第 1 行/);
  await settings.screenshot({ path: snap("glossary-error") });
  assert.equal(await worker.evaluate(() => nativeFixture.status.settingsRevision), "fixture");
  const terms = settings.locator("#glossary");
  await terms.fill("ferry = 船\npier = 栈桥");
  await settings.locator(".settings-nav a[href='#connection-settings']").click();
  assert(await settings.locator("#discard").isVisible());
  await settings.locator("a[href='#reading-settings']").click();
  await terms.focus();
  await terms.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 8));
  assert.deepEqual(await terms.evaluate((el: HTMLTextAreaElement) => [document.activeElement === el, el.selectionStart, el.selectionEnd]), [true, 8, 8]);
  await settings.keyboard.insertText("渡");
  assert.equal(await terms.inputValue(), "ferry = 渡船\npier = 栈桥");
  await settings.locator("#save").click();
  await settings.locator("#notice").waitFor();
  await settings.reload();
  await settings.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("#glossary")?.value.includes("渡船"));
  assert.equal(await terms.inputValue(), "ferry=渡船\npier=栈桥");
  assert.equal((await calls()).length, 0);
  await settings.locator("a[href='#reading-settings']").click();
  await settings.locator(".term-sample summary").click();
  await settings.locator("#term-sample").fill("The ferry leaves the pier before sunrise.");
  assert.equal(await settings.locator("#term-matches").innerText(), "ferry → 渡船\npier → 栈桥");
  assert(await settings.locator("#discard").isHidden());
  await settings.screenshot({ path: snap("terms") });
  await settings.locator("#term-sample").fill("Ferry or ferryman?");
  assert.match(await settings.locator("#term-matches").innerText(), /没有匹配/);
  await settings.locator("#term-sample").fill("The ferry leaves the pier before sunrise.");
  await fits(settings, 320, 640, "light", "terms-320");
  await fits(settings, 390, 844, "dark", "terms-dark");
  await settings.setViewportSize({ width: 1280, height: 900 });
  await settings.emulateMedia({ colorScheme: "light" });
  await settings.locator(".term-sample summary").click();
  const targets = settings.locator("#term-rows input[aria-label=译法]");
  assert.deepEqual(await targets.evaluateAll((els:HTMLInputElement[])=>els.map(el=>el.value)),["渡船","栈桥"]);
  await targets.first().focus();
  await targets.first().evaluate((el:HTMLInputElement) => el.setSelectionRange(1,1));
  await settings.keyboard.insertText("轮");
  assert.equal(await terms.inputValue(),"ferry=渡轮船\npier=栈桥");
  await settings.locator("#term-add").click();
  await settings.locator("#term-rows input[aria-label=原词]").last().fill("harbor");
  await targets.last().fill("港口");
  await settings.locator("#term-file").setInputFiles({name:"terms.tsv",mimeType:"text/tab-separated-values",
    buffer:Buffer.from("lake\t湖\nstation\t车站\nlanding\t码头")});
  await settings.locator("#term-find").waitFor();
  await settings.locator("#term-find").fill("码头");
  assert.equal(await settings.locator(".term-row:visible").count(),1);
  await settings.locator("#term-find").clear();
  await settings.screenshot({path:snap("terms-list")});
  const pending = await terms.inputValue();
  const file = settings.waitForEvent("download");
  await settings.locator("#term-export").click();
  const downloaded = await file;
  assert.equal((await readFile(await downloaded.path(),"utf8")).trim(),pending);
  await settings.locator("#term-file").setInputFiles({name:"duplicate.txt",mimeType:"text/plain",buffer:Buffer.from("pier=码头")});
  await settings.locator("#glossary-error").filter({hasText:"重复"}).waitFor();
  assert.equal(await terms.inputValue(),pending);
  await settings.locator(".term-row button").first().click();
  assert(!(await terms.inputValue()).includes("ferry"));
  await settings.locator("#discard").click();
  assert.equal(await terms.inputValue(),"ferry=渡船\npier=栈桥");
  pass("terms · edit inside a word, add, filter, import, export, reject collision, remove and discard");
  await settings.locator("#term-raw-toggle").click();
  await terms.fill("ferry=轮船");
  await settings.locator("#discard").click();
  assert.equal(await terms.inputValue(), "ferry=渡船\npier=栈桥");
  await terms.fill("ferry = 渡船\npier = 栈桥");
  await settings.keyboard.press("Control+s");
  await settings.locator("#notice").filter({ hasText: "设置已保存" }).waitFor();
  assert(await settings.locator("#discard").isHidden());
  assert.equal((await calls()).length, 0);
  await settings.reload();
  await settings.locator("a[href='#appearance-settings']").click();
  await checkReadingLayout(settings);
  await settings.locator("[data-preset=border]").click();
  await settings.screenshot({ path: snap("appearance") });
  await settings.locator("[data-mode=translation-only]").click();
  assert(await settings.locator(".translation-preview-original").isHidden());
  await settings.locator("[data-mode=bilingual]").click();
  assert(await settings.locator(".translation-preview-original").isVisible());
  await settings.locator("#translation-size").press("ArrowRight");
  await settings.locator("#font-options [data-family=song]").click();
  await settings.locator("#translation-leading").press("ArrowRight");
  await eventually(async () => worker.evaluate(async () => {
    const data = (await chrome.storage.local.get("translationAppearance")).translationAppearance as Record<string, unknown>;
    return data.family === "song" && data.leading === 1.8 && data.fontScale === 1.1;
  }), "font, leading and scale should persist together");
  assert(await settings.locator("#translation-style-preview").evaluate(el => getComputedStyle(el).fontFamily.includes("Songti")));
  assert.equal(await settings.locator("#size-current").innerText(),"110%");
  await settings.locator("#swatches button").nth(1).click();
  await settings.locator("[data-preset=background]").click();
  await fits(settings, 320, 700, "light", "style-narrow");
  await fits(settings, 390, 844, "dark", "style-mobile");
  await fits(settings, 1440, 900, "light", "style-wide");
  const blue = settings.locator('#swatches [data-color="blue"]');
  await blue.click();
  await eventually(async () => worker.evaluate(async () => {
    const style = (await chrome.storage.local.get("translationAppearance")).translationAppearance as TranslationStyle;
    return style?.ink === "blue";
  }), "selected ink persists");
  await settings.reload();
  await settings.locator("a[href='#appearance-settings']").click();
  await settings.locator('#swatches [data-color="blue"][aria-pressed=true]').waitFor();
  await settings.getByRole("button", {name:"靛（默认）"}).click();
  await eventually(async () => worker.evaluate(async () => {
    const style = (await chrome.storage.local.get("translationAppearance")).translationAppearance as TranslationStyle;
    return !style.ink && !style.textColor && style.family === "song" && style.leading === 1.8
      && style.fontScale === 1.1 && style.preset === "background";
  }), "returning to the default ink preserves all other reading choices");
  await settings.locator("#translation-style-reset").click();
  await settings.locator("[data-preset=border]").click();
  await settings.locator(".keyboard-shortcuts summary").click();
  await settings.screenshot({ path: snap("floating-settings") });
  await settings.locator("a[href='#caption-settings']").click();
  const sizeControl = settings.locator("#caption-size");
  await sizeControl.focus();
  await settings.keyboard.press("ArrowRight");
  await settings.locator("#caption-offset").focus();
  await settings.keyboard.press("ArrowRight");
  await settings.locator("#caption-opacity").focus();
  await settings.keyboard.press("ArrowLeft");
  await settings.locator("#caption-first").check();
  await eventually(async()=>await worker.evaluate(async()=>{
    const saved = (await chrome.storage.local.get("folio.captionStyle"))["folio.captionStyle"] as Record<string,unknown>;
    return saved?.size===105 && saved.offset===1 && saved.opacity===75 && saved.translationFirst===true;
  }),"all three caption controls persisted");
  const captionBackground = () => settings.locator(".preview-cues span").last().evaluate(e => getComputedStyle(e).backgroundColor);
  assert.equal(await captionBackground(), "rgba(17, 15, 13, 0.75)");
  await fits(settings, 1280, 900, "light", "subtitle-settings");
  await fits(settings, 390, 844, "dark", "subtitle-mobile");
  await settings.locator("#caption-reset").click();
  assert(!await settings.locator("#caption-first").isChecked());
  assert.equal(await captionBackground(), "rgba(17, 15, 13, 0.8)");
  await settings.setViewportSize({width:1280,height:900});
  await settings.emulateMedia({colorScheme:"light"});
  assert.equal((await calls()).length,0);
  pass("appearance · readable presets, palette, size, caption sliders and reset without translation");
  await settings.locator("a[href='#cache-settings']").click();
  await settings.locator("#cache-enabled:enabled").waitFor();
  assert.equal(await settings.locator("#cache-summary").textContent(), "");
  assert(await settings.locator("#cache-origin").isHidden());
  assert(await settings.locator("#cache-clear-site").isHidden());
  assert(await settings.locator("#cache-clear-all").isHidden());
  assert.equal(await settings.locator("#cache-settings details").count(), 0);
  assert(await settings.locator(".sites-sheet").isHidden());
  const enabled = settings.locator("#cache-enabled");
  await enabled.uncheck();
  await settings.locator("#cache-enabled:enabled:not(:checked)").waitFor();
  await settings.reload();
  await settings.locator("a[href='#cache-settings']").click();
  await settings.locator("#cache-enabled:enabled:not(:checked)").waitFor();
  await enabled.check();
  await settings.locator("#cache-enabled:enabled:checked").waitFor();
  await settings.screenshot({ path: snap("cache") });
  pass("settings · retained focus, local term check, discard, keyboard save and preview");
  await settings.locator(".settings-nav a[href='#connection-settings']").click();
  pass("settings · 320–1440, dark, validation, mid-string edit and saved glossary");
  await modelInput.fill(originalModel + "-second");
  await check.filter({ hasText: "保存并测试" }).click();
  await sample.waitFor();
  assert.equal(await worker.evaluate(() => nativeFixture.status.settings.customModel), originalModel + "-second");
  assert.equal(await worker.evaluate(() => nativeFixture.testCount), 2);
  assert(await settings.locator("#save").isHidden());
  await modelInput.fill(originalModel);
  await settings.locator("#save").click();
  await settings.locator("#notice").filter({ hasText: "设置已保存" }).waitFor();
  assert.equal(await worker.evaluate(() => nativeFixture.status.settings.customModel), originalModel);
  assert.equal(await worker.evaluate(() => nativeFixture.testCount), 2);
  pass("connection · changed model is saved before a single check, saving alone sends no sample");
  const revision = await worker.evaluate(() => nativeFixture.status.settingsRevision);
  await modelInput.fill(originalModel + "-unsaved");
  await worker.evaluate(() => nativeFixture.status.protocolVersion = 1);
  await settings.locator("#save").click();
  await settings.locator("#host-error").filter({ hasText: "请更新" }).waitFor();
  assert.equal(await worker.evaluate(() => nativeFixture.status.settingsRevision), revision);
  await settings.reload();
  await settings.locator("#host-help").waitFor();
  assert(await settings.locator("#glossary").isDisabled());
  await worker.evaluate(v => nativeFixture.status.protocolVersion = v, PROTOCOL_VERSION);
  await settings.locator("#retry-host").click();
  await settings.locator("#custom-section").waitFor();
  assert((await terms.inputValue()).includes("渡船"));
  await settings.close();
  pass("upgrade · prevent an old host from silently dropping the glossary");
}
