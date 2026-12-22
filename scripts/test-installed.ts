/** Browser → Native Messaging → installed Host → loopback SSE. Never use the user's registration. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import type { BrowserContext } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";

const external = process.env.FOLIO_LOCAL_MODEL_URL;
if (external) assert(/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(external), "Use a loopback URL ending in /v1");
const model = external ? process.env.FOLIO_LOCAL_MODEL || "default_model" : "fixture";
const text = "The first ferry leaves the pier at seven every morning.";
const prompts: string[] = [];
const server = createServer(async (req, res) => {
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  prompts.push(body);
  const delta = { choices: [{ delta: { content: "头班渡船每天早上七点离开码头。" }, finish_reason: "stop" }] };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
});
await mkdir("test-results", { recursive: true });
const root = await mkdtemp(resolve("test-results/installed-"));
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
  browser = await launchInstalled(root, "dist");
  browser.setDefaultTimeout(20_000);
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  assert.equal(new URL(worker.url()).host, EXTENSION_ID);
  const options = await browser.newPage();
  await options.goto(new URL("options.html#connection-settings", worker.url()).href);
  await options.locator("#host-state.connected").waitFor();
  await options.locator("label").filter({ has: options.locator("[name=provider][value=custom]") }).click();
  await options.locator("#custom-base-url").fill(endpoint);
  await options.locator("#custom-model").fill(model);
  await options.locator("#glossary").fill("ferry = 渡船\nmuseum = 博物馆");
  await options.locator("#save").click();
  await options.locator("#notice").filter({ hasText: "已保存" }).waitFor();
  const web = await browser.newPage();
  await web.route("https://folio.test/**", route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html lang=en><article><p>${text}</p></article></html>` }));
  await web.goto("https://folio.test/article");
  await web.bringToFront();
  await worker.evaluate(() => chrome.action.openPopup());
  // Inspect the actual toolbar view, whose initial layout differs from popup.html in a tab.
  await options.waitForFunction(() => {
    const view = chrome.extension.getViews({ type: "popup" })[0];
    return view?.document.querySelector("#start")?.textContent === "翻译正文" &&
      view.document.querySelector("#connection-summary")?.textContent?.includes("API");
  }, undefined, { polling: 50 });
  const size = await options.evaluate(async () => {
    const view = chrome.extension.getViews({ type: "popup" })[0];
    await view.document.fonts.ready;
    const { scrollWidth, scrollHeight } = view.document.body;
    return { width: view.innerWidth, height: view.innerHeight, scrollWidth, scrollHeight };
  });
  assert(size.width >= 320 && size.width >= size.scrollWidth && size.height >= size.scrollHeight && size.height <= 600,
    "Toolbar clipped: " + JSON.stringify(size));
  await options.evaluate(() => {
    const view = chrome.extension.getViews({ type: "popup" })[0];
    view.document.querySelector<HTMLButtonElement>("#start")!.click();
  });
  const translation = web.locator(".folio-translation:not([aria-busy])");
  await translation.waitFor();
  const result = await translation.innerText();
  assert(/\p{Script=Han}/u.test(result));
  if (!external) {
    assert.equal(prompts.length, 1);
    assert(prompts[0].includes(text) && prompts[0].includes("渡船") && !prompts[0].includes("博物馆"));
  }
  const report = { browser: browser.browser()?.version(), model, localInference: !!external, size, text, result };
  await writeFile("test-results/installed.json", JSON.stringify(report, null, 2));
  console.log("PASS actual toolbar, scoped manifest, installed Host and loopback translation", report);
} finally {
  await browser?.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
