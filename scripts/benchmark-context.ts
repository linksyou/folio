/** Measure the local context window in a single isolated Chromium process.
 * Same input, same page, alternating order. No translation service or extension. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import type { contextFor } from "../src/shared/translation-context.js";

const base = process.env.FOLIO_BENCHMARK_BASE ?? "87c5c32";
assert(/^[a-f0-9]{7,40}$/u.test(base));
const rounds = 6;
const output = "test-results/context-window.json";
await mkdir("test-results", { recursive: true });
const dir = await mkdtemp(resolve("test-results/context-"));
try {
  execFileSync("tar", ["xf", "-", "-C", dir], {input: execFileSync("git", ["archive", base, "src/shared"])});
  const scripts = await Promise.all([dir, process.cwd()].map(async (root, i) => {
    const bundle = await build({
      entryPoints: [resolve(root, "src/shared/translation-context.ts")],
      bundle: true, write: false, globalName: i ? "candidate" : "baseline", target: "chrome120",
    });
    return bundle.outputFiles[0].text;
  }));
  const browser = await chromium.launch({
    executablePath: process.env.FOLIO_BROWSER_EXECUTABLE,
    channel: process.env.FOLIO_BROWSER_CHANNEL || undefined, headless: true,
  });
  try {
    const page = await browser.newPage();
    for (const content of scripts) await page.addScriptTag({ content });
    const samples = await page.evaluate(async count => {
      const api = window as unknown as Record<"baseline" | "candidate", {contextFor: typeof contextFor}>;
      const cases = [1_000, 4_000, 8_000, 16_000].map(size => "文".repeat(size));
      const records = [];
      for (const fn of [api.baseline, api.candidate]) {
        for (let n = 0; n < 20; n++) fn.contextFor("article", "Title", ["Warm up. Right now."]);
      }
      for (let round = 1; round <= count; round++) {
        const order = ["baseline", "candidate"] as const;
        for (const text of cases) {
          for (const variant of round % 2 ? order : [...order].reverse()) {
            await new Promise(requestAnimationFrame);
            const start = performance.now();
            const result = api[variant].contextFor("article", "Title", [text]);
            const ms = performance.now() - start;
            if (result.previous?.[0] !== text.slice(-176)) throw Error("Unexpected context");
            records.push({ variant, round, length: text.length, ms });
          }
        }
      }
      return records;
    }, rounds);
    await writeFile(output, JSON.stringify({ base, version: browser.version(), rounds, samples }, null, 2));
    for (const size of new Set(samples.map(x => x.length))) {
      const summary = ["baseline", "candidate"].map(variant => {
        const ms = samples.filter(x => x.variant === variant && x.length === size).map(x => x.ms).sort((a,b) => a - b);
        return { variant, median: (ms[2] + ms[3]) / 2, max: ms.at(-1), over50: ms.filter(t => t >= 50).length };
      });
      console.log(size, summary);
    }
  } finally {
    await browser.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
