/** Compare a cold read, same-tab restore and refresh in installed Chrome.
 * Fixed loopback responses isolate page and cache costs from model inference. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { BrowserContext } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";

const count = Number(process.env.FOLIO_REPLAY_COUNT || 1000);
const rounds = Number(process.env.FOLIO_BENCHMARK_ROUNDS || 3);
assert(Number.isSafeInteger(count) && count >= 50);
assert(Number.isSafeInteger(rounds) && rounds >= 1);
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <style>body,p{margin:0}article{max-width:800px;margin:auto}p{height:96px;font:16px/1.5 system-ui}</style>
  <article>${Array.from({length:count}, (_,i) =>
    "<p>Before the sun rose on the far shore, the ferry made its first stop at landing " + i + ".</p>").join("")}</article></html>`;
const model = "hy-mt2-fixture";
type Read = "first" | "same" | "reload" | "restart" | "edit" | "undo" | "disabled" | "cleared";
const verify = process.argv.includes("--verify");
const visited: number[] = [];
const translation = (id: number) => "日出前，渡船第一站停靠 " + id + " 号码头。";
const server = createServer(async (req, res) => {
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const prompt = String(JSON.parse(body).messages.at(-1).content);
  const id = [...prompt.matchAll(/at landing (\d+)\./g)].at(-1)?.[1];
  if (!id) return res.writeHead(400).end();
  visited.push(Number(id));
  const delta = {choices:[{delta:{content:translation(Number(id))},finish_reason:"stop"}]};
  res.writeHead(200, {"Content-Type":"text/event-stream"});
  res.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
});

function monitor(index: number) {
  const rows = Array.from(document.querySelectorAll("article p"));
  const row = rows[index];
  row.scrollIntoView();
  const startY = row.getBoundingClientRect().top;
  const times = { row: 0, screen: 0, frame: 0, all: 0 };
  const tasks: number[] = [];
  const screen = new Set(rows.slice(index).filter(element => element.getBoundingClientRect().top < innerHeight));
  const expected = screen.size;
  const actual = new Set<Element>();
  const long = new PerformanceObserver(entries => tasks.push(...entries.getEntries().map(e => e.duration)));
  long.observe({type:"longtask"});
  const records = new MutationObserver(changes => {
    for (const change of changes) {
      const element = (change.target.nodeType === 1 ? change.target as Element : change.target.parentElement)?.closest("p");
      if (!element || actual.has(element)) continue;
      const node = element.querySelector(".folio-translation:not([aria-busy])");
      if (!node?.textContent) continue;
      actual.add(element);
      if (element === row) times.row = Date.now();
      if (screen.delete(element) && !screen.size) {
        times.screen = Date.now();
        requestAnimationFrame(() => { times.frame = Date.now(); });
      }
      if (actual.size === rows.length) times.all = Date.now();
    }
  });
  records.observe(document.querySelector("article")!, {childList:true,subtree:true,attributes:true,characterData:true});
  return async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    long.disconnect();
    records.disconnect();
    const nodes = rows.map(p => p.querySelector(".folio-translation"));
    return { times, tasks, expected, seen:actual.size, drift:row.getBoundingClientRect().top - startY,
      texts:nodes.map(n => n?.textContent), hidden:nodes.filter(n => n?.hasAttribute("data-folio-single")).length,
      mounted:document.querySelectorAll(".folio-translation").length };
  };
}

async function profile(label: string, dist: string, url: string) {
  const dir = await mkdtemp(resolve(tmpdir(), "folio-replay-"));
  let ctx: BrowserContext | undefined;
  async function close() {
    await ctx?.close();
    await rm(dir, {recursive:true,force:true});
  }
  try {
    const sha = createHash("sha256");
    for (const f of ["extension/background.js","extension/content.js","extension/popup.js","host/main.cjs"]) {
      sha.update(await readFile(resolve(dist,f)));
    }
    const build = sha.digest("hex");
    async function launch() {
      ctx = await launchInstalled(dir,dist);
      await ctx.route("https://folio.test/**",r=>r.fulfill({contentType:"text/html",body:html}));
      const page = await ctx.newPage();
      const popup = await ctx.newPage();
      await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
      return {page,popup};
    }
    let {page,popup} = await launch();
    const cache = async (message: {type:"cache.status"|"cache.set"|"cache.clear";origin?:string;enabled?:boolean}) => {
      const reply = await popup.evaluate(m => chrome.runtime.sendMessage(m),message);
      assert(reply.ok);
      return reply.result as {entries:number; bytes:number; enabled:boolean};
    };
    const config = await popup.evaluate(settings => chrome.runtime.sendMessage({
      type:"host.request", command:{type:"settings.save",settings},
    }), {provider:"custom",chatgptModel:"",customModel:model,customBaseUrl:url,targetLanguage:"zh-CN"});
    assert(config.ok);
    async function measure(round: number, mode: Read, middle: boolean, only: boolean) {
      const index = middle ? Math.floor(count * .66) : 0;
      const edit = Math.floor(count*.78);
      if (mode === "restart") {
        assert.equal((await cache({type:"cache.status"})).entries,count);
        await ctx!.close();
        ({page,popup} = await launch());
      }
      if (mode === "first" || mode === "restart") await page.goto("https://folio.test/retained");
      else {
        const restored = await popup.evaluate(() => chrome.runtime.sendMessage({type:"page.action",action:"restore"}));
        assert(restored.ok);
        await page.waitForFunction(() => !document.querySelector(".folio-translation"));
        assert.equal(await page.locator("article p").evaluateAll(rows => rows.filter(el => !el.textContent).length),0);
        if (mode === "disabled") assert(!(await cache({type:"cache.set",enabled:false})).enabled);
        if (mode === "cleared") {
          assert((await cache({type:"cache.set",enabled:true})).enabled);
          assert.equal((await cache({type:"cache.clear",origin:"https://folio.test"})).entries,0);
        }
        if (mode !== "same") await page.reload();
        if (mode === "edit") {
          await page.locator("article p").nth(edit).evaluate((p,n) => {
            p.textContent = p.textContent!.replace(/\d+\.$/,n+".");
          },count+1);
        }
      }
      await page.bringToFront();
      await popup.reload();
      await popup.waitForFunction(() => ["翻译此页","翻译正文"].includes(document.querySelector("#start")?.textContent?.trim() ?? ""));
      const radio = popup.locator(only ? "#translation-only" : "#bilingual");
      await popup.waitForFunction(() => document.querySelector<HTMLInputElement>("#bilingual")?.disabled === false);
      if (!await radio.isChecked()) {
        await radio.evaluate((b: HTMLInputElement)=>b.click());
        await popup.waitForFunction(() => document.querySelector<HTMLInputElement>("#bilingual")?.disabled === false);
      }
      const probe = await page.evaluateHandle(monitor,index);
      const before = visited.length;
      const at = await popup.locator("#start").evaluate((b: HTMLElement) => { const t = Date.now(); b.click(); return t; });
      await popup.waitForFunction(() => /恢复原文|重试|检查/.test(document.querySelector("#start")?.textContent ?? ""),
        undefined,{timeout:240_000,polling:150});
      const {texts,times,...record} = await probe.evaluate(async finish => finish());
      await probe.dispose();
      assert.equal(record.seen,count);
      assert.equal(record.mounted,count);
      assert.equal(record.hidden,only ? count : 0);
      assert(Math.abs(record.drift)<=1);
      assert(Object.values(times).every(v => v >= at));
      texts.forEach((text,i)=>assert.equal(text,translation(mode === "edit" && i === edit ? count+1 : i)));
      const timing = Object.fromEntries(Object.entries(times).map(([key,v])=>[key,v-at]));
      const requests = visited.length-before;
      const changes = mode === "edit" ? visited.slice(before).sort((a,b)=>a-b) : undefined;
      if (verify) {
        if (mode === "edit") assert.deepEqual(changes, [edit+1,edit+2,count+1]);
        else assert.equal(requests, ["first","disabled","cleared"].includes(mode) ? count : 0);
      }
      console.log(round,label,mode,middle,only,requests,timing,record.tasks);
      return {round,label,build,mode,middle,only,index,...record,requests,timing,changes};
    }
    return {measure,close};
  } catch (e) {
    await close();
    throw e;
  }
}
const variants: Awaited<ReturnType<typeof profile>>[] = [];
const rows: Awaited<ReturnType<typeof variants[number]["measure"]>>[] = [];
try {
  await mkdir("test-results",{recursive:true});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const url = "http://127.0.0.1:"+addr.port+"/v1";
  const base = process.env.FOLIO_REPLAY_BASE;
  if (base) variants.push(await profile("baseline",base,url));
  variants.push(await profile("candidate","dist",url));
  async function save() {
    await writeFile("test-results/replay.json",JSON.stringify({count,rounds,source:"fixed",rows},null,2)+"\n");
  }
  for (const v of variants) {
    rows.push(await v.measure(0,"first",false,false));
    await save();
  }
  if (verify) {
    for (const v of variants) {
      for (const mode of ["same","reload","restart","edit","undo","disabled","cleared"] as const) {
        rows.push(await v.measure(1,mode,true,mode === "reload" || mode === "edit"));
        await save();
      }
    }
  } else for (let round=1;round<=rounds;round++) {
    const order = round % 2 ? variants : [...variants].reverse();
    for (const mode of ["same","reload"] as const) {
      for (const middle of [false,true]) for (const only of [false,true]) for (const v of order) {
        rows.push(await v.measure(round,mode,middle,only));
        await save();
      }
    }
  }
} finally {
  for (const v of variants) await v.close();
  server.close();
}
