/** Live local inference using a temporary Chrome profile, real Native Messaging and synthetic material. */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { launchInstalled } from "./isolated-host.js";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { summarizePerformance, type PerformanceTrace } from "../src/shared/performance-report.js";
import { article, dialogue, html, movie, serveClip, story, vtt } from "../tests/fixtures/reading.js";

const endpoint = process.env.FOLIO_LOCAL_MODEL_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(endpoint)) throw Error("Set FOLIO_LOCAL_MODEL_URL to a loopback endpoint ending in /v1.");
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const rounds = Number(process.env.FOLIO_MODEL_ROUNDS ?? 1);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 30, "FOLIO_MODEL_ROUNDS must be 1–30");
const output = resolve("test-results/local-model");
await mkdir(output, { recursive: true });

async function run(dist: string, baseline: boolean) {
  const dir = await mkdtemp(resolve(tmpdir(), "folio-inference-"));
  const variant = baseline ? "baseline" : "candidate";
  const ctx = await launchInstalled(dir, dist).catch(async error => {
    await rm(dir, { recursive: true, force: true });
    throw error;
  });
  ctx.setDefaultTimeout(50_000);
  const details: Record<string, unknown> = { variant, model, browser: ctx.browser()?.version(),
    scope: "Local synthetic article, video and text. Popup document in a tab, test-only origin grant, real Native Messaging in a temporary Chrome profile." };
  try {
    const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
    assert.equal(new URL(worker.url()).host, EXTENSION_ID);
    const clip = await readFile("tests/fixtures/lake.webm");
    await ctx.route("https://folio.test/**", route => route.request().url().endsWith(".webm")
      ? serveClip(route, clip)
      : route.fulfill({ contentType: "text/html", body: html(route.request().url().endsWith("/movie") ? movie : article) }));
    const web = await ctx.newPage();
    await web.goto("https://folio.test/notes");
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const configured = await popup.evaluate(async settings => chrome.runtime.sendMessage({
      type: "host.request", command: { type: "settings.save", settings },
    }), { provider: "custom", chatgptModel: "", customBaseUrl: endpoint, customModel: model, targetLanguage: "zh-CN" });
    assert(configured.ok, "temporary settings");
    await web.bringToFront();
    await popup.reload();
    const click = (selector: string) => popup.locator(selector).evaluate((el: HTMLElement) => el.click());
    const image = (name: string) => resolve(output, `${variant}-${name}.png`);
    const trials = [];
    for (let i = 0; i < rounds; i++) {
      if (i > 0) {
        const restored = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "page.action", action: "restore" }));
        assert(restored.ok);
        const cleared = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "cache.clear" }));
        assert(cleared.ok);
        await web.reload();
        await web.bringToFront();
        await popup.reload();
      }
      await popup.waitForFunction(model => document.querySelector("#connection-summary")?.textContent?.includes(model), model);
      await popup.waitForFunction(() => ["翻译此页","翻译正文"].includes(document.querySelector("#start")?.textContent?.trim() ?? ""));
      // A heading is useful, but recording only the first visible node can
      // hide regressions in the first paragraph a reader wants to read.
      const paragraph = await web.evaluateHandle(() => {
        const state = { first: 0, done: 0 };
        const parent = document.querySelector("article p")!;
        const observer = new MutationObserver(() => {
          const translated = parent.querySelector(".folio-translation");
          if (!translated?.textContent?.trim()) return;
          state.first ||= Date.now();
          if (!translated.hasAttribute("aria-busy")) {
            state.done = Date.now();
            observer.disconnect();
          }
        });
        observer.observe(parent, { subtree: true, attributes: true, childList: true, characterData: true });
        return state;
      });
      const at = await popup.locator("#start").evaluate((button: HTMLElement) => {
        const time = Date.now();
        button.click();
        return time;
      });
      await popup.waitForFunction(() => /恢复原文|重试|检查/.test(document.querySelector("#start")?.textContent ?? ""));
      const texts = await web.locator(".folio-translation").allTextContents();
      const diagnostics = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "diagnostics.get" }));
      const trace: PerformanceTrace = diagnostics.result;
      const report = summarizePerformance(trace);
      const body = await paragraph.jsonValue();
      await paragraph.dispose();
      const trial = { round: i + 1, texts, metrics: report.metrics,
        firstParagraphMs: body.first >= at ? body.first - at : null,
        completeParagraphMs: body.done >= at ? body.done - at : null,
        coverage: report.coverage, hostBatches: report.providers.length };
      trials.push(trial);
      details.trials = trials;
      details.article = trial;
      await writeFile(resolve(output, `${variant}-${i + 1}-diagnostics.json`), JSON.stringify(trace, null, 2));
      console.log(variant, trial.round, texts.length, report.metrics.clickToFirstVisible.ms, trial.firstParagraphMs,
        trial.completeParagraphMs, report.metrics.wholePage.ms, trial.hostBatches);
    }
    await web.screenshot({ path: image("web") });
    if (baseline) return;
    for (const trial of trials) {
      assert.equal(trial.texts.length, 5);
      assert(trial.texts.every(t => /\p{Script=Han}/u.test(t)));
      assert(trial.metrics.clickToFirstVisible.ms !== null);
      assert(trial.firstParagraphMs !== null && trial.completeParagraphMs !== null);
      assert(trial.hostBatches > 0);
    }
    await click("#more summary");
    await popup.locator("#metrics").waitFor();
    await popup.locator(".panel").screenshot({ path: image("popup") });
    await click("#start");
    await web.locator(".folio-translation").first().waitFor({ state: "detached" });
    const readerEvent = ctx.waitForEvent("page");
    await click("#open-reader");
    const reader = await readerEvent;
    await reader.waitForURL(`chrome-extension://${EXTENSION_ID}/reader.html`);
    for (const [format, data] of [["md", "# " + story.map(s => s[0]).join("\n\n")], ["vtt", vtt]] as const) {
      await reader.locator("#file").setInputFiles({ name: "lake." + format, mimeType: "text/plain", buffer: Buffer.from(data) });
      if (format === "vtt") await reader.locator("#confirm").click();
      await reader.waitForFunction(ext => document.querySelector("#filename")?.textContent === "lake." + ext, format);
      await reader.locator("#translate").click();
      await reader.waitForFunction(() => !document.querySelector<HTMLElement>("#download")?.hidden ||
        !document.querySelector<HTMLElement>("#file-error")?.hidden);
      await reader.screenshot({ path: image(format) });
      assert(await reader.locator("#download").isVisible(), await reader.locator("#file-error").innerText());
      const download = reader.waitForEvent("download");
      await reader.locator("#download").click();
      const dataOut = await readFile(await (await download).path(), "utf8");
      if (format === "vtt") assert.deepEqual(dataOut.match(/.*-->.*\n/gu), vtt.match(/.*-->.*\n/gu));
      assert(/\p{Script=Han}/u.test(dataOut));
      const stats = await reader.locator('#passages [data-state="done"],#passages [data-state="skipped"]').count();
      details[format] = { stats, timing: await reader.locator("#completion").getAttribute("data-first-ms"), data: dataOut };
      console.log(format, stats);
    }
    await reader.close();
    await web.bringToFront();
    await web.goto("https://folio.test/movie");
    await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
    await popup.reload();
    await web.bringToFront();
    await web.evaluate(lines => {
      const video = document.querySelector("video")!;
      const track = video.addTextTrack("subtitles", "Test");
      lines.forEach((text, i) => track.addCue(new VTTCue(i * 3, (i + 1) * 3, text)));
      track.mode = "hidden";
    }, dialogue.map(line => line[0]));
    await click("#captions");
    const line = web.locator('[data-folio-ui="captions"] span').last();
    await web.waitForFunction(() => /\p{Script=Han}/u.test(document.querySelector('[data-folio-ui="captions"]')?.shadowRoot?.querySelector("span:last-child")?.textContent ?? ""));
    const status = () => popup.evaluate(() => chrome.runtime.sendMessage({ type: "video.action", action: "status" }));
    const end = Date.now() + 20000;
    while ((await status()).result.shown < 1 && Date.now() < end) await new Promise(r => setTimeout(r, 50));
    const video = (await status()).result;
    assert(video.shown >= 1);
    details.video = { ...video, text: await line.innerText() };
    await web.screenshot({ path: image("video") });
    console.log("video", details.video);
    await click("#captions");
    await line.waitFor({ state: "detached" });
  } finally {
    await writeFile(resolve(output, variant + ".json"), JSON.stringify(details, null, 2));
    await ctx.close();
    await rm(dir, { recursive: true, force: true });
  }
}
const base = process.env.FOLIO_TEST_BASE_DIST;
const reverse = process.env.FOLIO_MODEL_REVERSE === "1";
if (base && !reverse) await run(base, true);
await run(process.env.FOLIO_CANDIDATE_DIST ?? "dist", false);
if (base && reverse) await run(base, true);
