/** Offline, isolated extension. Measure what readers see before and after
 * reparsing a real file. Never submit the content or open a model session. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, extname } from "node:path";
import type { Page } from "playwright";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";

const files = process.argv.slice(2);
assert(files.length && files.every(f => /\.(pdf|epub|docx|md|txt)$/i.test(f)), "Pass local public sample files");
const rounds = Number(process.env.FOLIO_RESTORE_ROUNDS ?? 5);
assert(Number.isSafeInteger(rounds) && rounds > 0);
const dist = process.env.FOLIO_TEST_DIST ?? "dist";
const out = resolve(process.env.FOLIO_BOOK_OUTPUT ?? "test-results/bookmarks");
await mkdir(out, {recursive:true});
const temp = await mkdtemp(resolve(tmpdir(), "folio-bookmarks-"));

type Frame = { ms: number; x?: number; y?: number; width?: number; paper?: string; stage: "preview" | "reading" | "loading"; seen: boolean };
declare global { interface Window { bookmarkFrames: Frame[] } }

async function measure(page: Page, file: string) {
  const format = extname(file).slice(1);
  const sha256 = createHash("sha256").update(await readFile(file)).digest("hex");
  await page.goto(`chrome-extension://${EXTENSION_ID}/reader.html`);
  await page.locator("#file").setInputFiles(file);
  await page.locator("#file-menu summary").click();
  await page.locator("#keep-book").check();
  await page.waitForFunction(() => sessionStorage.getItem("folio.activeBook") &&
    !document.querySelector("#keep-book:disabled, [data-saving]"));
  await page.locator("#file-menu summary").click();
  console.log(format, "saved");
  const rows = page.locator("#passages section");
  const count = await rows.count();
  assert(count > 20);
  await rows.nth(Math.floor(count * .55)).evaluate(el => {
    el.scrollIntoView({block: "start"});
    scrollBy(0, 18);
  });
  await page.waitForFunction(n => {
    const data = JSON.parse(sessionStorage.getItem("folio.position") ?? "null");
    return data?.spot?.index > n;
  }, count * .35);
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("folio.position")!).spot.index as number);
  console.log(format, "bookmarked", saved);
  const source = await rows.nth(saved).locator(".source").textContent();
  assert(source);
  await page.addInitScript(({ saved, source }) => {
    window.bookmarkFrames = [];
    const probe = { frame() {
      const preview = document.querySelector(`[data-bookmark="${saved}"]`);
      const row = preview ?? document.querySelector(`#passages section[data-index="${saved}"]`);
      const rect = row?.getBoundingClientRect();
      const tools = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      const seen = !!rect && rect.height > 0 && rect.top < innerHeight && rect.bottom > tools &&
        row?.querySelector(".source")?.textContent === source;
      const paper = document.querySelector<HTMLInputElement>("#pdf-pane:not([hidden]) #page-number")?.value;
      window.bookmarkFrames.push({ ms: performance.now(), x: rect?.left, y: rect?.top, width: rect?.width, seen, paper,
        stage: preview ? "preview" : row ? "reading" : "loading" });
      if (performance.now() < 15_000 && window.bookmarkFrames.length < 600) requestAnimationFrame(probe.frame);
    } };
    requestAnimationFrame(probe.frame);
  }, {saved,source});
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => {
      const f = window.bookmarkFrames;
      return performance.getEntriesByName("folio.reader.restored").length && f.length >= 3 &&
        f.slice(-3).every(x => x.seen && x.stage === "reading");
    });
    const sample = await page.evaluate(() => {
      const frames = window.bookmarkFrames;
      const first = frames.findIndex(x => x.seen);
      const marks = Object.fromEntries(performance.getEntriesByType("mark").map(m => [m.name, m.startTime]));
      const visible = frames.filter(f => f.seen);
      const delta = (["x", "y", "width"] as const).map(axis => {
        const points = visible.map(f=>f[axis] ?? 0);
        return Math.max(...points) - Math.min(...points);
      });
      const pages = [...new Set(visible.map(f=>f.paper).filter(Boolean))];
      return { delta, pages, preview: marks["folio.reader.preview"], parsed: marks["folio.reader.parsed"], mounted: marks["folio.reader.mounted"],
        restored: marks["folio.reader.restored"], first: frames[first].ms, firstStage: frames[first].stage,
        blanksAfter: frames.slice(first).filter(x => !x.seen).length, frames };
    });
    results.push({round,...sample});
    console.log(format, count, saved, round, sample.firstStage, Math.round(sample.first),
      Math.round(sample.restored), "lost frames", sample.blanksAfter, "drift", sample.delta.map(Math.round), sample.pages);
    if (round === 1 && process.env.FOLIO_BOOK_SHOTS) await page.screenshot({path:resolve(out,format + ".png")});
  }
  return {format, sha256, count, saved, results};
}

try {
  const ctx = await launchInstalled(temp,dist,[],undefined,{skipNative:true});
  const errors: string[] = [];
  const data = [];
  try {
    await ctx.route(/^https?:/, route => { errors.push("unexpected remote request"); return route.abort(); });
    for (const file of files) {
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", err => errors.push(err.name));
      await page.setViewportSize({width:1280,height:900});
      try {
        data.push(await measure(page, file));
      } catch (error) {
        if (process.env.FOLIO_BOOK_SHOTS) await page.screenshot({path:resolve(out,"failed.png")});
        console.error(await page.evaluate(() => ({
          position: JSON.parse(sessionStorage.getItem("folio.position") ?? "null")?.spot,
          rows: document.querySelectorAll("#passages section").length,
          saved: !!sessionStorage.getItem("folio.activeBook"),
          scroll: scrollY,
          events: performance.getEntriesByType("mark").map(m => m.name),
          frames: window.bookmarkFrames?.slice(-3), count: window.bookmarkFrames?.length, errors: document.querySelector("#file-error")?.textContent?.length,
        })));
        throw error;
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
    const bundle = createHash("sha256").update(await readFile(resolve(dist,"extension/reader.js"))).digest("hex");
    await writeFile(resolve(out, "results.json"), JSON.stringify({bundle,version:ctx.browser()?.version(),rounds,errors,data},null,2));
  } finally { await ctx.close(); }
} finally { await rm(temp, {force:true, recursive:true}); }
