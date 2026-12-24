/** Measure an actual keyboard gesture, native messaging and a local HTTP model.
 * The observer runs inside the extension's isolated world on our fixture only. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { originalSingles } from "../tests/fixtures/sentences.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";

import { auditWords, wordInputs } from "./benchmark-word.js";

const words = process.argv.includes("--words");
const expectReuse = !process.argv.includes("--without-reuse");
const dist = process.env.FOLIO_TEST_DIST || "dist";
const source = words ? wordInputs : originalSingles.results.map(row => row.source).filter(text => !text.includes("⟪"));
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const output = resolve(process.env.FOLIO_QUICK_OUTPUT ?? "test-results/quick");
const digest = createHash("sha256");
for (const file of ["extension/background.js","extension/content.js","host/main.cjs"]) {
  digest.update(await readFile(resolve(dist,file)));
}
const build = digest.digest("hex");
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", source, "exact");
const root = await mkdtemp(resolve(tmpdir(), "folio-quick-"));
await mkdir(output, {recursive:true});

try {
  const ctx = await launchInstalled(root,dist);
  try {
    const errors: string[] = [];
    ctx.on("page", p=>p.on("pageerror", e=>errors.push(e.message)));
    const origin = "https://folio.test";
    await ctx.route(origin + "/**", route => route.fulfill({contentType:"text/html",
      body:'<!doctype html><html lang="en"><meta charset="utf-8"><style>article{font:23px/1.6 Georgia;max-width:36rem;margin:120px auto}</style><article><p>Ready.</p></article>'}));
    const web = await ctx.newPage();
    const popup = await ctx.newPage();
    await web.goto(origin + "/quick");
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    await web.bringToFront();
    const send = async (request:object) => {
      const reply = await popup.evaluate(input => chrome.runtime.sendMessage(input),request);
      assert(reply.ok,reply.error?.code);
    };
    await send({type:"host.request",command:{type:"settings.save",settings:{
      provider:"custom", chatgptModel:"", customBaseUrl:tap.url, customModel:model, targetLanguage:"zh-CN",
    }}});
    await send({type:"site.update", origin, quick:true});
    await send({type:"cache.set",enabled:true});
    await web.reload();
    await web.bringToFront();
    if (words) await auditWords(web,tap,output,build,model);
    else await timeRepeatedQueries();
    assert.deepEqual(errors,[]);

    async function timeRepeatedQueries() {
      await popup.evaluate(async () => {
        const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
        await chrome.scripting.executeScript({target:{tabId:tab.id!},func:[() => {
          const root = document.documentElement;
          let start = 0;
          window.addEventListener("keydown",event=>{
            if (event.isTrusted && event.code==="KeyT" && event.altKey) {
              start = performance.now();
              delete root.dataset.result;
            }
          },true);
          new MutationObserver(mutations=>{
            for (const item of mutations) for (const element of item.addedNodes) {
              if (!start || !(element instanceof HTMLElement) || element.dataset.folioUi!=="selection") continue;
              const shadow = chrome.dom.openOrClosedShadowRoot(element);
              if (!shadow) continue;
              const at = start;
              let first: number | undefined;
              new MutationObserver((_,watch)=>{
                const p = shadow.querySelector("p");
                if (at!==start || !element.isConnected) { watch.disconnect(); return; }
                if (!p?.textContent) return;
                first ??= performance.now() - at;
                if (p.hasAttribute("aria-busy")) return;
                const done = performance.now()-at;
                const text = p.textContent;
                const ok = !!shadow.querySelector("button[aria-label='复制译文']");
                watch.disconnect();
                requestAnimationFrame(()=>{
                  if (element.isConnected && at === start) {
                    root.dataset.result = JSON.stringify({first,done,frame:performance.now()-at,text,ok});
                  }
                });
              }).observe(shadow,{subtree:true,childList:true,attributes:true,characterData:true});
            }
          }).observe(root,{childList:true});
        }][0]});
      });
      const paragraph = web.locator("article > p");
      const observations: {
        index: number; phase: string; requests: number; text: string;
        first: number; done: number; frame: number; ok: boolean;
      }[] = [];
      const save = async () => writeFile(resolve(output,"results.json"),
        JSON.stringify({build,model,expectReuse,browser:ctx.browser()?.version(),source,observations,calls:tap.calls,errors},null,2));
      for (const [index,s] of source.entries()) {
        // Keep the host node and position stable. A new source must invalidate
        // the previous cached draft even at the very same coordinates.
        await paragraph.evaluate((p,text)=>{p.textContent=text;},s);
        await paragraph.click({position:{x:18,y:18}});
        let initial = "";
        for (const phase of ["first","repeat","afterClear"]) {
          if (phase==="afterClear") await send({type:"cache.clear",origin});
          const before = tap.calls.length;
          await web.evaluate(()=>{delete document.documentElement.dataset.result;});
          await web.keyboard.press("Alt+KeyT");
          const value = await web.waitForFunction(()=>document.documentElement.dataset.result);
          const result = JSON.parse(await value.jsonValue() as string);
          const calls = tap.calls.slice(before);
          observations.push({index,phase,...result,requests:calls.length});
          // Continue recording subsequent samples even if the model omitted a
          // number or returned an error. Never count a failed answer as a hit.
          const hit = phase === "repeat" && expectReuse && !!initial;
          if (!result.ok || !result.text) errors.push(`${index} ${phase} ${result.text}`);
          if (!calls.every(c => c.status === 200 && c.ids.includes(index))) {
            errors.push(`${index} ${phase} request mismatch`);
          }
          if (phase === "first" && result.ok) initial = result.text;
          if (hit ? result.text !== initial || calls.length !== 0 : !calls.length) {
            errors.push(`${index} ${phase} unexpected reuse behaviour`);
          }
          await save();
          await web.keyboard.press("Escape");
          await web.locator("[data-folio-ui=selection]").waitFor({state:"detached"});
        }
        console.log(index+1,observations.slice(-3).map(r=>[r.phase,Math.round(r.first),r.requests]));
      }
    }
  } finally { await ctx.close(); }
} finally {
  tap.close();
  await rm(root,{recursive:true,force:true});
}
