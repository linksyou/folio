/** Chromium → local service without Native Messaging. Real optional grants
 * must be confirmed by a person. The default headless run pre-grants loopback
 * to this temporary test copy only. Never change an installed extension. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { LOCAL_ROUTE, loopbackBase, loopbackPort } from "../src/extension/loopback.js";
import { checkMathExport } from "./check-math-export.js";
import { checkLocalEquations } from "./check-local-equations.js";
import { checkLocalSuggestion } from "./check-local-suggestion.js";
import { launchInstalled } from "./isolated-host.js";

const external = process.env.FOLIO_LOCAL_MODEL_URL;
const noHost = process.env.FOLIO_SIDECAR !== "1";
const grantLoopback = process.env.FOLIO_PERMISSION_DIALOG !== "1";
const model = external ? process.env.FOLIO_LOCAL_MODEL || "default_model" : "simple-local";
const dir = resolve(process.env.FOLIO_DIRECT_OUTPUT ?? "test-results/direct");
await mkdir(dir, { recursive:true });
const root = await mkdtemp(resolve(tmpdir(),"folio-loopback-"));
const requests: string[] = [];
let redirect = false;
let hold: (() => void) | undefined;
let release: (() => void) | undefined;
const server = createServer(async (req, res) => {
  if (req.url === "/redirected") { requests.push("redirected"); return res.writeHead(404).end(); }
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  assert(!req.headers.authorization && !req.headers.cookie && !req.headers.referer);
  let data = "";
  for await (const chunk of req) data += chunk;
  requests.push(data);
  if (redirect) return res.writeHead(307, { location:"/redirected" }).end();
  if (hold) { hold(); await new Promise<void>(resolve => {release=resolve;}); }
  const delta = { choices:[{delta:{content:"北岸的旧灯塔映入眼帘。"},finish_reason:"stop"}] };
  res.writeHead(200,{"content-type":"text/event-stream"});
  res.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
});
const ctx = await launchInstalled(root,"dist",undefined,"zh-CN",{skipNative:noHost,grantLoopback});
ctx.setDefaultTimeout(9500);
try {
  let port: number;
  if (external) port=loopbackPort(external);
  else {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    assert(address && typeof address !== "string");
    port=address.port;
    await ctx.addCookies([{url:loopbackBase(port),name:"not_for_folio",value:"fixture"}]);
  }
  const worker=ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  const options=await ctx.newPage();
  const popup=await ctx.newPage();
  const route=`chrome-extension://${EXTENSION_ID}/`;
  await options.goto(route+"options.html#connection-settings");
  await popup.goto(route+"popup.html");
  await options.locator(noHost ? "#host-state.offline" : "#host-state.connected").waitFor();
  const shot=(name:string)=>options.screenshot({path:resolve(dir,name+".png"),scale:"css"});
  const state=()=>options.evaluate(()=>chrome.runtime.sendMessage({type:"host.request",command:{type:"status"}}));
  const before=await state();
  assert.equal(before.ok,!noHost);
  await shot("before");
  assert.equal((await popup.evaluate(()=>chrome.runtime.sendMessage({type:"local.status"}))).ok,false);
  await options.locator(noHost?"#local-start":"#connection-switch").click();
  await options.locator("#local-port").fill(String(port));
  await options.locator("#local-model").fill(model);
  if (!grantLoopback) {
    const blocked=await options.evaluate(port=>chrome.runtime.sendMessage({
      type:"local.change",active:true,port,model:"demo",acquired:false,
    }),port);
    assert(!blocked.ok && blocked.error.code==="PERMISSION_REQUIRED");
  }
  await shot("connect");
  await options.locator("#use-local").click();
  await options.locator("body.direct #host-state.connected, #local-error:not([hidden])").first().waitFor();
  if (await options.locator("#local-error").isVisible()) throw Error(await options.locator("#local-error").innerText());
  const active = await state();
  assert(active.ok && active.result.direct && !active.result.settings.hasApiKey);
  assert.equal(active.result.settings.customBaseUrl,loopbackBase(port));
  assert(await options.locator("#api-key").isHidden());
  assert(await options.locator(".provider-tabs").isHidden());
  await shot("connected");
  // A draft belongs to the connection where it was entered. Simulate a
  // second settings tab changing the route while the draft is open.
  await options.locator("#custom-model").fill("unfinished-local-edit");
  await options.locator("#connection-switch").click();
  await options.locator("#host-error").filter({ hasText: "撤销" }).waitFor();
  assert(await options.locator("#local-dialog").isHidden());
  assert.equal(await options.locator("#custom-model").inputValue(), "unfinished-local-edit");
  await options.locator("#discard").click();
  assert.equal(await options.locator("#custom-model").inputValue(), model);
  const direct = (command: Record<string,unknown>,same = true) => options.evaluate(({command,same})=>
    chrome.runtime.sendMessage({type:"host.request",command,direct:same}),{command,same});
  assert(!(await direct({type:"settings.language",targetLanguage:"es"},false)).ok);
  assert(!(await direct({type:"auth.login"})).ok);
  assert(!(await direct({type:"settings.save",settings:{...active.result.settings,apiKey:"never-store-this"}})).ok);
  assert(!(await direct({type:"settings.save",settings:{...active.result.settings,customBaseUrl:"https://example.invalid/v1"}})).ok);
  assert(!(await direct({type:"settings.save",settings:{...active.result.settings,customBaseUrl:loopbackBase(port===5000?5001:5000)}})).ok);
  assert((await direct({type:"settings.language",targetLanguage:"de"})).ok);
  assert((await direct({type:"settings.language",targetLanguage:"zh-CN"})).ok);
  await options.reload();
  await options.locator("body.direct #host-state.connected").waitFor();
  const saved=JSON.stringify(await options.evaluate(key=>chrome.storage.local.get(key),LOCAL_ROUTE));
  assert(!/never-store-this|apiKey|customBaseUrl/.test(saved));
  assert.equal(requests.length,0);
  const web=await ctx.newPage();
  await web.route("https://folio.test/**",req=>req.fulfill({contentType:"text/html",
    body:"<!doctype html><article><p>The old lighthouse on the north shore came into view.</p></article>"}));
  await web.goto("https://folio.test/shore");
  await web.bringToFront();
  await popup.reload();
  await popup.waitForFunction(()=>document.querySelector("#connection-summary")?.textContent?.includes("本机直连"));
  await popup.locator("#start").evaluate((el:HTMLElement)=>el.click());
  const translation=web.locator(".folio-translation:not([aria-busy])");
  await translation.waitFor({timeout:30_000});
  const result=await translation.innerText();
  assert.match(result,/\p{Script=Han}/u);
  await web.screenshot({path:resolve(dir,"page.png"),scale:"css"});
  if (external && process.env.FOLIO_TEST_EQUATION_FILE) {
    const files = process.env.FOLIO_TEST_EQUATION_FILE.split(delimiter);
    const errors: unknown[] = [];
    for (const [i,path] of files.entries()) {
      const out = files.length === 1 ? dir : resolve(dir,"file-"+(i+1));
      await mkdir(out,{recursive:true});
      try { await checkMathExport(ctx, route, out, path); }
      catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors,"Incomplete Markdown export checks");
  }
  if (external && process.env.FOLIO_TEST_EQUATIONS === "1") await checkLocalEquations(ctx,route,dir);
  if (external && process.env.FOLIO_TEST_SUGGESTION === "1") {
    const reviews = await checkLocalSuggestion(ctx, route, dir);
    await writeFile(resolve(dir,"review.json"), JSON.stringify(reviews,null,2));
  }
  let pending;
  if (!external) {
    assert.equal(requests.length,1);
    redirect=true;
    assert(!(await direct({type:"connection.test"})).ok);
    assert(!requests.includes("redirected"));
    redirect=false;
    const started = new Promise<void>(resolve=>{hold=resolve;});
    pending=direct({type:"connection.test"});
    await started;
  }
  const draft=await ctx.newPage();
  await draft.goto(route+"options.html#connection-settings");
  await draft.locator("body.direct #host-state.connected").waitFor();
  await draft.locator("#custom-model").fill("unfinished-in-another-tab");
  const clean=await ctx.newPage();
  await clean.goto(route+"options.html#connection-settings");
  await clean.locator("body.direct #host-state.connected").waitFor();
  await options.bringToFront();
  await options.locator("#connection-switch").click();
  await options.locator("#use-host").click();
  await options.locator(noHost ? "#host-state.offline" : "body:not(.direct) #host-state.connected").waitFor();
  release?.();
  if (pending) assert(!(await pending).ok);
  const after=await state();
  assert.equal(after.ok,!noHost);
  if (!noHost) assert.deepEqual(after.result,before.result);
  assert(!(await direct({type:"settings.language",targetLanguage:"de"})).ok);
  const switchedState = noHost ? "body:not(.direct) #host-state.offline" : "body:not(.direct) #host-state.connected";
  await clean.bringToFront();
  await clean.locator(switchedState).waitFor({ timeout: 3000 });
  await draft.bringToFront();
  await draft.locator("#host-error").filter({ hasText: "连接已切换" }).waitFor({ timeout: 3000 });
  assert.equal(await draft.locator("#custom-model").inputValue(), "unfinished-in-another-tab");
  await draft.locator("#save").click();
  assert.equal(await draft.locator("#custom-model").inputValue(), "unfinished-in-another-tab");
  assert(await draft.locator("#discard").isVisible());
  await draft.locator("#discard").click();
  await draft.locator(switchedState).waitFor({ timeout: 3000 });
  if (!noHost) assert.deepEqual((await state()).result,before.result);
  await options.bringToFront();
  await options.locator(noHost?"#local-start":"#connection-switch").click();
  assert.equal(await options.locator("#local-model").inputValue(),model);
  assert.equal(await options.locator("#local-port").inputValue(),String(port));
  await options.locator("#use-local").click();
  await options.locator("body.direct #host-state.connected").waitFor();
  await clean.bringToFront();
  await clean.locator("body.direct #host-state.connected").waitFor({ timeout: 3000 });
  assert.equal(await clean.locator("#custom-model").inputValue(),model);
  const report={browser:ctx.browser()?.version(),worker:new URL(worker.url()).host,model,actualModel:!!external,
    noHost,grantLoopback,result,sidecarUnchanged:!noHost,fixtureRequests:requests.length,routeRefresh:true};
  await writeFile(resolve(dir,"report.json"),JSON.stringify(report,null,2));
  console.log("PASS loopback",report);
} catch (error) {
  for (const [index,p] of ctx.pages().entries()) if (p.url().includes("options.html")) {
    await p.screenshot({path:resolve(dir,"failure-"+index+".png"),scale:"css"}).catch(()=>{});
  }
  throw error;
} finally {
  release?.();
  await ctx.close();
  server.closeAllConnections();
  server.close();
  await rm(root,{recursive:true,force:true});
}
