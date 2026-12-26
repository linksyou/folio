/** Completely isolated MV3 test. Source and video are synthetic. Never starts a real account or host. */
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "esbuild";
import { verifyLongPdf } from "./test-pdf.js";
import { checkOpenMedia } from "./check-open-media.js";
import { checkFiles } from "./check-files.js";
import { checkSettings } from "./check-settings.js";
import { checkPlayer } from "./check-player.js";
import { done, eventually, fits, output, pass, snap } from "./reading-checks.js";
import { article, dict, html, movie, serveClip } from "../tests/fixtures/reading.js";
import { checkRecent, checkSwitchSafety } from "./check-recent.js";
import { exerciseShelf } from "./test-shelf.js";
import { exerciseQuick } from "./quick-interactions.js";

await mkdir(output, { recursive: true });
const fixture = await build({ entryPoints: ["tests/browser/native-fixture.ts"], bundle: true,
  format: "iife", globalName: "FolioFixture", write: false });

async function exercise(path: string, before = false) {
  const temp = await mkdtemp(resolve("test-results/reading-run-"));
  const extension = resolve(temp, "extension");
  await cp(path, extension, { recursive: true });
  const manifestPath = resolve(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert(!manifest.host_permissions);
  manifest.host_permissions = ["https://folio.test/*", "https://github.com/*", "https://www.youtube.com/*"];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const ctx = await chromium.launchPersistentContext(resolve(temp, "profile"), {
    channel: process.env.FOLIO_BROWSER_CHANNEL || "chromium", executablePath: process.env.FOLIO_BROWSER_EXECUTABLE,
    headless: true, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, colorScheme: "light",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  ctx.setDefaultTimeout(7000);
  const errors: string[] = [];
  ctx.on("page", p => p.on("pageerror", e => errors.push(e.message)));
  ctx.on("request", r => { if (r.url().includes("keep-local")) errors.push("unexpected external content"); });
  try {
    const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
    await worker.evaluate(fixture.outputFiles[0].text + "\nFolioFixture.installNativeFixture();");
    if (before) await worker.evaluate(() => nativeFixture.status.protocolVersion = 1);
    await worker.evaluate(dictionary => {
      nativeFixture.mode = "ok";
      nativeFixture.status.capabilities = ["adaptive-queue","model","language","context"];
      nativeFixture.dictionary = dictionary;
      nativeFixture.status.settings.customModel = "local-reader";
      nativeFixture.status.settings.customBaseUrl = "http://127.0.0.1:8080/v1";
    }, dict);
    const id = new URL(worker.url()).host;
    const base = `chrome-extension://${id}/`;
    if (!before && process.env.FOLIO_REAL_PDF) {
      const reader = await ctx.newPage();
      await reader.goto(base + "reader.html");
      await verifyLongPdf(reader, process.env.FOLIO_REAL_PDF, snap);
      assert.deepEqual(errors, []);
      pass("real paper · mixed columns, interaction and small screen");
      return;
    }
    if (!before && process.env.FOLIO_RECENT_ONLY === "1") {
      const reader = await ctx.newPage();
      await reader.goto(base + "reader.html");
      await checkRecent(reader);
      assert.deepEqual(errors, []);
      assert.equal(await worker.evaluate(() => nativeFixture.calls.length), 0);
      await checkSwitchSafety(reader);
      assert.equal(await worker.evaluate(() => nativeFixture.calls.length), 1);
      assert.deepEqual(errors, []);
      return;
    }
    if (!before && process.env.FOLIO_SHELF_ONLY === "1") {
      const reader = await ctx.newPage();
      await reader.goto(base + "reader.html");
      await exerciseShelf({reader, worker, pass, snap});
      assert.deepEqual(errors, []);
      return;
    }
    const web = await ctx.newPage();
    const clip = await readFile("tests/fixtures/lake.webm");
    await ctx.route(/^https:\/\/(folio\.test|github\.com|www\.youtube\.com)\//u, route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/lake.webm") {
        return serveClip(route, clip);
      }
      return route.fulfill({ contentType: "text/html", body: html(path === "/movie" || path === "/watch" ? movie : article) });
    });
    await web.goto("https://github.com/folio/story");
    const popup = await ctx.newPage();
    const open = async () => {
      await web.bringToFront();
      await popup.goto(base + "popup.html");
      await web.bringToFront();
      await popup.waitForFunction(() => document.querySelector("#connection-summary")?.textContent?.includes("local-reader"));
    };
    const calls = () => worker.evaluate(() => nativeFixture.calls);
    const click = (selector: string) => popup.locator(selector).evaluate((el: HTMLElement) => el.click());
    await open();
    const panel = popup.locator(".panel");
    await panel.screenshot({ path: snap(before ? "before-popup" : "popup") });
    if (!before && process.env.FOLIO_PLAYER_ONLY === "1") {
      await checkPlayer({web, popup, worker, calls, click, open});
      assert.deepEqual(errors, []);
      return;
    }
    if (!before && process.env.FOLIO_QUICK_ONLY === "1") {
      await exerciseQuick({web, popup, worker, open, snap, eventually, pass});
      assert.deepEqual(errors, []);
      return;
    }
    const settings = await ctx.newPage();
    await settings.goto(base + "options.html");
    await settings.locator("#custom-section").waitFor();
    await settings.screenshot({ path: snap(before ? "before-settings" : "settings") });
    if (before) return;
    await checkSettings(settings, worker, calls);
    if (process.env.FOLIO_SETTINGS_ONLY === "1") {
      assert.deepEqual(errors, []);
      return;
    }
    await open();
    await popup.emulateMedia({ colorScheme: "dark" });
    await panel.screenshot({ path: snap("popup-dark") });
    await popup.emulateMedia({ colorScheme: "light" });
    // Observe only real extension ports. A 750ms poll must not be the
    // mechanism that completes this transition.
    await popup.evaluate(() => {
      const connect = chrome.tabs.connect.bind(chrome.tabs);
      chrome.tabs.connect = (tab, options) => {
        const port = connect(tab, options);
        document.documentElement.dataset.connected = "true";
        port.onDisconnect.addListener(() => document.documentElement.dataset.off = chrome.runtime.lastError?.message ?? "off");
        port.onMessage.addListener(state => {
          if (state?.status) document.documentElement.dataset.history = (document.documentElement.dataset.history ?? "") + String(state.status) + ",";
          if (state?.status) document.documentElement.dataset.feedStatus = state.status;
        });
        return port;
      };
    });
    // The port must deliver "running" before the fixture can finish. This also
    // works on a loaded machine where a scheduled animation frame may be late.
    await worker.evaluate(() => nativeFixture.holdPage = true);
    await click("#start");
    await popup.waitForFunction(() => document.documentElement.dataset.feedStatus === "running").catch(async e => {
      console.error("live",await popup.evaluate(() => ({...document.documentElement.dataset})), errors);
      throw e;
    });
    await panel.screenshot({ path: snap("popup-progress") });
    await worker.evaluate(() => {
      nativeFixture.holdPage = false;
      nativeFixture.pendingPage.splice(0).forEach(done => done());
    });
    await web.locator(".folio-translation").first().waitFor();
    await popup.waitForFunction(() => document.documentElement.dataset.feedStatus === "completed");
    assert.match(await popup.evaluate(() => document.documentElement.dataset.history!), /running,.*completed,/);
    await worker.evaluate(() => nativeFixture.delay = 30);
    await popup.waitForFunction(() => document.querySelector("#start")?.textContent === "恢复原文");
    assert.equal(await web.locator(".folio-translation").count(), 5);
    assert.equal(await web.locator("pre").innerText(), 'const sunrise = "06:14";');
    await web.screenshot({ path: snap("article") });
    const total = (await calls()).length;
    assert.equal(total, 5);
    await click("#bilingual");
    assert.equal(await popup.locator("#bilingual").isChecked(), true);
    await click("#translation-only");
    await web.waitForFunction(() => !document.body.innerText.includes("We reached the lake"));
    await click("#translation-only");
    assert.equal(await popup.locator("#translation-only").isChecked(), true);
    await popup.locator("#translation-only").focus();
    await popup.keyboard.press("ArrowLeft");
    await web.waitForFunction(() => document.body.innerText.includes("We reached the lake"));
    assert.equal((await calls()).length, total);
    await click("#more summary");
    await popup.locator("#metrics").waitFor();
    assert(await popup.locator("#stop").isVisible(), "stop continuing translation inside page details");
    assert.match(await popup.locator("#metrics").innerText(), /点击到首段 \d+.*到首屏 \d+/u);
    await panel.screenshot({ path: snap("metrics") });
    assert((await panel.boundingBox())!.height <= 600, "expanded popup should fit the toolbar");
    await click("#more summary");
    const lang = popup.locator("#target-language");
    const choose = async (value: string) => {
      await lang.evaluate((el: HTMLSelectElement, v) => {
        el.value = v;
        el.dispatchEvent(new Event("change"));
      }, value);
      await popup.waitForFunction(() => !document.querySelector<HTMLSelectElement>("#target-language")!.disabled);
    };
    assert.equal(await lang.locator("option").count(), 8);
    await choose("ja");
    assert.equal(await lang.inputValue(), "ja");
    assert.equal(await popup.locator("#start").textContent(), "重新翻译");
    assert.match(await popup.locator("#language-notice").innerText(), /当前译文.*简体中文/);
    assert.equal(await worker.evaluate(() => nativeFixture.status.settings.glossary), "ferry=渡船\npier=栈桥");
    assert.equal((await calls()).length, total);
    await panel.screenshot({ path: snap("popup-language") });
    await open();
    assert.equal(await lang.inputValue(), "ja");
    await choose("zh-CN");
    await popup.waitForFunction(() => document.querySelector("#start")?.textContent === "恢复原文");
    assert.equal((await calls()).length, total);
    pass("popup · progress port, persistent target language, no generation on change");
    await click("#start");
    await web.locator(".folio-translation").first().waitFor({ state: "detached" });
    pass("popup · live page, repeated choice and arrow key without requests, diagnostics, restore");
    const readerEvent = ctx.waitForEvent("page");
    await click("#open-reader");
    const reader = await readerEvent;
    await reader.waitForURL(base + "reader.html");
    await fits(reader, 390, 844, "dark", "welcome-dark-mobile");
    await fits(reader, 1280, 900, "light", "welcome");
    await checkOpenMedia(reader, calls);
    await checkFiles(reader, worker, calls);
    await reader.close();
    await checkPlayer({ web, popup, worker, calls, click, open });
    const forged = await popup.evaluate(async () => new Promise<boolean>(resolve => {
      const port = chrome.runtime.connect({ name: "folio:file" });
      port.onMessage.addListener(() => resolve(true));
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError; resolve(false); });
    }));
    assert.equal(forged, false);
    pass("file port rejects unrelated extension page");
    await exerciseQuick({web, popup, worker, open, snap, eventually, pass});
    assert.deepEqual(errors, []);
    await writeFile(resolve(output, "results.json"), JSON.stringify({ browser: ctx.browser()?.version(), done, errors,
      scope: "Temporary installed extension, fixture grants, locally generated media, synthetic native port." }, null, 2));
  } catch (error) {
    for (const p of ctx.pages()) {
      console.error(p.url(), (await p.locator("body").innerText({timeout:300}).catch(()=>"")).slice(0,360));
      await p.screenshot({ path: snap("debug-" + ctx.pages().indexOf(p)), timeout: 1200 }).catch(() => {});
    }
    console.error(errors);
    throw error;
  } finally {
    await ctx.close();
    await rm(temp, { recursive: true, force: true });
  }
}
if (process.env.FOLIO_TEST_BASE_EXTENSION) await exercise(process.env.FOLIO_TEST_BASE_EXTENSION, true);
await exercise("dist/extension");
