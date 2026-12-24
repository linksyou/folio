/** Two real settings tabs sharing one temporary Native Messaging registration. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";

const root = await mkdtemp(resolve(tmpdir(),"folio-term-tabs-"));
const output = resolve("test-results/terms");
const seed = "harbor=港口\npier=码头";
const url = `chrome-extension://${EXTENSION_ID}/options.html#reading-settings`;
const saved = (page: Page) => page.locator("#draft-actions").waitFor({ state:"hidden" });
const save = async (page: Page) => { await page.locator("#save").click(); await saved(page); };
const terms = async (page: Page) => {
  const status = await page.evaluate(() => chrome.runtime.sendMessage({ type:"host.request",command:{type:"status"} }));
  assert(status.ok);
  return status.result.settings.glossary;
};
const row = (page: Page, index: number) => page.locator(".term-row").nth(index).locator("input").nth(1);
async function compare(a: Page, b: Page) {
  await row(a,0).fill("港湾");
  await row(b,1).fill("栈桥");
  await save(a);
  await save(b);
  assert.equal(await terms(b),"harbor=港湾\npier=栈桥");
  assert.equal(await row(b,0).inputValue(),"港湾");
  console.log("PASS unrelated edits from two tabs survive both saves");

  await a.reload();
  await a.locator("#host-state.connected").waitFor();
  await row(a,0).fill("避风港");
  await row(b,0).fill("海港");
  await a.getByRole("button",{name:"移除术语"}).nth(1).click();
  await row(b,1).fill("桥墩");
  await save(a);
  await b.bringToFront();
  const dialog = b.locator("#term-conflicts");
  const confirm = dialog.locator("#term-resolve");
  const review = async () => {
    await b.locator("#save").click();
    await dialog.waitFor();
    assert.equal(await dialog.locator("#term-choices > div").count(),2);
    assert(await confirm.isDisabled());
  };
  await review();
  await b.screenshot({path:resolve(output,"choose.png")});
  await b.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await terms(b),"harbor=避风港");
  assert.equal(await row(b,1).inputValue(),"桥墩");
  await review();
  await b.emulateMedia({colorScheme:"dark"});
  await b.setViewportSize({width:320,height:603});
  await dialog.getByRole("button",{name:"harbor · 已存 · 避风港"}).click();
  assert(await confirm.isDisabled());
  await dialog.getByRole("button",{name:"pier · 已存 · 删除此词"}).click();
  await dialog.getByRole("button",{name:"pier · 本页 · 桥墩"}).click();
  assert(await confirm.isEnabled());
  assert(await dialog.evaluate(d=>d.scrollWidth===d.clientWidth && d.getBoundingClientRect().right <= innerWidth));
  await b.screenshot({path:resolve(output,"choose-dark.png")});
  await confirm.click();
  await saved(b);
  assert.equal(await terms(a),"harbor=避风港\npier=桥墩");
  console.log("PASS compare, deletion, cancel, review, narrow dark window and explicit conflict resolution");

  await a.reload();
  await a.locator("#host-state.connected").waitFor();
  await row(a,0).fill("甲");
  await row(b,0).fill("乙");
  await save(a);
  await b.locator("#save").click();
  await dialog.waitFor();
  await row(a,0).fill("丙");
  await save(a);
  await dialog.getByRole("button",{name:"harbor · 本页 · 乙"}).click();
  await confirm.click();
  await b.getByText("术语有新改动",{exact:false}).waitFor();
  assert.equal(await terms(b),"harbor=丙\npier=桥墩");
  assert.equal(await row(b,0).inputValue(),"乙");
  await b.locator("#discard").click();
  await b.waitForFunction(() => document.querySelectorAll<HTMLInputElement>(".term-row input")[1].value === "丙");
  console.log("PASS late review cannot overwrite a third edit");
}
try {
  await mkdir(output,{recursive:true});
  const ctx = await launchInstalled(root,"dist");
  try {
    ctx.setDefaultTimeout(8_000);
    const errors: string[] = [];
    ctx.on("weberror",event=>errors.push(event.error().message));
    const tab = async () => {
      const page = await ctx.newPage();
      await page.setViewportSize({width:1000,height:725});
      await page.goto(url);
      await page.locator("#host-state.connected").waitFor();
      return page;
    };
    const first = await tab();
    const config = await first.evaluate(glossary=>chrome.runtime.sendMessage({type:"host.request",
      command:{type:"settings.save",settings:{provider:"custom",customBaseUrl:"http://127.0.0.1:9999/v1",
        customModel:"local",chatgptModel:"",glossary}}}),seed);
    assert(config.ok && config.result.capabilities.includes("glossary-base"));
    await first.reload();
    await first.locator("#host-state.connected").waitFor();
    await compare(first,await tab());
    assert.deepEqual(errors,[]);
  } finally { await ctx.close(); }
} finally { await rm(root,{recursive:true,force:true}); }
