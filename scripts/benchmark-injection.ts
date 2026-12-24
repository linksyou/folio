/** Two isolated extension IDs in one headless browser. Measure injection only.
 * No host, accounts or translation. Fixtures have permission on folio.test. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";

const rounds = Number(process.env.FOLIO_BENCHMARK_ROUNDS || 20);
assert(Number.isSafeInteger(rounds) && rounds >= 1);
const base = process.env.FOLIO_TEST_BASE_DIST;
assert(base);
const temp = await mkdtemp(resolve(tmpdir(), "folio-entries-"));
try {
  const sources = await Promise.all([base,process.env.FOLIO_TEST_DIST || "dist"].map(async (folder, i) => {
    const path = resolve(temp, i ? "candidate" : "baseline");
    await mkdir(path);
    const data = await readFile(resolve(folder,"extension/content.js"));
    await writeFile(resolve(path,"content.js"),data);
    const script = "fixture" + i + ".js";
    await writeFile(resolve(path,script),"chrome.runtime.onInstalled.addListener(() => {});");
    await writeFile(resolve(path,"manifest.json"),JSON.stringify({
      name:"Folio benchmark " + i, version:"1.0", manifest_version:3,
      background: {service_worker:script}, permissions:["scripting","storage"],host_permissions:["https://folio.test/*"],
    }));
    return {path, script, bytes:data.length, sha256:createHash("sha256").update(data).digest("hex")};
  }));
  const paths = sources.map(s=>s.path).join(",");
  const context = await chromium.launchPersistentContext(resolve(temp,"profile"), {
    channel:process.env.FOLIO_BROWSER_CHANNEL || "chromium", executablePath:process.env.FOLIO_BROWSER_EXECUTABLE,
    headless:true, args:[`--disable-extensions-except=${paths}`, `--load-extension=${paths}`],
  });
  try {
    await context.route("**/*",route=>route.fulfill({contentType:"text/html",body:
      '<!doctype html><html lang="en"><main>' + '<p>The tide is rising along the shore.</p>'.repeat(100) + '</main></html>'}));
    const page = context.pages()[0] ?? await context.newPage();
    const workers = await Promise.all(sources.map(({script}) => {
      const match = (w: {url():string})=>w.url().endsWith("/"+script);
      return context.serviceWorkers().find(match) ?? context.waitForEvent("serviceworker",{predicate:match,timeout:7000});
    }));
    const rows = [];
    for (let round=0; round<rounds; ++round) {
      for (const i of round%2 ? [1,0] : [0,1]) {
        await page.goto(`https://folio.test/article/${i}/${round}`);
        const values = await workers[i].evaluate(async () => {
          const [tab] = await chrome.tabs.query({url:"https://folio.test/*"});
          const samples = [];
          for (let n=0; n<2; ++n) {
            const start = performance.now();
            const [injection] = await chrome.scripting.executeScript({target:{tabId:tab.id!},files:["content.js"]});
            samples.push(performance.now()-start);
            if (!injection.documentId) throw Error("No result");
          }
          return samples;
        });
        await page.waitForSelector("style[data-folio-style]", {state:"attached",timeout:3000});
        assert.equal(await page.locator("style[data-folio-style]").count(),1);
        rows.push({round,variant:i ? "candidate":"baseline",fresh:values[0],again:values[1]});
      }
    }
    await mkdir("test-results",{recursive:true});
    await writeFile("test-results/injection.json",JSON.stringify({
      browser:context.browser()?.version(), sources:sources.map(({bytes,sha256})=>({bytes,sha256})),rows,
    },null,2));
  } finally { await context.close(); }
} finally { await rm(temp,{recursive:true,force:true}); }
