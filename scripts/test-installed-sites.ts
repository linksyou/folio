/** Opt-in live site matrix. Real public pages, JavaScript on; only the local
 * loopback model in a throwaway profile. Stop after a viewport sample, then
 * restore. A blocked page or unauthenticated feed is never counted as a pass. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import type { PageState } from "../src/shared/protocol.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";
import { samples, type SiteSample } from "./site-samples.js";

const selected = process.env.FOLIO_SITES?.split(",");
const list = samples.filter(([key])=>!selected || selected.includes(key));
assert(list.length);
const dir = resolve(process.env.FOLIO_SITE_OUTPUT ?? "test-results/sites");
const follow = process.env.FOLIO_SITE_REFLOW === "1";
const detail = process.env.FOLIO_SITE_DETAIL === "1";
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
await mkdir(dir,{recursive:true});
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "",[]);
const root = await mkdtemp(resolve(tmpdir(),"folio-sites-"));
const results: Record<string,unknown>[] = [];
const saved = () => writeFile(resolve(dir,"results.json"),JSON.stringify({at:new Date(),model,detail,follow,results},null,2));

const blocked = 'nav, pre, script, style, textarea, [contenteditable=true], form, [role=button], [data-folio-ui], .html5-video-player, #author-text, .pagenum, .navbox, .mw-editsection, .ltx_bibliography, .ltx_authors';
const required = {
  youtube:"ytd-comment-thread-renderer #content-text",
  gutenberg:"p.nind, .chapter p", rust:"#mdbook-content main p, #content main p, main p", wikipedia:"#mw-content-text p, .mw-parser-output p",
  arxiv:".ltx_abstract, .ltx_para", github:"article.markdown-body p", mdn:"main p",
  node:"#apicontent p", python:"div.body p", w3c:"#abstract p, .abstract p",
  medium:"article p", substack:".available-content p, article p", chrome:"article p, .devsite-article-body p",
  nasa:"main article p, main .entry-content p, .article-body p, main p",
  cloudflare:"main article p, .sl-markdown-content p", sqlite:".content p, .fancy p", discourse:".cooked p, .crawler-post .post p",
} as Record<string,string>;

async function load(web:Page,key:string,url:string,selector:string,row:Record<string,unknown>) {
  const r = await web.goto(url,{waitUntil:"domcontentloaded",timeout:45_000});
  row.http = r?.status();
  if(!r?.ok()) { row.reason="http"; return false; }
  if(new URL(web.url()).origin!==new URL(url).origin) { row.reason="redirect"; return false; }
  if (key === "youtube") {
    await web.locator("video").first().evaluate((el:HTMLVideoElement)=>el.pause(),undefined,{timeout:4500}).catch(()=>{});
    await web.mouse.wheel(0,1080);
  }
  await web.waitForLoadState("load",{timeout:6000}).catch(()=>{});
  const focus = web.locator(required[key] ?? selector).first();
  if(!await focus.waitFor({state:"attached",timeout:9200}).then(()=>true,()=>false)) {
    row.reason="no public body"; return false;
  }
  if(new URL(web.url()).origin !== new URL(url).origin) {row.reason="redirect"; return false;}
  row.landmarks = await web.locator(selector).count();
  await focus.evaluate(el=>el.scrollIntoView({block:"center"}));
  await web.waitForTimeout(520);
  row.before = await web.evaluate(()=>({
    width:document.documentElement.scrollWidth, inner:innerWidth,
    math:document.querySelectorAll("math,[role=math]").length,
    code:document.querySelectorAll("pre,code").length,
  }));
  return !!row.landmarks;
}

async function inspect(web:Page,selector:string,key:string) {
  return web.evaluate(({selector,blocked,prose})=>{
    const nodes=[...document.querySelectorAll<HTMLElement>('.folio-translation[data-folio="translation"]')];
    const matches=nodes.filter(n=>n.closest(selector)&& !n.hasAttribute("aria-busy") &&
      /\p{Script=Han}/u.test(n.innerText) && n.getClientRects().length);
    const visible=matches.filter(n=>{
      const r=n.getBoundingClientRect();
      return r.width>1 && r.height>1 && r.top<innerHeight-24 && r.bottom>24;
    });
    return {
      emitted:nodes.length, final:matches.length, visible:visible.length,
      body:visible.filter(n=>n.closest(prose) && n.innerText.trim().length>=4).length,
      math:matches.filter(n=>n.querySelector("math")).length,
      duplicate:matches.filter(n=>n.previousSibling?.textContent===n.textContent).length,
      maxLength:Math.max(0,...visible.map(n=>n.innerText.length)),
      bad:nodes.filter(n=>n.closest(blocked)).length,
      markers:nodes.filter(n=>/[⟦⟧]|⟪FOLIO:|<\/?x\d+>/.test(n.innerText)).length,
      inline:matches.filter(n=>n.querySelector("a,em,strong,code,math,kbd")).length,
      width:document.documentElement.scrollWidth,
    };
  },{selector,blocked,prose:required[key] ?? selector});
}

async function visit(ctx:BrowserContext,popup:Page,[key,url,selector]:SiteSample) {
  const row:Record<string,unknown> = {key,url,selector,pass:false};
  const web = await ctx.newPage();
  const initial = tap.calls.length;
  const started = Date.now();
  results.push(row);
  let translating=false;
  const command = (action:"stop"|"status"|"restore")=>popup.evaluate(async action=>
    (await chrome.runtime.sendMessage({type:"page.action",action})).result as PageState,action);
  const shot = (name:string)=>web.screenshot({path:resolve(dir,key+name+".jpg"),scale:detail?"device":"css",type:"jpeg",quality:detail?88:82,timeout:6000});
  try {
    await web.setViewportSize({width:1280,height:780});
    if (!await load(web,key,url,selector,row)) return;
    const original = await web.evaluateHandle(selector=>{
      const nodes = [...document.querySelectorAll(selector)].flatMap(n=>
        [...n.querySelectorAll("p,pre,code,math,a[href]")]).slice(0,800);
      return nodes.map(n=>({n,text:n.textContent,href:n.getAttribute("href")}));
    },selector);
    await web.bringToFront();
    await popup.reload();
    await popup.waitForFunction(()=>!document.querySelector<HTMLButtonElement>("#start")?.disabled);
    const start = Date.now();
    await popup.locator("#start").evaluate((el:HTMLElement)=>el.click());
    translating=true;
    let metrics;
    while(Date.now()-start<22000) {
      metrics = await inspect(web,selector,key);
      // A donation banner, sticky header or late ad can move the article.
      // Record the original measurement before simulating a scroll to prose.
      if (follow && !row.scroll && Date.now() - start > 3400) {
        const offset = await web.locator(required[key] ?? selector).evaluateAll(nodes => {
          const paragraph = nodes.find(n => n.getClientRects().length && (n.textContent?.trim().length ?? 0) > 65);
          if (!paragraph) return null;
          const top = scrollY;
          paragraph.scrollIntoView({ block: "start", behavior: "instant" });
          scrollBy(0, -120);
          return { top, after: scrollY };
        });
        row.scroll = { before: metrics, offset, at: Date.now() - start };
      }
      if (follow && !row.scroll) { await web.waitForTimeout(150); continue; }
      if (detail) {
        if (metrics.body >= 4 && metrics.visible >= 5 && metrics.maxLength >= 35) break;
        if (metrics.body && Date.now()-start>8_000) break;
      } else {
        if (metrics.body && (metrics.visible>=2 && metrics.maxLength>=10 || metrics.maxLength>=27)) break;
        if (metrics.body && Date.now()-start>8500) break;
      }
      await web.waitForTimeout(150);
    }
    row.sampleMs=Date.now()-start;
    const active = await command("status");
    row.page={state:active?.status,completed:active?.completed,failed:active?.failed,total:active?.total};
    await command("stop");
    await web.waitForTimeout(170);
    row.metrics=metrics=await inspect(web,selector,key);
    await shot("");
    await command("restore");
    translating=false;
    await web.waitForTimeout(150);
    row.left=await web.locator('[data-folio="translation"]').count();
    const changed=await original.evaluate(items=>({
      same:items.filter(({n,text,href})=>n.isConnected && n.textContent===text && n.getAttribute("href")===href).length,
      changed:items.filter(({n,text,href})=>n.isConnected && (n.textContent!==text || n.getAttribute("href")!==href)).length,
      detached:items.filter(({n})=>!n.isConnected).length,
    }));
    await original.dispose();
    row.restored=changed;
    const width=(row.before as {width:number}).width;
    row.pass=metrics.body>0 && !metrics.duplicate && metrics.bad===0 && !metrics.markers && !row.left && !changed.changed && !changed.detached && metrics.width<=width+2;
    if(!row.pass) row.reason="check visible output, original nodes and overflow";
  } catch(e) {
    row.error=e instanceof Error?e.message.split("\n")[0].split("https:")[0].slice(0,155):"test error";
    await shot("-debug").catch(()=>{});
  } finally {
    if (translating) await command("restore").catch(()=>{});
    row.requests=tap.calls.length-initial;
    row.wallMs=Date.now()-started;
    await web.close();
    console.log(JSON.stringify(row));
    await saved();
  }
}

try {
  const ctx=await launchInstalled(root,"dist",list.map(([,url])=>new URL(url).origin),"en-US");
  try {
    ctx.setDefaultTimeout(18_000);
    const popup=await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const configured=await popup.evaluate(settings=>chrome.runtime.sendMessage({
      type:"host.request",command:{type:"settings.save",settings}
    }),{provider:"custom",customBaseUrl:tap.url,customModel:model,chatgptModel:"",targetLanguage:"zh-CN"});
    assert(configured.ok);
    const caching=await popup.evaluate(()=>chrome.runtime.sendMessage({type:"cache.set",enabled:false}));
    assert(caching.ok);
    for (const sample of list) await visit(ctx,popup,sample);
  } finally { await ctx.close(); }
} finally {
  tap.close();
  await rm(root,{recursive:true,force:true});
  await saved();
}
console.log("public page samples",results.filter(r=>r.pass).length,"/",results.length);
if(results.some(r=>!r.pass)) process.exitCode=1;
