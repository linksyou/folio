/** Interleave two source trees in one browser. Each test uses an isolated
 * context with an in-memory document and fixed, local text. */
import { chromium } from "playwright";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { streams, type StreamCase, type updateStream } from "../tests/browser/update-stream.js";
import { changes, type UpdateCase, type updateBurst } from "../tests/browser/update-burst.js";

const streaming = process.argv.includes("--stream");
const base = process.env.FOLIO_BENCHMARK_SOURCE;
const rounds = Number(process.env.FOLIO_BENCHMARK_ROUNDS ?? 5);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error("Expected positive FOLIO_BENCHMARK_ROUNDS");
const subjects = base ? [base,"."] : ["."];
const bundles = await Promise.all(subjects.map(async source => {
  const bundle = await build({entryPoints:[streaming ? "tests/browser/update-stream.ts" : "tests/browser/update-burst.ts"],bundle:true,write:false,
    format:"iife",globalName:"updates",target:"chrome120",plugins:[{name:"subject",setup(build) {
      build.onResolve({filter:/\/src\/extension\/page\/PageTranslator\.js$/},() =>
        ({path:resolve(source,"src/extension/page/PageTranslator.ts")}));
    }}]});
  return bundle.outputFiles[0].text;
}));
const rows = [];
await mkdir("test-results",{recursive:true});
const browser = await chromium.launch({headless:true,executablePath:process.env.FOLIO_BROWSER_EXECUTABLE});
try {
  for (let round=1; round<=rounds; round++) {
    const order = bundles.map((_,i)=>i);
    if (round % 2 === 0) order.reverse();
    for (const mode of streaming ? streams : changes) for (const only of [false,true]) for (const index of order) {
      const context = await browser.newContext({viewport:{width:1280,height:900}});
      try {
        await context.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<!doctype html><html lang=en><body></body></html>"}));
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror",e=>errors.push(e.message));
        await page.goto("https://folio.test/article");
        await page.addScriptTag({content:bundles[index]});
        const data = await page.evaluate(async (opts: UpdateCase | StreamCase) => {
          const {updates} = window as unknown as {updates:{updateBurst:typeof updateBurst; updateStream?:typeof updateStream}};
          return updates.updateStream ? updates.updateStream(opts as StreamCase) : updates.updateBurst(opts as UpdateCase);
        }, {mode,only,count:streaming ? 22 : 1000});
        if (errors.length) throw Error(errors.join("\n"));
        const version = subjects[index] === "." ? "candidate" : "baseline";
        rows.push({round,version,...data});
        console.log(round,version,mode,only,data.requests,
          "cancelled" in data ? [data.cancelled,data.finalDispatch,data.finalResult] : [data.checkMs.toFixed(1),data.allMs.toFixed(1),data.longTasks]);
        await writeFile(streaming ? "test-results/streams.json" : "test-results/updates.json", JSON.stringify({
          version:browser.version(), source:"fixed", scope:streaming ? "22 edits; simulated response after at least 70 ms" : "1000 paragraphs; checkMs after writes until microtask, allMs including writes and discovery",rows,
        }, null, 2) + "\n");
      } finally { await context.close(); }
    }
  }
} finally { await browser.close(); }
