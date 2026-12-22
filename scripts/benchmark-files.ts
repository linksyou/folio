/** Isolated reader, no model. Measure the gap between animation frames as well as total opening time. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium } from "playwright";
import { story } from "../tests/fixtures/reading.js";

const output = resolve("test-results");
const root = resolve(process.env.FOLIO_READER_DIST ?? "dist/extension");
const rounds = Number(process.env.FOLIO_FILE_ROUNDS ?? "3");
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 20);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.FOLIO_BROWSER_CHANNEL || undefined });
const trials = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", error => console.warn("reader error", error.message));
  await page.addInitScript(() => {
    Object.assign(window.chrome, {
      storage: { local: { async get() { return {}; } } },
      runtime: {
        getURL(path: string) { return new URL(path, location.href).href; },
        async sendMessage() { return { ok: true, result: { target: "zh-CN" } }; },
      },
    });
  });
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    const path = resolve(root, "." + url.pathname);
    if (url.origin !== "https://folio.test" || !path.startsWith(root + sep)) return route.abort();
    await route.fulfill({ path });
  });
  for (let i = 1; i <= rounds; i++) for (const [extension, count] of [["txt", 8000], ["md", 3000]] as const) {
    const body = Array.from({ length: count }, (_, j) => {
      const text = story[1 + j % 5][0];
      return extension === "md" ? `**Chapter ${j}** · ${text} [Link](local)` : j + ". " + text;
    }).join("\n\n");
    await page.goto("https://folio.test/reader.html");
    await page.evaluate(async () => {
      await document.fonts.ready;
      const frames = (window as typeof window & { framesLog: number[] }).framesLog = [] as number[];
      const tasks = (window as typeof window & { longTasks: number[] }).longTasks = [] as number[];
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (entry.startTime >= frames[0]) tasks.push(entry.duration);
      }).observe({ type: "longtask" });
      document.querySelector("#file")!.addEventListener("change", () => {
        frames.length = 0;
        tasks.length = 0;
        frames.push(performance.now());
        const observer = new MutationObserver(() => {
          document.body.dataset.opened = String(performance.now());
          observer.disconnect();
        });
        observer.observe(document.querySelector("#passages")!, { childList: true });
      }, { once: true, capture: true });
      const loop = { tick() {
        frames.push(performance.now());
        requestAnimationFrame(loop.tick);
      } };
      await new Promise<void>(resolve => requestAnimationFrame(() => { loop.tick(); resolve(); }));
    });
    await page.locator("#file").setInputFiles({ name: "large." + extension, mimeType: "text/plain", buffer: Buffer.from(body) });
    await page.waitForFunction(() => document.querySelector("#passages section") || !document.querySelector<HTMLElement>("#file-error")!.hidden);
    assert.equal(await page.locator("#file-error").isVisible(), false, await page.locator("#file-error").textContent() ?? "");
    await page.waitForFunction(n => document.querySelectorAll("#passages section").length === n, count);
    const sample = await page.evaluate(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const frames = (window as typeof window & { framesLog: number[] }).framesLog;
      const tasks = (window as typeof window & { longTasks: number[] }).longTasks;
      return { mountedMs: Math.round(Number(document.body.dataset.opened) - frames[0]),
        longTasks: tasks.length, longestTaskMs: tasks.length ? Math.max(...tasks) : null,
        elapsedMs: Math.round(frames.at(-1)! - frames[0]),
        maxFrameGapMs: Math.round(Math.max(...frames.slice(1).map((t, i) => t - frames[i]))) };
    });
    const trial = { round: i, extension, count, bytes: Buffer.byteLength(body), ...sample };
    trials.push(trial);
    console.log(JSON.stringify(trial));
  }
  await writeFile(resolve(output, "files.json"), JSON.stringify({ browser: browser.version(), trials }, null, 2));
} finally { await browser.close(); }
