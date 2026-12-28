/** Browser → Native Messaging → installed Host → loopback SSE. Never use the user's registration. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import type { BrowserContext } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { captureToolbar } from "./installed-popup.js";

const toolbar = process.env.FOLIO_TOOLBAR === "dark" ? "dark" : "light";
let unavailable = false;
const responses: { status: number; at: number }[] = [];
let transient = 0;
const recoveryText = "The afternoon boat crosses the bay before sunset.";
const external = process.env.FOLIO_LOCAL_MODEL_URL;
if (external) assert(/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(external), "Use a loopback URL ending in /v1");
const model = external ? process.env.FOLIO_LOCAL_MODEL || "default_model" : "fixture";
const text = "The first ferry leaves the pier at seven every morning.";
let release!: () => void;
const gate = new Promise<void>(resolve => { release = resolve; });
const prompts: string[] = [];
const server = createServer(async (req, res) => {
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  prompts.push(body);
  await gate;
  const status = unavailable ? 401 : transient > 0 ? 503 : 200;
  responses.push({status, at: Date.now()});
  if (status === 503) {
    transient--;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Service temporarily unavailable" } }));
    return;
  }
  if (unavailable) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid fixture key" } }));
    return;
  }
  const content = body.includes(recoveryText) ? "午后的船在日落前驶过海湾。" : "头班渡船每天早上七点离开码头。";
  const delta = { choices: [{ delta: { content }, finish_reason: "stop" }] };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
});
await mkdir("test-results", { recursive: true });
const root = await mkdtemp(resolve(tmpdir(), "folio-installed-"));
let browser: BrowserContext | undefined;
try {
  let endpoint = external;
  if (!endpoint) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    endpoint = `http://127.0.0.1:${address.port}/v1`;
  }
  browser = await launchInstalled(root, process.env.FOLIO_TEST_DIST ?? "dist", undefined, undefined, { toolbar });
  browser.setDefaultTimeout(20_000);
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  assert.equal(new URL(worker.url()).host, EXTENSION_ID);
  const options = await browser.newPage();
  await options.goto(new URL("options.html#connection-settings", worker.url()).href);
  await options.locator("#host-state.connected").waitFor();
  await options.locator("label").filter({ has: options.locator("[name=provider][value=custom]") }).click();
  await options.locator("#custom-base-url").fill(endpoint);
  await options.locator("#custom-model").fill(model);
  await options.locator("a[href='#reading-settings']").click();
  await options.locator("#term-raw-toggle").click();
  await options.locator("#glossary").fill("ferry = 渡船\nmuseum = 博物馆");
  await options.locator("#save").click();
  await options.locator("#notice").filter({ hasText: "已保存" }).waitFor();
  // A narrow change from another UI must survive a full save with an
  // unrelated glossary draft open. Exercise the actual installed Host.
  await options.locator("#glossary").fill("ferry = 渡船\nmuseum = 博物馆\nlake = 湖");
  const changeTarget = (targetLanguage: string) => options.evaluate(targetLanguage =>
    chrome.runtime.sendMessage({ type: "host.request", command: { type: "settings.language", targetLanguage } }), targetLanguage);
  const before = await changeTarget("de");
  assert(before.ok && before.result.settings.targetLanguage === "de");
  assert(!("apiKey" in before.result.settings));
  const other = await browser.newPage();
  await other.goto(options.url().split("options.html")[0]+"popup.html");
  const changeModel = (name: string, revision: string) => other.evaluate(({model,revision})=>
    chrome.runtime.sendMessage({type:"host.request", command:{type:"settings.model",provider:"custom",model,revision}}),
    {model:name,revision});
  const switched = await changeModel("another-local-model",before.result.settingsRevision);
  assert(switched.ok);
  await options.bringToFront();
  await options.locator("#save").click();
  await options.waitForFunction(() => document.querySelector<HTMLSelectElement>("#target-language")!.value === "de");
  const restored = await changeTarget("zh-CN");
  assert(restored.ok && restored.result.settings.customModel === "another-local-model");
  const original = await changeModel(model,restored.result.settingsRevision);
  assert(original.ok && original.result.settings.customModel === model);
  await other.close();
  assert(restored.result.settings.glossary.includes("lake=湖"));
  assert.equal(prompts.length, 0);
  const web = await browser.newPage();
  await web.route("https://folio.test/**", route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html lang=en><article><p>${text}</p></article></html>` }));
  await web.goto("https://folio.test/article");
  // The toolbar follows the headless desktop, independent of the tab's DPR.
  const screen = await browser.newCDPSession(web);
  const { screenInfos } = await screen.send("Emulation.getScreenInfos");
  await screen.send("Emulation.updateScreen", {
    screenId: screenInfos[0].id, width: 2880, height: 1800, devicePixelRatio: 2,
  });
  await screen.detach();
  await web.bringToFront();
  await worker.evaluate(() => chrome.action.openPopup());
  // Inspect the actual toolbar view, whose initial layout differs from popup.html in a tab.
  await options.waitForFunction(() => {
    const view = chrome.extension.getViews({ type: "popup" })[0];
    return view?.document.querySelector("#start")?.textContent === "翻译此页" &&
      view.document.querySelector("#connection-summary")?.textContent?.includes("API");
  }, undefined, { polling: 50 });
  const click = (id: string) => options.evaluate(id => {
    chrome.extension.getViews({ type: "popup" })[0].document.querySelector<HTMLElement>(id)!.click();
  }, id);
  const waitFor = (selector: string) => options.waitForFunction(selector =>
    !!chrome.extension.getViews({ type: "popup" })[0]?.document.querySelector(selector), selector, { polling: 50 });
  const size = await captureToolbar(browser, options, "ready");
  assert.equal(size.scale, 2, "Expected a 2x toolbar capture");
  assert.equal(size.dark, toolbar === "dark");
  const states: Record<string, typeof size> = {};
  if (!external) {
    await click("#model-trigger");
    await waitFor("#model-dialog[open]");
    states.model = await captureToolbar(browser, options, "model");
    await click("#model-close");
  }
  await click("#start");
  if (!external) {
    await waitFor("#start[data-action=stop]");
    states.progress = await captureToolbar(browser, options, "progress");
    release();
  }
  const translation = web.locator(".folio-translation:not([aria-busy])");
  await translation.waitFor();
  const result = await translation.innerText();
  assert(/\p{Script=Han}/u.test(result));
  if (!external) {
    assert.equal(prompts.length, 1);
    await waitFor("#start[data-action=restore]");
    states.done = await captureToolbar(browser, options, "done");
    await click("#translation-only");
    await web.locator(".folio-translation[data-folio-single]").waitFor();
    assert(!(await web.locator("article").innerText()).includes(text));
    await options.waitForFunction(() => {
      const popup = chrome.extension.getViews({ type: "popup" })[0].document;
      return popup.querySelector("#translation-only:checked") &&
        !popup.querySelector(".segments")!.getAnimations({ subtree: true }).length;
    });
    states.only = await captureToolbar(browser, options, "only");
    await click("#bilingual");
    await web.waitForFunction(source => document.body.innerText.includes(source), text);
    assert.equal(await translation.innerText(), result);
    assert.equal(prompts.length, 1, "Switching display modes must reuse the translation");
    await click("#start");
    await translation.waitFor({ state: "detached" });
    await waitFor("#start[data-action=start]");
    states.restored = await captureToolbar(browser, options, "restored");
    // Run the unmodified extension through the full Native Messaging path.
    // Fail twice, then recover without any additional click or status bubble.
    await web.locator("article p").evaluate((p, line) => { p.textContent = line; }, recoveryText);
    transient = 2;
    await options.evaluate(() => {
      const view = chrome.extension.getViews({ type: "popup" })[0];
      const messages: string[] = [];
      Object.assign(view, { observedMessages: messages });
      new MutationObserver(() => messages.push(view.document.body.innerText))
        .observe(view.document.body, { subtree:true, childList:true, attributes:true, characterData:true });
    });
    await click("#start");
    await waitFor("#start[data-action=stop]");
    await options.waitForTimeout(650);
    states.automatic = await captureToolbar(browser, options, "automatic");
    await translation.waitFor();
    assert.equal(await translation.innerText(), "午后的船在日落前驶过海湾。");
    await waitFor("#start[data-action=restore]");
    const messages = await options.evaluate(() =>
      (chrome.extension.getViews({ type: "popup" })[0] as Window & {observedMessages:string[]}).observedMessages);
    assert(messages.length);
    assert.doesNotMatch(messages.join("\n"), /重试|失败|暂时不可用|\d+\s*段|\d+\s*\/\s*\d+/u);
    assert.deepEqual(responses.map(r => r.status), [200,503,503,200]);
    assert(prompts.slice(1).every(prompt => prompt.includes(recoveryText) && !prompt.includes(text)));
    assert(await web.locator('[data-folio-ui="floating"] .panel').isHidden());
    await click("#start");
    await translation.waitFor({ state: "detached" });
    await waitFor("#start[data-action=start]");
    // A new paragraph avoids reusing the previous translation. Exercise
    // the real error state and verify that provider internals stay hidden.
    unavailable = true;
    await web.locator("article p").evaluate(el => { el.textContent = "The next crossing leaves at noon."; });
    await click("#start");
    await waitFor("#status-message.problem:not([hidden]), #error:not([hidden])");
    await options.waitForFunction(() => {
      const view = chrome.extension.getViews({ type: "popup" })[0];
      return view.document.querySelector<HTMLElement>("#start")!.dataset.action !== "stop";
    }, undefined, { polling: 50 });
    states.failure = await captureToolbar(browser, options, "failure");
    const body = await options.evaluate(() => chrome.extension.getViews({ type: "popup" })[0].document.body.innerText);
    assert(!body.includes("Invalid fixture key"));
    assert(body.includes("认证未通过") && body.includes("检查连接") && body.includes("取消"));
    assert.deepEqual(responses.map(r => r.status), [200,503,503,200,401]);
    assert.equal(prompts.length, 5);
    assert(prompts[0].includes(text) && prompts[0].includes("渡船") && !prompts[0].includes("博物馆"));
  }
  const report = { browser: browser.browser()?.version(), toolbar, model, localInference: !!external, size, states, text, result, responses };
  await writeFile("test-results/installed.json", JSON.stringify(report, null, 2));
  console.log("PASS actual toolbar, scoped manifest, installed Host and loopback translation", report);
} finally {
  release();
  await browser?.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
