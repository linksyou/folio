/** Optional read-only smoke test. No extension, account, model, stored article or authentication data. */
import { samples } from "./site-samples.js";
import { chromium } from "playwright";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";

const code = await build({ entryPoints: ["src/extension/page/extract.ts"], bundle: true, write: false,
  format: "iife", globalName: "FolioReader" });
const sites = process.env.FOLIO_SITE_MATRIX ? samples : [
  ["https://github.com/linksyou/folio", "article.markdown-body"],
  ["https://news.ycombinator.com/", ".titleline"],
  ["https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise", "main.layout__content:has(.reference-layout__body), main article, main .reference-layout__content, main .main-page-content"],
] as const;
const results: unknown[] = [];
const browser = await chromium.launch({ executablePath: process.env.FOLIO_BROWSER_EXECUTABLE, channel: process.env.FOLIO_BROWSER_CHANNEL ?? undefined });
try {
  for (const spec of sites) {
    const [url, selector] = spec.length===3 ? [spec[1],spec[2]] : spec;
    const ctx = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" });
    try {
      const page = await ctx.newPage();
      await ctx.route("**/*", route => {
        const r = route.request();
        return (r.resourceType() === "document" && r.isNavigationRequest() && r.frame() === page.mainFrame() ||
          r.resourceType() === "stylesheet") && r.url().startsWith("https:") ? route.continue() : route.abort();
      });
      const status = (await page.goto(url, { waitUntil: "domcontentloaded", timeout: 27000 }))?.status();
      if (status !== 200) { results.push({ url, status, checked: false }); continue; }
      await page.waitForLoadState("load", { timeout: 5000 }).catch(() => {});
      await page.evaluate(code.outputFiles[0].text + "\nwindow.FolioReader = FolioReader; void 0;");
      const metrics = await page.evaluate(selector => {
        const reader = (window as unknown as { FolioReader: typeof import("../src/extension/page/extract.js") }).FolioReader;
        const ranges = reader.collectRanges(document);
        return {
          landmarks: document.querySelectorAll(selector).length, extracted: ranges.length,
          inLandmarks: ranges.filter(r => r.element.closest(selector)).length,
          disallowed: ranges.filter(r => r.element.closest('nav,textarea,input,form,pre,button,script,[role="button"]')).length,
          stale: ranges.filter(r => !reader.rangeStillMatches(r)).length,
        };
      }, selector);
      results.push({ url, status, checked: metrics.inLandmarks >= 2 && !metrics.disallowed && !metrics.stale, ...metrics });
    } catch (e) { results.push({ url, checked: false, error: String(e).split("\n")[0] }); }
    finally {
      await ctx.close();
      if(process.env.FOLIO_SITE_MATRIX) console.log(JSON.stringify(results.at(-1)));
    }
  }
} finally { await browser.close(); }
await mkdir("test-results", { recursive: true });
await writeFile("test-results/public-sites.json", JSON.stringify({ sampledAt: new Date(), results }, null, 2));
console.log(results);
if (results.some(r => !(r as { checked: boolean }).checked)) process.exitCode = 1;
