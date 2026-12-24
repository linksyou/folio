/** Real extension and local model on an original writing fixture. Grant
 * access only to the in-process page. Never read the desktop clipboard. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";
import { measure } from "./quick-interactions.js";

const prefix = "Dear Cora,\n\n", suffix = "\n\nYours,\nIris";
const text = "The rain began just as we crossed the bridge. By the time we got home, the whole street smelled of lilacs.";
const letter = prefix + text + suffix;
const origin = "https://folio.test";
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>A letter in May</title>
<style>
body{margin:auto;max-width:570px;padding:62px 30px;background:#fcfaf5;color:#303c39}
header{display:flex;justify-content:space-between;border-bottom:1px solid #dadad0;padding-bottom:17px;
font:14px/1.4 Georgia;color:#67716d;letter-spacing:.08em}
textarea{background:none;border:0;width:100%;font:21px/1.7 Georgia;resize:none;outline:none;color:inherit;padding:25px 0}
::selection{background:#cddfd8;color:#1f352f}
</style>
<header><em>Letters</em><time>21 May</time></header>
<textarea aria-label="Draft" rows="10" spellcheck="false">${letter}</textarea></html>`;
const out = resolve(process.env.FOLIO_QUICK_OUTPUT ?? "test-results/local-quick");
const correction = process.env.FOLIO_QUICK_DRAFT;
const term = process.env.FOLIO_QUICK_TERM?.split("=");
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
await mkdir(out,{ recursive:true });
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "",[text,"Dear Cora","Iris",...(term ? [term[0]] : [])]);
const dir = await mkdtemp(resolve(tmpdir(),"folio-quick-"));
try {
  const ctx = await launchInstalled(dir,"dist");
  const errors: string[] = [];
  try {
    await ctx.route(/^https?:/, route => {
      if (new URL(route.request().url()).origin !== origin) { errors.push("unexpected origin"); return route.abort(); }
      return route.fulfill({contentType:"text/html",body:html});
    });
    const web = await ctx.newPage();
    await web.setViewportSize({width:854,height:675});
    await web.goto(origin+"/letter");
    web.on("pageerror", err => errors.push(err.name));
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const config = await popup.evaluate(settings => chrome.runtime.sendMessage({
      type:"host.request", command:{ type:"settings.save", settings },
    }),{provider:"custom",customModel:model,customBaseUrl:tap.url,chatgptModel:"",targetLanguage:"zh-CN"});
    assert(config.ok,config.error?.code);
    await web.bringToFront();
    const grant = await popup.evaluate(origin=>chrome.runtime.sendMessage({type:"site.update",origin,quick:true}),origin);
    assert(grant.ok && grant.result.quick,grant.error?.code);
    const worker = ctx.serviceWorkers()[0];
    const field = web.locator("textarea");
    await field.focus();
    await field.evaluate((el:HTMLTextAreaElement,[start,end])=>el.setSelectionRange(start,end),[prefix.length,prefix.length+text.length]);
    const control = async (name: string, click = false) => {
      const until = Date.now() + 30_000;
      while (Date.now() < until) {
        const button = await measure(worker,name);
        if (button) {
          if (click) await web.mouse.click(button.x,button.y);
          return button;
        }
        await delay(30);
      }
      throw Error("Missing control " + name);
    };
    const shot = async (name: string) => {
      await web.mouse.move(6,6);
      await web.screenshot({path:resolve(out,name+".png")});
    };
    await web.keyboard.press("Alt+KeyT");
    const first = (await control("精译")).text;
    assert(first && /\p{Script=Han}/u.test(first));
    const anchor = await field.evaluate((el: HTMLTextAreaElement) => {
      type Geometry = {getBoundingClientRect():DOMRect; disconnect?():void};
      const range = (el as HTMLTextAreaElement & {createValueRange?(a:number,b:number):Geometry})
        .createValueRange?.(el.selectionStart,el.selectionEnd);
      const card = document.querySelector("[data-folio-ui=selection]")!.getBoundingClientRect();
      const selection = range?.getBoundingClientRect();
      range?.disconnect?.();
      return { bottom:el.getBoundingClientRect().bottom, selection:selection?.bottom, top:card.top };
    });
    if (anchor.selection) assert(Math.abs(anchor.top - anchor.selection - 8) < 1);
    await shot("draft");
    await control("精译",true);
    const second = (await control("替换")).text;
    assert(second && /\p{Script=Han}/u.test(second));
    await shot("review");
    if (second !== first) {
      await control("初译",true);
      assert.equal((await control("替换")).text,first);
      await control("精译",true);
      assert.equal((await control("替换")).text,second);
    }
    if (correction) {
      await control("修改译文",true);
      await web.keyboard.press("ControlOrMeta+a");
      await web.keyboard.insertText(correction);
      await shot("editing");
      await control("完成",true);
      assert.equal((await control("替换")).text,correction);
      await shot("corrected");
      assert.equal(await field.inputValue(),letter);
    }
    await control("替换",true);
    assert.equal(await field.inputValue(),prefix+(correction || second)+suffix);
    await shot("replaced");
    await web.keyboard.press("ControlOrMeta+z");
    assert.equal(await field.inputValue(),letter);
    await shot("undone");
    assert.deepEqual(tap.calls.map(c=>c.ids),term ? [[0,3],[0,3]] : [[0],[0]]);
    assert.deepEqual(errors,[]);
    await writeFile(resolve(out,"results.json"),JSON.stringify({
      fixture:"Original letter, temporary Chrome profile, loopback HTTP via installed host", model,
      prefix,text,suffix,first,second,correction,anchor,localComparison:first!==second,replaced:true,undone:true,calls:tap.calls,
    },null,2));
    console.log({first,second,correction,anchor,calls:tap.calls.length,undo:true});

    if (term) {
      const [word,target] = term;
      const start = letter.indexOf(word);
      assert(start >= prefix.length && word.length > 0 && !!target);
      await field.focus();
      await field.evaluate((el:HTMLTextAreaElement,[a,b])=>el.setSelectionRange(a,b),[start,start+word.length]);
      await web.keyboard.press("Alt+KeyT");
      const standalone = (await control("精译")).text;
      await control("修改译文",true);
      await web.keyboard.press("ControlOrMeta+a");
      await web.keyboard.insertText(target);
      await shot("term-transfer");
      const opened = ctx.waitForEvent("page",{timeout:6_000});
      await control("在术语表中打开",true);
      const options = await opened;
      const termUrl = `chrome-extension://${EXTENSION_ID}/options.html#reading-settings`;
      await options.waitForURL(termUrl);
      await options.locator("#save").waitFor();
      assert.equal(await options.locator(".term-row input").first().inputValue(),word);
      assert.equal(await options.locator(".term-row input").nth(1).inputValue(),target);
      const stored = async () => (await options.evaluate(()=>chrome.runtime.sendMessage({
        type:"host.request",command:{type:"status"},
      }))).result.settings.glossary;
      assert(!await stored());
      assert.equal(await field.inputValue(),letter);
      await options.screenshot({path:resolve(out,"term-draft.png")});
      await options.locator("#save").click();
      await options.locator("#draft-actions").waitFor({state:"hidden"});
      assert.equal(await stored(),term.join("="));
      assert.equal(tap.calls.length,3);
      await options.close();
      await web.bringToFront();
      await web.keyboard.press("Escape");
      await web.keyboard.press("Escape");
      await field.focus();
      await field.evaluate((el:HTMLTextAreaElement,[a,b])=>el.setSelectionRange(a,b),[prefix.length,prefix.length+text.length]);
      await web.keyboard.press("Alt+KeyT");
      const next = (await control("精译")).text;
      assert.equal(tap.calls.length,4);
      assert.equal(await field.inputValue(),letter);
      assert.deepEqual(tap.calls.map(c=>c.ids),[[0,3],[0,3],[3],[0,3]]);
      assert(next && next.trim());
      await shot("with-glossary");
      const result = {word,target,standalone,next,first,followed:next.includes(target),replaced:false,confirmed:true,requests:tap.calls};
      await writeFile(resolve(out,"term.json"),JSON.stringify(result,null,2));
      console.log({standalone,next,followed:result.followed,calls:tap.calls.length});
      assert.deepEqual(errors,[]);
    }
  } finally { await ctx.close(); }
} finally {
  tap.close();
  await rm(dir,{force:true,recursive:true});
}
