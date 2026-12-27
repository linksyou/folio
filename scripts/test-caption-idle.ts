/** Test MV3 suspension without attaching a debugger, opening a real profile
 * or polling the worker. The only synthetic input is the local test page. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { prepareInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";

const clip = await readFile("tests/fixtures/lake.webm");
const direct = process.env.FOLIO_IDLE_NATIVE !== "1";
// The native port itself retires after one minute of inactivity.
const silence = direct ? 50_000 : 110_000;
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", []);
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const root = await mkdtemp(resolve(tmpdir(), "folio-caption-idle-"));
const start = Date.now();
const marks: { name: string; ms: number }[] = [];
let finish!: () => void;
const complete = new Promise<void>(resolve => { finish = resolve; });
const server = createServer((req, res) => {
  if (req.url === "/movie") {
    res.writeHead(200, { "Content-Type":"video/webm" }).end(clip);
    return;
  }
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type":"text/html; charset=utf-8" }).end(`<!doctype html>
      <div class="html5-video-player"><video width="680" playsinline muted preload="auto" src="/movie"></video>
        <div class="caption-window"><span class="ytp-caption-segment">我们现在开始学习这门课程。</span></div>
      </div><script>
      const mark = k => fetch("/event/"+k);
      document.addEventListener("visibilitychange", () => mark(document.hidden ? "hidden" : "visible"));
      if (document.hidden) mark("hidden");
      let started = false;
      const timer = setInterval(() => {
        const layer = document.querySelector("[data-folio-ui=captions]");
        if (!layer && !started) return;
        if (!layer) { clearInterval(timer); mark("lost"); return; }
        if (!started) {
          started = true;
          mark("ready");
          setTimeout(() => {
            mark("switch");
            document.querySelector(".ytp-caption-segment").textContent = "We should have started the work much sooner.";
          }, ${silence});
        }
        const tr = layer.shadowRoot.querySelector(".translation");
        if (tr.getClientRects().length && /[一-龥]/.test(tr.textContent)) {
          clearInterval(timer);
          mark("paint");
          setTimeout(() => mark("done"),1500);
        }
      },50);
      </script>`);
    return;
  }
  if (!req.url?.startsWith("/event/")) { res.writeHead(404).end(); return; }
  const name = req.url.slice(7);
  marks.push({ name, ms:Date.now()-start });
  res.end();
  if (["done","lost","failed"].includes(name)) finish();
});

try {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const { profile, extension, home, background } = await prepareInstalled(root,
    process.env.FOLIO_TEST_DIST ?? "dist", [], {skipNative:direct, grantLoopback:true});
  const config = direct
    ? {type:"local.change",active:true,port:Number(new URL(tap.url).port),model,acquired:false}
    : {type:"host.request",command:{type:"settings.save",settings:{
      provider:"custom",chatgptModel:"",customBaseUrl:tap.url,customModel:model,targetLanguage:"zh-CN"}}};
  // Only the disposable copy has a setup page. No heartbeat or repeated status calls.
  await appendFile(background, `
    void fetch("${origin}/event/worker");
    chrome.runtime.onInstalled.addListener(() => chrome.tabs.create({url:chrome.runtime.getURL("options.html")}));`);
  await writeFile(resolve(extension,"options.html"), '<meta charset="utf-8"><script src="driver.js"></script>');
  await writeFile(resolve(extension,"driver.js"), `
    void (async () => {
      const config = await chrome.runtime.sendMessage(${JSON.stringify(config)});
      if (!config.ok) throw Error();
      const tab = await chrome.tabs.create({url:"${origin}/",active:true});
      for (let i = 0; i < 60 && (await chrome.tabs.get(tab.id)).status !== "complete"; i++)
        await new Promise(resolve => setTimeout(resolve,100));
      const r = await chrome.runtime.sendMessage({type:"video.action",action:"start"});
      if (!r.ok) throw Error();
      await chrome.tabs.remove((await chrome.tabs.getCurrent()).id);
    })().catch(() => fetch("${origin}/event/failed"));`);
  const browser = spawn(process.env.FOLIO_BROWSER_EXECUTABLE ?? chromium.executablePath(), [
    "--user-data-dir="+profile, "--headless=new", "--disable-backgrounding-occluded-windows", "--use-mock-keychain", "--no-first-run",
    "--no-default-browser-check", "--mute-audio", "--load-extension="+extension, "about:blank",
  ], {stdio:"ignore", env:{ HOME:home,CFFIXED_USER_HOME:home,PATH:process.env.PATH,LANG:process.env.LANG }});
  const exit = once(browser,"exit");
  const timeout = setTimeout(() => finish(), silence + 30000);
  try {
    await Promise.race([complete,exit]);
    const time = (k:string) => marks.find(m=>m.name===k)?.ms ?? NaN;
    console.log(JSON.stringify({direct,marks,calls:tap.calls.length,wait:time("paint")-time("switch")}));
    assert(!marks.some(m=>m.name==="hidden"),"browser was backgrounded during the idle test");
    assert.equal(marks.at(-1)?.name, "done", "caption disappeared, timed out or failed to resume");
    assert(time("switch") - time("ready") >= silence - 1000);
    assert(time("paint") >= time("switch"));
    assert.equal(tap.calls.length,1,"unexpected request while idle or duplicated translation");
    assert(tap.calls[0].received >= start + time("switch"));
    assert(marks.some(m=>m.name==="worker" && m.ms>=time("ready")+silence-1000),
      "the worker did not actually restart");
  } finally {
    clearTimeout(timeout);
    if (browser.exitCode === null) browser.kill("SIGTERM");
    await exit;
  }
} finally {
  server.closeAllConnections();
  server.close();
  tap.close();
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
