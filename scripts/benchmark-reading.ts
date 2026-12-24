/** Compare viewport work and local replay with identical input, browser and observer. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { chromium } from "playwright";
import type { Workload } from "../tests/browser/reading-timing.js";

const base = process.env.FOLIO_BENCHMARK_BASE ?? "3db4beef30b44b3497ce3cd83ab35bbbbf1a62a9";
const rounds = Number(process.env.FOLIO_BENCHMARK_ROUNDS ?? 10);
if (!/^[a-f0-9]{7,40}$/u.test(base) || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 100) {
  throw Error("Use a local commit hash and between 1 and 100 rounds.");
}
await mkdir("test-results", { recursive: true });
const dir = await mkdtemp(resolve("test-results/timing-"));
try {
  execFileSync("tar", ["xf", "-", "-C", dir], { input: execFileSync("git", ["archive", base, "src"]) });
  const bundles = await Promise.all([dir, process.cwd()].map(async root => {
    const result = await build({ entryPoints: ["tests/browser/reading-timing.ts"], bundle: true, write: false, target: "chrome120",
      plugins: [{ name: "subject", setup(b) {
        b.onResolve({ filter: /\/src\/extension\/page\/PageTranslator\.js$/ }, () => ({ path: resolve(root, "src/extension/page/PageTranslator.ts") }));
      } }] });
    return result.outputFiles[0].text;
  }));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FOLIO_BROWSER_EXECUTABLE,
    channel: process.env.FOLIO_BROWSER_CHANNEL });
  try {
    const samples = [];
    const variants = ["baseline", "candidate"];
    const workloads: Workload[] = process.env.FOLIO_BENCHMARK_SCROLL === "1" ? ["scroll"] :
      process.env.FOLIO_BENCHMARK_FLOW === "1" ? ["flow"] : ["jump", "immediate"];
    for (let round = 1; round <= rounds; round++) {
      for (const kind of workloads) {
        for (const variant of round % 2 ? [0, 1] : [1, 0]) {
          const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
          try {
            const page = await context.newPage();
            await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><body></body></html>' }));
            await page.goto("https://folio.test/article");
            await page.exposeFunction("readingDelay", delay);
            await page.addScriptTag({ content: bundles[variant] });
            const result = await page.evaluate(scenario => window.measureReading(scenario), kind);
            samples.push({ round, variant: variants[variant], ...result });
            const ms = (n: number | null | undefined) => n == null ? null : Math.round(n * 10) / 10;
            console.log(round, variants[variant], kind, ms(result.dispatch), result.stops.map(s => [ms(s.first), ms(s.finished)]),
              ms(result.all), ms(result.replay), result.reads, result.requests, result.cancelled);
          } finally { await context.close(); }
        }
      }
      await writeFile("test-results/reading-timing.json", JSON.stringify({ base, rounds, version: browser.version(), samples }, null, 2));
    }
  } finally { await browser.close(); }
} finally { await rm(dir, { recursive: true, force: true }); }
