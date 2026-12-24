/** One browser, isolated contexts, alternating baseline/current order, same tests. */
import { chromium } from "playwright";
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile, cp } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { summarizePerformance, aggregatePerformance, type PerformanceTrace } from "../src/shared/performance-report.js";

const rounds = Number(process.env.FOLIO_BENCHMARK_ROUNDS ?? 10);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) throw new Error("Rounds must be 1..100.");
const baseline = process.env.FOLIO_BENCHMARK_BASE ?? "f0756c79bfe2f6b71869106ef6c9e97766c781fa";
if (!/^[0-9a-f]{7,40}$/u.test(baseline)) throw new Error("Provide a local baseline commit hash.");
const longOnly = process.argv.includes("--long-only");
const outside = process.argv.includes("--external-timer");
await mkdir("test-results", { recursive: true });
const temp = await mkdtemp(resolve("test-results/compare-"));
const variants = ["baseline", "candidate"] as const;
const traces: Record<typeof variants[number], PerformanceTrace[]> = { baseline: [], candidate: [] };
try {
  execFileSync("tar", ["xf", "-", "-C", temp], { input: execFileSync("git", ["archive", baseline, "src"]) });
  await cp("tests", resolve(temp, "tests"), { recursive: true });
  const bundles = await Promise.all([temp, process.cwd()].map(async dir => {
    const result = await build({ entryPoints: ["page-harness", "long-page"].map(name => resolve(dir, "tests/browser/" + name + ".ts")),
      outdir: "test-results", bundle: true, write: false, format: "iife", platform: "browser", target: "chrome120" });
    return result.outputFiles.map(file => file.text).join("\n");
  }));
  const browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_EXECUTABLE, channel: process.env.FOLIO_BROWSER_CHANNEL || undefined });
  try {
    for (let i = 0; i < rounds; i++) {
      for (const scenario of longOnly ? ["long"] : ["static", "scroll", "long"]) {
        for (const index of i % 2 ? [1, 0] : [0, 1]) {
          const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
          try {
            await context.route("**/*", route => route.fulfill({ contentType: "text/html",
              body: '<!doctype html><html lang="en"><meta charset="utf-8"><body></body></html>' }));
            const page = await context.newPage();
            await page.goto("https://folio.test/article");
            // Optional control for browser timer coalescing. This is still
            // a synthetic provider and includes the Playwright round trip.
            if (outside) await page.exposeFunction("folioProviderDelay", (ms: number) => wait(ms));
            await page.addScriptTag({ content: bundles[index] });
            const samples = scenario === "long" ? [await page.evaluate(() => window.longPage())]
              : await page.evaluate(scroll => window.folioTest.benchmark(scroll), scenario === "scroll");
            traces[variants[index]].push(...samples);
          } finally { await context.close(); }
        }
      }
      console.log(`Round ${i + 1}/${rounds}`);
    }
    const summary = Object.fromEntries(variants.map(name => [
      name, aggregatePerformance(traces[name].map(trace => summarizePerformance(trace))),
    ]));
    const result = { browser: browser.version(), baseline, head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(), rounds,
      providerTimer: outside ? "Node via Playwright" : "browser",
      scope: "Mock provider, page module. 12 paragraphs with IndexedDB; 800 paragraphs without cache until first screen only.",
      summary, traces };
    await writeFile("test-results/compare.json", JSON.stringify(result, null, 2) + "\n");
    for (const name of variants) {
      for (const { conditions, metrics, scrolling } of summary[name]) {
        console.log(name, conditions.scenarioId, conditions.cache,
          metrics.firstVisible.p50, metrics.firstScreen.p50, metrics.wholePage.p50, scrolling.map(s => s.firstVisible.p50));
      }
    }
  } finally { await browser.close(); }
} finally { await rm(temp, { recursive: true, force: true }); }
