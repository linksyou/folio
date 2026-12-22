/** Completely isolated MV3 test. Source and video are synthetic. Never starts a real account or host. */
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";
import { build } from "esbuild";
import { PROTOCOL_VERSION } from "../src/shared/protocol.js";
import { article, dialogue, dict, docx, epub, html, markdown, movie, serveClip, story, vtt } from "../tests/fixtures/reading.js";

const output = resolve("test-results/reading");
await mkdir(output, { recursive: true });
const fixture = await build({ entryPoints: ["tests/browser/native-fixture.ts"], bundle: true,
  format: "iife", globalName: "FolioFixture", write: false });
const done: string[] = [];
function pass(title: string) { done.push(title); console.log("PASS", title); }
function snap(name: string) { return resolve(output, name + ".png"); }
async function eventually(check: () => Promise<boolean>, why: string) {
  const end = Date.now() + 8000;
  do {
    if (await check()) return;
    await delay(35);
  } while (Date.now() < end);
  assert.fail(why);
}
async function fits(page: Page, width: number, height: number, theme: "light" | "dark", name: string) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.bringToFront();
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await page.screenshot({ path: snap(name) });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow ${name}`);
  assert.equal(await page.locator(".brand-icon").count(), 1);
}

async function exercise(path: string, before = false) {
  const temp = await mkdtemp(resolve("test-results/reading-run-"));
  const extension = resolve(temp, "extension");
  await cp(path, extension, { recursive: true });
  const manifestPath = resolve(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert(!manifest.host_permissions);
  manifest.host_permissions = ["https://folio.test/*", "https://github.com/*"];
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
      nativeFixture.dictionary = dictionary;
      nativeFixture.status.settings.customModel = "local-reader";
      nativeFixture.status.settings.customBaseUrl = "http://127.0.0.1:8080/v1";
    }, dict);
    const id = new URL(worker.url()).host;
    const base = `chrome-extension://${id}/`;
    const web = await ctx.newPage();
    const clip = await readFile("tests/fixtures/lake.webm");
    await ctx.route(/^https:\/\/(folio\.test|github\.com)\//u, route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/lake.webm") {
        return serveClip(route, clip);
      }
      return route.fulfill({ contentType: "text/html", body: html(path === "/movie" ? movie : article) });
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
    const settings = await ctx.newPage();
    await settings.goto(base + "options.html");
    await settings.locator("#custom-section").waitFor();
    await settings.screenshot({ path: snap(before ? "before-settings" : "settings") });
    if (before) return;
    await fits(settings, 390, 844, "dark", "settings-mobile");
    await fits(settings, 320, 640, "light", "settings-320");
    await fits(settings, 1440, 900, "dark", "settings-dark");
    await fits(settings, 1280, 900, "light", "settings-desktop");
    await settings.locator("#glossary").fill("water=水\nwater=海水");
    await settings.locator("#save").click();
    await settings.locator("#glossary-error").waitFor();
    assert.equal(await worker.evaluate(() => nativeFixture.status.settingsRevision), "fixture");
    const terms = settings.locator("#glossary");
    await terms.fill("ferry = 船\npier = 栈桥");
    await terms.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 8));
    await settings.keyboard.insertText("渡");
    assert.equal(await terms.inputValue(), "ferry = 渡船\npier = 栈桥");
    await settings.locator("#save").click();
    await settings.locator("#notice").waitFor();
    await settings.reload();
    await settings.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("#glossary")?.value.includes("渡船"));
    assert.equal(await terms.inputValue(), "ferry=渡船\npier=栈桥");
    assert.equal((await calls()).length, 0);
    await settings.locator("a[href='#reading-settings']").click();
    await settings.screenshot({ path: snap("terms") });
    await settings.locator("a[href='#appearance-settings']").click();
    await settings.locator("#translation-style-preset").selectOption("border");
    await settings.screenshot({ path: snap("appearance") });
    pass("settings · 320–1440, dark, validation, mid-string edit and saved glossary");
    const revision = await worker.evaluate(() => nativeFixture.status.settingsRevision);
    await worker.evaluate(() => nativeFixture.status.protocolVersion = 1);
    await settings.locator("#save").click();
    await settings.locator("#host-error").filter({ hasText: "请更新" }).waitFor();
    assert.equal(await worker.evaluate(() => nativeFixture.status.settingsRevision), revision);
    await settings.reload();
    await settings.locator("#host-help").waitFor();
    assert(await settings.locator("#glossary").isDisabled());
    await worker.evaluate(v => nativeFixture.status.protocolVersion = v, PROTOCOL_VERSION);
    await settings.locator("#retry-host").click();
    await settings.locator("#custom-section").waitFor();
    assert((await terms.inputValue()).includes("渡船"));
    await settings.close();
    pass("upgrade · prevent an old host from silently dropping the glossary");
    await open();
    await popup.emulateMedia({ colorScheme: "dark" });
    await panel.screenshot({ path: snap("popup-dark") });
    await popup.emulateMedia({ colorScheme: "light" });
    await click("#start");
    await web.locator(".folio-translation").first().waitFor();
    await popup.waitForFunction(() => document.querySelector("#start")?.textContent === "恢复原文");
    assert.equal(await web.locator(".folio-translation").count(), 5);
    assert.equal(await web.locator("pre").innerText(), 'const sunrise = "06:14";');
    await web.screenshot({ path: snap("article") });
    const total = (await calls()).length;
    assert.equal(total, 5);
    await click("#bilingual");
    await web.waitForFunction(() => !document.body.innerText.includes("We reached the lake"));
    await click("#bilingual");
    await web.waitForFunction(() => document.body.innerText.includes("We reached the lake"));
    assert.equal((await calls()).length, total);
    await click("#more summary");
    await popup.locator("#metrics").waitFor();
    assert.match(await popup.locator("#metrics").innerText(), /点击到首段 \d+.*到首屏 \d+/u);
    await panel.screenshot({ path: snap("metrics") });
    await click("#start");
    await web.locator(".folio-translation").first().waitFor({ state: "detached" });
    pass("popup · live page, bilingual switch without requests, diagnostics, restore");
    const readerEvent = ctx.waitForEvent("page");
    await click("#open-reader");
    const reader = await readerEvent;
    await reader.waitForURL(base + "reader.html");
    await fits(reader, 390, 844, "dark", "welcome-dark-mobile");
    await fits(reader, 1280, 900, "light", "welcome");
    const pick = async (name: string, data: string | Uint8Array, confirm = true) => {
      const n = (await calls()).length;
      const replaces = await reader.locator("#download").isVisible();
      await reader.locator("#file").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) });
      if (replaces) await reader.locator(confirm ? "#confirm" : "[value=cancel]").click();
      if (!confirm) return;
      await reader.waitForFunction(n => document.querySelector("#filename")?.textContent === n ||
        !document.querySelector<HTMLElement>("#file-error")?.hidden, name);
      assert.equal(await reader.locator("#file-error").isVisible(), false, await reader.locator("#file-error").textContent() ?? name);
      assert.equal((await calls()).length, n, "preview must not call translate");
    };
    const translate = async () => {
      await reader.locator("#translate").click();
      await reader.waitForFunction(() => !document.querySelector<HTMLElement>("#download")?.hidden ||
        !document.querySelector<HTMLElement>("#file-error")?.hidden);
      assert(await reader.locator("#download").isVisible(), await reader.locator("#file-error").textContent() ?? "translation");
    };
    const download = async () => {
      const file = reader.waitForEvent("download");
      await reader.locator("#download").click();
      return readFile(await (await file).path(), "utf8");
    };
    await pick("The Lake.md", markdown);
    assert.equal(await reader.locator("#passages h2").innerText(), story[0][0]);
    await translate();
    const md = await download();
    assert(md.startsWith("---\nauthor: keep-local\n---\n# A morning on the lake　／　湖上的清晨"));
    assert(md.includes("const secret") && md.includes("https://example.org/keep-local") && md.includes("ferry.keep-local()"));
    await reader.screenshot({ path: snap("reading") });
    await fits(reader, 390, 844, "dark", "reading-mobile");
    await fits(reader, 320, 680, "light", "reading-320");
    const edit = reader.locator("#edit-text");
    const noMoreRequests = (await calls()).length;
    await reader.locator(".edit-action").first().click();
    await edit.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 2));
    await reader.keyboard.insertText("畔");
    assert.equal(await edit.inputValue(), "湖畔的清晨");
    await reader.locator("#save-edit").click();
    assert((await download()).includes("湖畔的清晨"));
    await reader.locator(".edit-action").first().click();
    await reader.locator("#undo-edit").click();
    await reader.locator("#save-edit").click();
    assert.equal(await download(), md);
    await reader.locator(".edit-action").last().click();
    await edit.fill("没有链接");
    await reader.locator("#save-edit").click();
    await reader.locator("#edit-error").waitFor();
    assert(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await reader.keyboard.press("Escape");
    assert.equal((await calls()).length, noMoreRequests);
    pass("local correction · edit at the caret, download, undo, marker validation and escape");
    await fits(reader, 1440, 900, "dark", "reading-dark");
    await reader.locator("#bilingual").click();
    assert(!(await download()).includes(story[0][0]));
    await reader.locator("#bilingual").click();
    await pick("drop.txt", "Discard this file", false);
    assert.equal(await reader.locator("#filename").textContent(), "The Lake.md");
    await reader.setViewportSize({ width: 1280, height: 900 });
    await reader.emulateMedia({ colorScheme: "light" });
    pass("Markdown · local preview, bilingual and translation-only download, code, links, replace cancellation");
    const word = Buffer.from(docx);
    const book = Buffer.from(epub);
    for (const [name, bytes] of [["lake.docx", word], ["lake.epub", book]] as const) {
      await pick(name, bytes);
      assert.equal(await reader.locator(".source").first().innerText(), "A quiet morning");
      assert.equal(await reader.locator(".source").count(), 2);
      if (name.endsWith(".epub")) assert.deepEqual(await reader.locator(".location").allTextContents(), ["第 1 章", "第 2 章"]);
      await translate();
      assert((await download()).includes("静谧的清晨"));
      pass(name + " · paragraphs, book order, plain text output");
    }
    const pdfPage = await ctx.newPage();
    await pdfPage.setContent('<p style="page-break-after:always">A quiet morning</p><p>The ferry arrives at seven.</p>');
    const pdf = await pdfPage.pdf();
    await pdfPage.close();
    await pick("lake.pdf", pdf);
    assert.deepEqual(await reader.locator(".location").allTextContents(), ["第 1 页", "第 2 页"]);
    await translate();
    assert((await download()).includes("静谧的清晨"));
    pass("real two-page PDF · local worker and text layer");
    const srt = "7\r\n00:00:03,000 --> 00:00:04,900\r\n<i>Look!</i>\r\n\r\n8\r\n00:00:05,000 --> 00:00:08,200\r\nWhat a view!\r\n";
    await pick("lake.srt", srt);
    await translate();
    const sub = await download();
    assert(sub.includes("<i>Look!</i>") && sub.includes("真美啊！"));
    assert.deepEqual(sub.match(/.*-->.*\r\n/gu), srt.match(/.*-->.*\r\n/gu));
    await pick("Lake.vtt", vtt);
    await translate();
    const saved = await download();
    assert(saved.includes("NOTE keep-local") && saved.includes("What a view!\n真美啊！"));
    assert.deepEqual(saved.match(/.*-->.*\n/gu), vtt.match(/.*-->.*\n/gu));
    await reader.locator("#media-file").setInputFiles("tests/fixtures/lake.webm");
    await reader.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
    await reader.locator(".location").nth(1).click();
    await reader.waitForFunction(() => document.querySelector("video")!.currentTime > 3 && document.querySelector("video")!.currentTime < 3.02 &&
      !document.querySelector("video")!.seeking && document.querySelector("video")!.textTracks[0].activeCues?.length === 1);
    assert.equal(await reader.evaluate(() => (document.querySelector("video")!.textTracks[0].activeCues?.[0] as VTTCue)?.text), dialogue[1].join("\n"));
    await reader.locator('.cue[aria-current="true"]').waitFor();
    await reader.evaluate(async () => {
      const media = document.querySelector("video")!;
      media.muted = true;
      await media.play();
      await new Promise<void>(resolve => media.requestVideoFrameCallback(() => resolve()));
      media.pause();
    });
    await reader.screenshot({ path: snap("subtitles") });
    const countBeforeEdit = (await calls()).length;
    await reader.locator(".cue .edit-action").nth(1).click();
    await edit.fill("我们再待一会儿吧。");
    await reader.screenshot({ path: snap("correction") });
    await reader.locator("#save-edit").click();
    assert.equal(await reader.evaluate(() => (document.querySelector("video")!.textTracks[0].cues![1] as VTTCue).text),
      dialogue[1][0] + "\n我们再待一会儿吧。");
    assert.equal((await download()), saved.replace(dialogue[1][1], "我们再待一会儿吧。"));
    await reader.locator("#bilingual").click();
    assert.equal(await reader.evaluate(() => (document.querySelector("video")!.textTracks[0].cues![1] as VTTCue).text), "我们再待一会儿吧。");
    assert.equal((await calls()).length, countBeforeEdit);
    await reader.locator("#remove-media").click();
    assert.equal(await reader.locator("video").getAttribute("src"), null);
    pass("SRT and VTT · exact timestamps, tags, notes, pairing and seek");
    assert(!(await calls()).some(text => text.includes("keep-local")));
    await pick("hello.txt", story.map(t => t[0]).join("\n\n"));
    await worker.evaluate(() => nativeFixture.delay = 360);
    await reader.locator("#translate").click();
    await eventually(async () => await worker.evaluate(() => nativeFixture.requests.at(-1)?.kind === "document"), "document calls");
    await reader.locator("#translate").click();
    await delay(430);
    assert.equal(await reader.locator('[data-state="done"]').count(), 0);
    assert(await worker.evaluate(() => nativeFixture.cancelled > 0));
    await worker.evaluate(() => { nativeFixture.delay = 10; nativeFixture.mode = "error:INVALID_RESPONSE"; });
    await reader.locator("#translate").click();
    await reader.locator("#file-error").waitFor();
    await worker.evaluate(() => nativeFixture.mode = "ok");
    await translate();
    assert((await download()).includes(story[2][1]));
    pass("TXT · stop, discard late replies, retry failure and resume");
    const large = Array.from({ length: 1500 }, (_, i) => `This is paragraph ${i} in the **annotated** field guide beside the lake.`).join("\n\n");
    await pick("Long.md", large);
    const rows = reader.locator("#passages section");
    assert.equal(await rows.count(), 1500);
    await reader.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await eventually(async () => /paragraph 1499/u.test(await rows.last().innerText()), "last group must paint");
    assert(await rows.last().evaluate(r => r.getBoundingClientRect().top < innerHeight && r.getBoundingClientRect().bottom > 0));
    const parsing = reader.waitForEvent("worker", w => w.url().endsWith("markdown-worker.js"));
    await reader.locator("#file").setInputFiles({ name: "Interrupted.md", mimeType: "text/markdown", buffer: Buffer.from(large.repeat(4)) });
    const background = await parsing;
    const closed = background.waitForEvent("close");
    await pick("Replacement.txt", "Read this instead.");
    await closed;
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.locator(".source").textContent(), "Read this instead.");
    pass("large Markdown · read the last group, replace while parsing, terminate the worker");
    await reader.close();
    await web.goto("https://folio.test/movie");
    await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
    await web.evaluate(async lines => {
      const video = document.querySelector("video")!;
      const track = video.addTextTrack("subtitles", "English", "en");
      for (const [i, text] of lines.entries()) track.addCue(new VTTCue(i * 3, i * 3 + 3, text));
      track.mode = "disabled";
    }, dialogue.map(pair => pair[0]));
    await open();
    const caption = web.locator('[data-folio-ui="captions"]');
    const currentCaption = async (text: string) => {
      await eventually(async () => await caption.count() === 1 && await caption.isVisible() &&
        (await caption.locator("span").last().innerText()) === text, "missing subtitle " + text);
    };
    const seek = (seconds: number) => web.evaluate(async time => {
      const video = document.querySelector("video")!;
      video.pause();
      await new Promise<void>(resolve => {
        video.addEventListener("seeked", () => resolve(), { once: true });
        video.currentTime = time;
      });
    }, seconds);
    await click("#captions");
    await currentCaption(dialogue[0][1]);
    assert.equal(await web.evaluate(() => document.querySelector("video")!.currentTime), 0);
    await web.evaluate(async () => {
      const video = document.querySelector("video")!;
      await video.play();
      await new Promise<void>(resolve => video.addEventListener("timeupdate", () => resolve(), { once: true }));
      video.pause();
    });
    assert.equal(await caption.locator("span").first().innerText(), dialogue[0][0]);
    const idle = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "page.action", action: "status" }));
    assert(idle.ok && idle.result.status === "idle", "captions must not break page-only commands");
    await web.screenshot({ path: snap("captions") });
    const ahead = await worker.evaluate(() => nativeFixture.requests.filter(r => r.kind === "subtitle" && r.priority === "prefetch"));
    assert.equal(ahead.length, 1);
    assert.deepEqual(ahead[0].texts, dialogue.slice(1,5).map(d => d[0]));
    await web.evaluate(() => document.querySelector("video")!.requestFullscreen());
    const nativeLine = async () => web.evaluate(() =>
      (document.querySelector<HTMLTrackElement>("track[data-folio-ui]")?.track.activeCues?.[0] as VTTCue)?.text);
    await eventually(async () => await nativeLine() === dialogue[0].join("\n"), "native fullscreen captions");
    await seek(6.2);
    await eventually(async () => await nativeLine() === dialogue[2].join("\n"), "native fullscreen seek");
    await web.screenshot({ path: snap("fullscreen") });
    await web.evaluate(() => document.exitFullscreen());
    await currentCaption(dialogue[2][1]);
    assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks.length), 1);
    assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks[0].mode), "hidden");
    pass("fullscreen video · native subtitle track, seek and automatic cleanup");
    const metrics = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "video.action", action: "status" }));
    assert(metrics.ok && metrics.result.readyOnTime >= 1);
    await web.evaluate(() => {
      const video = document.querySelector("video")!;
      const second = video.addTextTrack("subtitles", "Another track");
      second.addCue(new VTTCue(0, 18, "A quiet morning"));
      second.mode = "showing";
    });
    await currentCaption("静谧的清晨");
    assert.equal(await caption.locator("span").first().textContent(), "");
    await click("#captions");
    await caption.waitFor({ state: "detached" });
    assert.deepEqual(await web.evaluate(() => Array.from(document.querySelector("video")!.textTracks, t => t.mode)), ["disabled", "showing"]);
    pass("online video · real playback, native track, 4 upcoming lines, seek, warm hit, track change, cleanup");

    await worker.evaluate(() => nativeFixture.delay = 460);
    await web.evaluate(() => document.querySelector("video")!.textTracks[1].mode = "disabled");
    await seek(0.3);
    const previous = (await calls()).length;
    await click("#captions");
    await eventually(async () => (await calls()).length > previous, "current caption not requested");
    await seek(15.1);
    await currentCaption(dialogue[5][1]);
    assert(!(await caption.locator("span").allTextContents()).some(s => s.includes(dialogue[0][1])));
    await seek(5);
    await click("#captions");
    await delay(500);
    assert.equal(await caption.count(), 0);
    assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks[0].mode), "disabled");
    pass("video · slow late replies rejected on seek and stop, restored track state");

    await worker.evaluate(() => nativeFixture.delay = 20);
    await web.reload();
    await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
    await open();
    await click("#captions");
    await popup.waitForFunction(() => document.querySelector("#video-info")?.textContent?.includes("打开字幕"));
    await web.evaluate(([original]) => {
      const outer = document.createElement("div");
      outer.className = "caption-window";
      outer.innerHTML = '<span class="ytp-caption-segment"></span>';
      document.querySelector(".html5-video-player")!.append(outer);
      const span = outer.firstElementChild!;
      span.textContent = "incomplete-live-word";
      setTimeout(() => span.textContent = original, 20);
    }, dialogue[0]);
    await currentCaption(dialogue[0][1]);
    assert(!(await calls()).includes("incomplete-live-word"));
    await web.screenshot({ path: snap("visible-captions") });
    await web.evaluate(text => {
      document.querySelector(".html5-video-player")!.className = "bpx-player-container";
      document.querySelector(".caption-window")!.className = "bpx-player-subtitle-wrap";
      const node = document.querySelector(".ytp-caption-segment")!;
      node.className = "bpx-player-subtitle-panel-text";
      node.textContent = text;
    }, dialogue[1][0]);
    await currentCaption(dialogue[1][1]);
    await web.evaluate(() => history.pushState(null, "", "/different"));
    await caption.waitFor({ state: "detached" });
    pass("player layouts · missing track, YouTube and Bilibili DOM fixtures, interim words, SPA navigation");
    const forged = await popup.evaluate(async () => new Promise<boolean>(resolve => {
      const port = chrome.runtime.connect({ name: "folio:file" });
      port.onMessage.addListener(() => resolve(true));
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError; resolve(false); });
    }));
    assert.equal(forged, false);
    pass("file port rejects unrelated extension page");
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
