/** Reuse a single disposable profile across real extension and host upgrades.
 * Set FOLIO_UPGRADE_BASE to the dist directory built from the 0.2.0 source.
 * FOLIO_UPGRADE_PREVIOUS optionally exercises the move from an earlier protocol-3 build. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import type { HostCommand, HostStatus, SaveSettings } from "../src/shared/protocol.js";
import { launchInstalled } from "./isolated-host.js";

const baseline = process.env.FOLIO_UPGRADE_BASE;
assert(baseline, "Build 0.2.0 at commit 3db4bee and set FOLIO_UPGRADE_BASE to its dist directory");
const current = process.env.FOLIO_TEST_DIST ?? "dist";
const { version: currentVersion } = JSON.parse(await readFile("package.json", "utf8"));
const origin = "https://folio.test";
const appearance = { preset: "underline", fontScale: 1.1, textColor: "#723856" };
const dummy = "temporary-upgrade-fixture";
const root = await mkdtemp(resolve(tmpdir(), "folio-upgrade-"));
const steps: object[] = [];
const sample = "Die kleine Fähre fährt morgens ab.";
const requests: boolean[] = [];
const fixture = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push(req.headers.authorization === "Bearer " + dummy && body.includes("little ferry"));
  const event = { choices: [{delta: { content: sample }, finish_reason:"stop"}] };
  res.writeHead(200, { "Content-Type":"text/event-stream" });
  res.end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
});

async function host(view: Page, command: HostCommand): Promise<HostStatus> {
  const reply = await view.evaluate(command =>
    chrome.runtime.sendMessage({ type: "host.request", command }), command);
  assert(reply.ok, JSON.stringify(reply.error?.code));
  assert(!JSON.stringify(reply).includes(dummy), "Host settings must not expose the key");
  return reply.result;
}

async function check(dist: string, version: string, settings: SaveSettings, protocol: 2 | 3) {
  const extPath = resolve(dist, "extension/manifest.json");
  assert.equal(JSON.parse(await readFile(extPath, "utf8")).version, version);
  const browser = await launchInstalled(root, dist, [origin]);
  try {
    browser.setDefaultTimeout(15000);
    const url = `chrome-extension://${EXTENSION_ID}/options.html`;
    if (steps.length) {
      // Exercise the same reload action as installing from an unpacked
      // directory. This is the disposable profile, isolated from other hosts.
      const manager = await browser.newPage();
      await manager.goto("chrome://extensions/");
      const dev = manager.locator("#devMode");
      if (!await dev.evaluate(e => e.matches("[aria-pressed=true]") || ("checked" in e && e.checked))) await dev.click();
      const entry = manager.locator(`extensions-item[id="${EXTENSION_ID}"]`);
      await entry.locator("#dev-reload-button").click();
      await manager.locator("cr-toast[open]").first().waitFor();
      await manager.close();
    }
    const view = await browser.newPage();
    await view.goto(url);
    assert.equal(await view.evaluate(() => chrome.runtime.getManifest().version), version);
    const first = !steps.length;
    if (first) {
      await host(view, { type: "settings.save", settings: { ...settings, apiKey: dummy } });
      await view.evaluate(value => chrome.storage.local.set({ translationAppearance: value }), appearance);
      await view.reload();
    }
    console.log("Checking",version,"with protocol",protocol);
    const before = await host(view, { type: "status" });
    assert.equal(before.protocolVersion, protocol);
    for (const key of ["provider", "customBaseUrl", "customModel", "targetLanguage", "glossary", "displayMode"] as const) {
      assert.equal(before.settings[key], settings[key], key);
    }
    assert.equal(before.settings.hasApiKey, true);
    assert.deepEqual(await view.evaluate(async () =>
      (await chrome.storage.local.get("translationAppearance")).translationAppearance), appearance);
    await view.waitForFunction(model => document.querySelector<HTMLInputElement>("#custom-model")?.value === model, settings.customModel);
    if (version !== "0.2.0") {
      await view.waitForFunction(() => document.querySelector('[data-preset="underline"]')?.getAttribute("aria-pressed") === "true");
    }

    // Set a real per-site grant from the old extension. No document to translate.
    const site = await browser.newPage();
    await site.route(origin + "/**", route => route.fulfill({ contentType:"text/html",
      body: route.request().url() === origin + "/" ? "<!doctype html><body></body>"
        : '<!doctype html><html lang="en"><article><p>The little ferry leaves in the morning.</p></article></html>',
    }));
    await site.goto(origin + "/");
    await site.bringToFront();
    if (first) {
      const enabled = await view.evaluate(origin =>
        chrome.runtime.sendMessage({ type: "site.set", origin, enabled: true }), origin);
      assert(enabled.ok, enabled.error?.code);
    }
    const status = await view.evaluate(() => chrome.runtime.sendMessage({ type: "site.status" }));
    assert(status.ok && status.result.enabled && status.result.origin === origin, JSON.stringify(status));
    await view.waitForFunction(async origin => (await chrome.scripting.getRegisteredContentScripts())
      .some(script => script.matches?.includes(origin + "/*")), origin);
    assert.equal(requests.length, steps.length, "Reading settings must not start inference");
    await site.goto(origin + "/example-" + steps.length);
    await site.waitForFunction(text => document.querySelector(".folio-translation")?.textContent?.trim() === text, sample);
    assert.equal(requests.length, steps.length + 1);
    assert.equal(requests.at(-1), true, "Only the fixture server should receive the expected dummy key and text");
    steps.push({ version, protocol, browser: browser.browser()?.version(), glossary: true, language: before.settings.targetLanguage,
      model: before.settings.customModel, appearance: true, keyPresent: true, automaticSite: true, translated: true });
  } finally {
    await browser.close();
  }
}

try {
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  assert(address && typeof address !== "string");
  const settings: SaveSettings = { provider: "custom", customBaseUrl: `http://127.0.0.1:${address.port}/v1`,
    customModel: "previous-local-model", chatgptModel: "", targetLanguage: "de",
    glossary: "violet=Veilchen", displayMode: "translation-only" };
  const mixed = resolve(root, "partial-upgrade");
  for (const [from, dir] of [[current, "extension"], [baseline, "host"]]) {
    await cp(resolve(from, dir), resolve(mixed, dir), { recursive:true });
  }
  await check(baseline, "0.2.0", settings, 2);
  await check(mixed, currentVersion, settings, 2);
  await check(current, currentVersion, settings, 3);
  await check(baseline, "0.2.0", settings, 2);
  await check(current, currentVersion, settings, 3);
  const previous = process.env.FOLIO_UPGRADE_PREVIOUS;
  if (previous) {
    const { version } = JSON.parse(await readFile(resolve(previous, "extension/manifest.json"), "utf8"));
    assert.match(version, /^0\.(?:3\.\d+|4\.[0-4])$/);
    assert.notEqual(version, currentVersion);
    await check(previous, version, settings, 3);
    await check(current, currentVersion, settings, 3);
  }
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/upgrade.json", JSON.stringify({ steps, fixtureRequests:requests.length }, null, 2));
  console.log("PASS partial upgrade, matching upgrade, revert, upgrade. Each translated a page using the local fixture.");
} finally {
  fixture.close();
  await rm(root, { recursive: true, force: true });
}
