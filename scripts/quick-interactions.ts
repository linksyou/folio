import { checkQuickSentence } from "./check-quick-sentence.js";
import { checkQuickReuse } from "./check-quick-reuse.js";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Page, Worker } from "playwright";

type Scenario = {
  web: Page; popup: Page; worker: Worker;
  open(): Promise<void>; snap(name: string): string;
  eventually(check: () => Promise<boolean>, why: string): Promise<void>;
  pass(title: string): void;
};

/** Closed roots stay closed. Ask the test extension to measure a control, then
 * use real mouse/keyboard events instead of exposing the implementation to web pages. */
export async function measure(worker: Worker, label: string) {
  return worker.evaluate(async label => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    const [{result}] = await chrome.scripting.executeScript({
      target: {tabId:tab.id!}, args:[label], func: [(name:string) => {
        const host = document.querySelector<HTMLElement>("[data-folio-ui=selection]");
        const root = host && chrome.dom.openOrClosedShadowRoot(host);
        if (!root) return;
        const button = Array.from(root.querySelectorAll("button")).find(b=>b.textContent===name || b.getAttribute("aria-label")===name);
        if (!button) return;
        const {x,y,width,height} = button.getBoundingClientRect();
        return {x:x+width/2, y:y+height/2, label:root.querySelector("span")?.textContent, text:root.querySelector("p")?.textContent};
      }][0],
    });
    return result;
  },label);
}

export async function exerciseQuick({web,popup,worker,open,snap,eventually,pass}: Scenario) {
  const read = () => worker.evaluate(() => nativeFixture.calls);
  const click = (selector: string) => popup.locator(selector).evaluate((el:HTMLElement) => el.click());
  const press = async (name: string) => {
    await eventually(async()=>!!await measure(worker,name),"missing control " + name);
    const point = await measure(worker,name);
    assert(point);
    await web.mouse.click(point.x,point.y);
  };
  const ready = (name: string) => eventually(async()=>!!await measure(worker,name),"waiting for " + name);
  await worker.evaluate(() => {
    nativeFixture.mode = "ok";
    nativeFixture.delay = 40;
    nativeFixture.status.capabilities = ["language","model","context"];
    nativeFixture.status.settings.customModel = "local-reader";
    nativeFixture.status.settings.targetLanguage = "zh-CN";
    Object.assign(nativeFixture.dictionary, {
      "Lantern":"灯笼", "the light":"微光", "A book rests on the windowsill.":"窗台上搁着一本书。",
      "The boat is ready to leave.":"船就要开了。",
    });
  });
  await web.goto("https://github.com/folio/quick");
  await web.evaluate(() => {
    document.body.innerHTML = `<article style="width:min(620px,90%);margin:90px auto;font:20px/1.75 Georgia">
      <h1>Lantern</h1>
      <p>A book rests on the windowsill.</p>
      <section id="limited"><p>The boat is ready to leave.</p></section>
      <textarea style="margin:48px 0 16px;width:100%;font:inherit">Chase the light.</textarea>
      <form><input type="password"><input type="text" name="auth"></form>
      <pre>private code</pre>
    </article>`;
  });
  await open();
  const initial = (await read()).length;
  await popup.locator("#site-mode").waitFor();
  await popup.waitForFunction(()=>!document.querySelector<HTMLSelectElement>("#site-mode")?.disabled);
  const stale = await popup.evaluate(() => chrome.runtime.sendMessage({type:"site.update",origin:"https://folio.test", quick:true}));
  assert.equal(stale.error.code,"PAGE_CHANGED");
  const size = popup.viewportSize()!;
  await popup.setViewportSize({width:356,height:338});
  await click("#model-trigger");
  await popup.locator("#model-input").fill("local-proofreader");
  await popup.screenshot({path:snap("popup-model")});
  await click("#model-save");
  await popup.locator("#model-dialog").waitFor({state:"hidden"});
  await popup.setViewportSize(size);
  await eventually(async()=>await worker.evaluate(()=>nativeFixture.status.settings.customModel === "local-proofreader"),"model changed");
  assert.equal((await read()).length,initial);
  pass("popup · model change and inactive-origin guard, no translation");
  await click("#quick");
  await eventually(async()=>await popup.locator("#quick").isChecked() && await popup.locator("#quick").isEnabled(),"enable quick");
  await web.bringToFront();
  const overlay = web.locator("[data-folio-ui=selection]");
  await web.locator("h1").dblclick({position:{x:31,y:22}});
  await overlay.waitFor();
  assert.equal((await read()).length,initial);
  assert(await overlay.evaluate(host=>host.shadowRoot===null));
  await press("译");
  await ready("精译");
  assert.equal((await read()).at(-1),"Lantern");
  assert.equal((await measure(worker,"精译"))?.text,"灯笼");
  await web.screenshot({path:snap("selection")});
  await worker.evaluate(() => nativeFixture.dictionary.Lantern = "提灯");
  await press("精译");
  await ready("初译");
  assert.equal((await measure(worker,"复制"))?.text,"提灯");
  await press("初译");
  assert.equal((await measure(worker,"精译"))?.text,"灯笼");
  await press("精译");
  assert.equal((await measure(worker,"初译"))?.text,"提灯");
  await web.screenshot({path:snap("selection-review")});
  await worker.evaluate(() => nativeFixture.dictionary.Lantern = "灯笼");
  assert.equal((await read()).length,initial+2);
  const glossary = await worker.evaluate(() => {
    const previous = nativeFixture.status.settings.glossary;
    nativeFixture.status.settings.glossary = "Lantern=灯笼";
    return previous;
  });
  await press("修改译文");
  const nextTab = web.context().waitForEvent("page");
  await press("在术语表中打开");
  const editor = await nextTab;
  await editor.locator("#save").waitFor();
  assert.equal(editor.url(),popup.url().split("popup.html")[0]+"options.html#reading-settings");
  assert.equal(await editor.locator(".term-row").count(),1);
  assert.equal(await editor.locator(".term-row input").last().inputValue(),"提灯");
  assert.equal(await worker.evaluate(()=>nativeFixture.status.settings.glossary),"Lantern=灯笼");
  await editor.locator("#discard").click();
  assert.equal(await editor.locator(".term-row input").last().inputValue(),"灯笼");
  await editor.close();
  await worker.evaluate(previous => nativeFixture.status.settings.glossary = previous,glossary);
  await web.bringToFront();
  await web.keyboard.press("Escape");
  assert.equal((await read()).length,initial+2);
  pass("quick · term handoff replaces one draft row, explicit discard leaves saved terms alone");
  await web.keyboard.press("Escape");
  await overlay.waitFor({state:"detached"});
  await checkQuickSentence(web,worker,press,ready,snap);
  await checkQuickReuse(web,popup,worker,press,ready,async () => (await measure(worker,"复制"))?.text);
  await web.locator("p").first().click();
  await web.keyboard.press("Alt+KeyT");
  await ready("复制");
  assert.equal((await read()).at(-1),"A book rests on the windowsill.");
  await web.screenshot({path:snap("quick-paragraph")});
  await worker.evaluate(() => nativeFixture.mode = "all");
  await press("精译");
  await ready("精译");
  assert(!await measure(worker,"重试"));
  assert.equal((await measure(worker,"复制"))?.text, "窗台上搁着一本书。");
  await worker.evaluate(() => nativeFixture.mode = "ok");
  await press("精译");
  await ready("复制");
  assert.equal((await measure(worker,"复制"))?.text, "窗台上搁着一本书。");
  pass("quick · compare previous and new wording locally, keep first translation on error");
  await web.keyboard.press("Escape");
  pass("quick · explicit selection, closed panel, polish, hover hotkey and escape");
  await worker.evaluate(() => nativeFixture.mode = "error:AUTH_REQUIRED");
  await web.locator("p").first().hover();
  await web.keyboard.press("Alt+KeyT");
  await ready("检查连接");
  assert.equal((await measure(worker,"检查连接"))?.text,"认证未通过");
  assert(!await measure(worker,"重试"));
  await web.keyboard.press("Escape");
  await worker.evaluate(() => nativeFixture.mode = "ok");
  await worker.evaluate(() => { nativeFixture.failuresLeft=1; });
  const transient = (await read()).length;
  await web.locator("p").first().hover();
  await web.keyboard.press("Alt+KeyT");
  await ready("精译");
  assert.equal((await read()).length, transient+2);
  assert.equal((await measure(worker,"复制"))?.text,"窗台上搁着一本书。");
  await web.keyboard.press("Escape");
  pass("quick · only setup blockers need an action, a transient request recovers automatically");
  const field = web.locator("textarea");
  await field.focus();
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,15));
  await web.keyboard.press("Alt+KeyT");
  await ready("替换");
  assert.equal((await read()).at(-1),"the light");
  assert.equal(await field.inputValue(),"Chase the light.");
  await web.screenshot({path:snap("quick-field")});
  await press("替换");
  assert.equal(await field.inputValue(),"Chase 微光.");
  assert.equal(await field.evaluate((el:HTMLTextAreaElement) => el.selectionStart), 8);
  await web.keyboard.press("ControlOrMeta+z");
  assert.equal(await field.inputValue(),"Chase the light.", "one undo restores just the replaced selection");
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,15));
  await web.keyboard.press("Alt+KeyT");
  await ready("替换");
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(0,5));
  await press("替换");
  assert.equal(await field.inputValue(),"Chase the light.");
  assert.equal((await measure(worker,"替换"))?.label,"选区已变化");
  assert.deepEqual(await field.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd]),[0,5]);
  await web.keyboard.press("Escape");
  pass("quick · native undo and moved-caret guard");
  const callsBeforeEdit = (await read()).length;
  await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,15));
  await web.keyboard.press("Alt+KeyT");
  await press("修改译文");
  await web.keyboard.press("ControlOrMeta+a");
  await web.keyboard.insertText("不采用");
  await web.keyboard.press("Escape");
  assert.equal((await measure(worker,"替换"))?.text,"微光");
  await press("修改译文");
  await web.keyboard.press("ControlOrMeta+a");
  await web.keyboard.insertText("那一缕光");
  await web.keyboard.press("ControlOrMeta+Enter");
  assert.equal((await measure(worker,"替换"))?.text,"那一缕光");
  assert.equal(await field.inputValue(),"Chase the light.");
  await press("精译");
  await ready("初译");
  assert.equal((await measure(worker,"复制"))?.text,"微光");
  await press("初译");
  assert.equal((await measure(worker,"替换"))?.text,"那一缕光");
  await press("修改译文");
  await press("还原");
  await press("取消");
  assert.equal((await measure(worker,"替换"))?.text,"那一缕光");
  await press("替换");
  assert.equal(await field.inputValue(),"Chase 那一缕光.");
  await web.keyboard.press("ControlOrMeta+z");
  assert.equal(await field.inputValue(),"Chase the light.");
  assert.deepEqual((await read()).slice(callsBeforeEdit), ["the light","the light"]);
  pass("quick · local correction, cancel, compare drafts, replace, native undo and draft privacy");
  await field.fill("the light");
  await field.evaluate(el => el.addEventListener("beforeinput", e => e.preventDefault(), {once:true}));
  await web.keyboard.press("Alt+KeyT");
  await ready("替换");
  await press("替换");
  assert.equal((await measure(worker,"替换"))?.label,"未替换");
  assert.equal(await field.inputValue(),"the light");
  await web.keyboard.press("Escape");
  await field.evaluate((el:HTMLTextAreaElement) => el.maxLength = 9);
  await worker.evaluate(() => nativeFixture.dictionary["the light"] = "这一束从窗帘的缝隙里透进来的光");
  await web.keyboard.press("Alt+KeyT");
  await ready("替换");
  await press("替换");
  assert.equal((await measure(worker,"替换"))?.label,"超出字数");
  assert.equal(await field.inputValue(),"the light");
  await web.keyboard.press("Escape");
  await field.evaluate(el => el.removeAttribute("maxlength"));
  await worker.evaluate(() => nativeFixture.dictionary["the light"] = "微光");
  pass("quick · respect edit cancellation and field length without partial writes");
  await field.fill("the light");
  await web.keyboard.press("Alt+KeyT");
  await ready("替换");
  await field.press("End");
  await field.press("!");
  await press("替换");
  assert.equal(await field.inputValue(),"the light!");
  assert.equal((await measure(worker,"替换"))?.label,"原文已变化");
  await web.keyboard.press("Escape");
  const normal = web.viewportSize()!;
  await web.emulateMedia({colorScheme:"dark"});
  await web.evaluate(() => {
    document.body.style.cssText = "background:#152220;color:#e6eeea";
    const field = document.querySelector("textarea")!;
    field.style.cssText = "position:fixed;left:14px;top:252px;width:284px;height:66px;font-size:17px;color-scheme:dark";
  });
  await field.fill("The room was quiet.");
  await worker.evaluate(() => {
    nativeFixture.holdPage = true;
    nativeFixture.dictionary["The room was quiet."] = "房间里静悄悄的。".repeat(20);
  });
  await web.keyboard.press("Alt+KeyT");
  await eventually(() => worker.evaluate(() => nativeFixture.pendingPage.length === 1), "panel received held request");
  await web.setViewportSize({width:320,height:464});
  await web.waitForFunction(() => {
    const host = document.querySelector("[data-folio-ui=selection]");
    const rect = host?.getBoundingClientRect();
    const field = document.querySelector("textarea")!.getBoundingClientRect();
    return rect && rect.right <= 312 && rect.width <= 300 && Math.abs(rect.bottom - field.top + 8) < 1;
  });
  const pending = await overlay.boundingBox();
  assert(pending && pending.x >= 8 && pending.x+pending.width <= 312);
  await worker.evaluate(() => {
    nativeFixture.holdPage = false;
    nativeFixture.pendingPage.shift()!();
  });
  await ready("复制");
  const full = await overlay.boundingBox();
  assert(!await web.locator("[data-folio-ui=floating]").isVisible());
  await web.screenshot({path:snap("quick-narrow")});
  assert(full && full.height > pending.height && full.y >= 8);
  assert(Math.abs(pending.y+pending.height-full.y-full.height) < 1, "growing translation moved past its anchor");
  await web.keyboard.press("Escape");
  await web.locator("[data-folio-ui=floating]").waitFor();
  await web.setViewportSize(normal);
  await web.emulateMedia({colorScheme:"light"});
  await web.evaluate(() => {
    document.body.removeAttribute("style");
    document.querySelector("textarea")!.style.cssText = "margin:48px 0 16px;width:100%;font:inherit";
  });
  pass("quick · a growing dark card stays within a narrow viewport on the same side of the field");
  const previous = (await read()).length;
  for (const input of await web.locator("input").all()) {
    await input.fill("unshared-canary");
    await web.keyboard.press("Alt+KeyT");
  }
  await web.locator("pre").dblclick();
  await web.keyboard.press("Alt+KeyT");
  await delay(100);
  assert.equal(await overlay.count(),0);
  assert.equal((await read()).length,previous);
  pass("quick · edit snapshot, selection-only replacement and protected fields");
  await click("#more summary");
  const scope = popup.locator("#scope");
  await scope.fill(":has(input)");
  await click("#scope-form button");
  assert(await scope.evaluate((el:HTMLInputElement)=>!el.checkValidity()));
  assert(await popup.locator("#scope-error").isVisible());
  assert.equal(await scope.getAttribute("aria-invalid"), "true");
  await scope.fill("#limited");
  assert(await popup.locator("#scope-error").isHidden());
  assert(await scope.evaluate((el:HTMLInputElement)=>el.checkValidity()));
  await click("#scope-form button");
  await eventually(async()=>await scope.isEnabled() && await worker.evaluate(async()=> ((await chrome.storage.local.get("folio.sitePreferences"))["folio.sitePreferences"] as Record<string,{selector?:string}>)?.["https://github.com"]?.selector === "#limited"),"scope persisted");
  await click("#more summary");
  await click("#start");
  await web.locator("#limited .folio-translation").first().waitFor();
  await popup.waitForFunction(()=>document.querySelector("#start")?.textContent==="恢复原文");
  assert.deepEqual((await read()).slice(previous),["The boat is ready to leave."]);
  await popup.locator("#style-choice").selectOption("background");
  await eventually(async()=>await worker.evaluate(async()=>((await chrome.storage.local.get("translationAppearance")).translationAppearance as {preset:string})?.preset === "background"),"style persisted");
  assert.equal((await read()).length, previous+1);
  await click("#more summary");
  await click("#polish");
  await eventually(async()=>await worker.evaluate(()=>nativeFixture.requests.at(-1)?.polish === true),"polish requests a fresh review");
  await popup.waitForFunction(()=>document.querySelector("#start")?.textContent==="恢复原文");
  assert.deepEqual((await read()).slice(previous+1), ["The boat is ready to leave."]);
  pass("polish · user initiated, fresh request, same page scope");
  await click("#start");
  await web.locator(".folio-translation").waitFor({state:"detached"});
  pass("rules · narrow page scope, reject unsafe selectors, instant style without inference");
  // This fixture grants host_permissions for synthetic pages. They cannot be
  // removed at runtime. Expect a visible cleanup warning but a durable block.
  await popup.locator("#site-mode").selectOption("never");
  await eventually(async()=>await popup.locator("#site-mode").isEnabled() && await popup.locator("#start").isDisabled(),"block overrides shortcut");
  assert.equal(await popup.locator("#quick").isChecked(),false);
  for (const type of ["page.action","video.action"]) {
    const response = await popup.evaluate(type=>chrome.runtime.sendMessage({type,action:"start"}),type);
    assert.equal(response.error?.code,"PERMISSION_REQUIRED",type);
  }
  await field.focus();
  await web.keyboard.press("Alt+KeyT");
  await delay(100);
  assert.equal(await overlay.count(),0);
  assert.equal((await read()).length,previous+2);
  await popup.locator("#site-mode").selectOption("manual");
  await eventually(async()=>await popup.locator("#start").isEnabled(),"enable after unblock");
  pass("rules · site block stops all entry points, manual re-enable");
}
