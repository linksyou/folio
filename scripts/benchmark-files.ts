/** Isolated reader, no model. Measure the gap between animation frames as well as total opening time. */
import { sampleScroll } from "../tests/browser/scroll-sample.js";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium } from "playwright";
import { story } from "../tests/fixtures/reading.js";

const output = resolve("test-results");
const candidate = resolve(process.env.FOLIO_READER_DIST ?? "dist/extension");
const base = process.env.FOLIO_BASE_READER_DIST;
const variants = base ? ["baseline", "candidate"] : ["candidate"];
let root = candidate;
const rounds = Number(process.env.FOLIO_FILE_ROUNDS ?? "3");
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 20);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_EXECUTABLE, channel: process.env.FOLIO_BROWSER_CHANNEL || undefined });
const trials = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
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
  const workloads = [
    ["text", "txt", 8000], ["prose", "md", 3000], ["mixed", "md", 3000], ["tables", "md", 3000], ["grid", "md", 3000],
  ] as const;
  for (let i = 1; i <= rounds; i++) for (const [scenario, extension, count] of workloads) {
    for (const variant of i % 2 ? variants : [...variants].reverse()) {
      root = variant === "baseline" ? resolve(base!) : candidate;
      const body = scenario === "grid"
        ? ["| Section | Description | See also |", "| :--- | --- | ---: |",
            ...Array.from({ length: count / 3 - 1 }, (_, j) =>
              `| **Chapter ${j}** | ${story[1 + j % 5][0]} | [Link](local/${j}) |`)].join("\n")
        : Array.from({ length: count }, (_, j) => {
            const text = story[1 + j % 5][0];
            if (scenario === "tables" && j === 0) return "| Section |\n| --- |";
            if (scenario === "mixed" && !(j % 8)) return "~~~js\nconst private" + j + " = 10;\n~~~";
            return extension === "md" ? `**Chapter ${j}** · ${text} [Link](local)` : j + ". " + text;
          }).join("\n\n");
      await page.goto("https://folio.test/reader.html");
      await page.evaluate(async () => {
        await document.fonts.ready;
        const frames = (window as typeof window & { framesLog: number[] }).framesLog = [] as number[];
        const tasks = (window as typeof window & { longTasks: number[] }).longTasks = [] as number[];
        new PerformanceObserver(list => {
          const end = Number(document.body.dataset.ready ?? Infinity);
          for (const entry of list.getEntries()) {
            if (entry.startTime >= frames[0] && entry.startTime <= end) tasks.push(entry.duration);
          }
        }).observe({ type: "longtask" });
        document.querySelector("#file")!.addEventListener("change", () => {
          frames.length = 0;
          tasks.length = 0;
          frames.push(performance.now());
          const observer = new MutationObserver(() => {
            document.body.dataset.opened = String(performance.now());
            observer.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => {
              document.body.dataset.ready = String(performance.now());
              frames.push(Number(document.body.dataset.ready));
            }));
          });
          observer.observe(document.querySelector("#passages")!, { childList: true });
        }, { once: true, capture: true });
        const loop = { tick() {
          if (document.body.dataset.ready) return;
          frames.push(performance.now());
          requestAnimationFrame(loop.tick);
        } };
        await new Promise<void>(resolve => requestAnimationFrame(() => { loop.tick(); resolve(); }));
      });
      const previous = await metrics();
      await page.locator("#file").setInputFiles({ name: "large." + extension, mimeType: "text/plain", buffer: Buffer.from(body) });
      await page.waitForFunction(() => document.body.dataset.ready || !document.querySelector<HTMLElement>("#file-error")!.hidden);
      const end = await metrics();
      const work = Object.fromEntries(["LayoutDuration", "RecalcStyleDuration", "ScriptDuration", "TaskDuration"]
        .map(key => [key, Math.round((end[key] - previous[key]) * 10_000) / 10]));
      assert.equal(await page.locator("#file-error").isVisible(), false, await page.locator("#file-error").textContent() ?? "");
      assert.equal(await page.locator("#passages section").count(), count);
      if (scenario === "mixed") assert.equal(await page.locator(".code").count(), count / 8);
      const signature = await page.evaluate(async () => {
        const text = Array.from(document.querySelectorAll("#passages .source"), el => el.textContent).join("\n");
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
      });
      const sample = await page.evaluate(async () => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const frames = (window as typeof window & { framesLog: number[] }).framesLog;
        const tasks = (window as typeof window & { longTasks: number[] }).longTasks;
        return { mountedMs: Math.round(Number(document.body.dataset.opened) - frames[0]),
          longTasks: tasks.length, longestTaskMs: tasks.length ? Math.max(...tasks) : null,
          elapsedMs: Math.round(Number(document.body.dataset.ready) - frames[0]),
          maxFrameGapMs: Math.round(Math.max(...frames.slice(1).map((t, i) => t - frames[i]))) };
      });
      const scroll = scenario === "prose" && process.env.FOLIO_BENCHMARK_SCROLL === "1" ? await page.evaluate(sampleScroll) : undefined;
      const trial = { scroll, round: i, variant, scenario, extension, count, bytes: Buffer.byteLength(body), signature, ...sample, work };
      trials.push(trial);
      console.log(JSON.stringify({ ...trial, scroll: scroll?.fps }));
    }
  }
  assert.deepEqual(errors, []);
  for (const [key] of workloads) {
    assert.equal(new Set(trials.filter(t => t.scenario === key).map(t => t.signature)).size, 1, key + " preview text changed");
  }
  await writeFile(resolve(output, "files.json"), JSON.stringify({ browser: browser.version(), trials }, null, 2));
} finally { await browser.close(); }
