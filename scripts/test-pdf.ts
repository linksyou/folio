import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";

export async function pageReady(reader: Page, n: number) {
  await reader.waitForFunction(index => {
    const number = (document.getElementById("page-number") as HTMLInputElement).value;
    return Number(number) === index && (document.querySelector<HTMLCanvasElement>("#pdf-paper canvas")?.width ?? 0) >= 200;
  }, n);
}

export async function verifyPages(reader: Page) {
  const pane = reader.locator("#pdf-pane");
  await pageReady(reader, 1);
  await reader.locator("#prev-page:disabled").waitFor();
  await reader.locator("#next-page").click();
  await pageReady(reader, 2);
  assert.equal(await reader.locator("#passages [data-linked]").getAttribute("data-index"), "1");
  const number = reader.locator("#page-number");
  await number.fill("001");
  await number.press("Enter");
  await pageReady(reader, 1);
  await reader.locator("#zoom-page").click();
  assert(await reader.locator("#pdf-scroll").evaluate(e => e.scrollWidth > e.clientWidth));
  await reader.locator("#zoom-page").click();
  await reader.locator("#passages .source").last().click();
  await pageReady(reader, 2);
  await reader.locator("#pdf-paper i").first().waitFor();
  await reader.locator("#original").click();
  assert(!(await pane.isVisible()));
  await reader.locator("#original").click();
  await reader.locator("#pdf-paper canvas").waitFor();
  await reader.locator("#find-open").click();
  await reader.locator("#find-text").fill("ferry");
  await pageReady(reader,2);
  await reader.keyboard.press("Escape");
  await reader.setViewportSize({width:320,height:690});
  await pane.waitFor({state:"hidden"});
  await reader.locator("#original").click();
  await reader.locator("#pdf-paper canvas").waitFor();
  assert(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await reader.setViewportSize({width:1280,height:900});
}

export async function verifyExport(reader: Page, page: string, out: string) {
  assert(page.includes("静谧的清晨") && page.includes("The ferry arrives at seven."));
  const path = resolve(out, "lake.html");
  await writeFile(path, page);
  const copy = await reader.context().newPage();
  try {
    const remote: string[] = [];
    await copy.route(/^https?:/u, route => { remote.push(route.request().url()); return route.abort(); });
    await copy.goto(pathToFileURL(path).href);
    assert.equal(await copy.locator("script,iframe,link,object").count(),0);
    assert.equal(await copy.locator("img").count(),2);
    assert(await copy.locator("img").evaluateAll(images =>
      images.every(el => el instanceof HTMLImageElement && el.naturalWidth >= 1000)));
    assert((await copy.pdf({path: resolve(out,"lake.pdf")})).length > 10_000);
    assert.deepEqual(remote,[]);
  } finally { await copy.close(); }
}

export async function verifyLongPdf(reader: Page, path: string, snap: (name: string) => string) {
  const t0 = performance.now();
  await reader.locator("#file").setInputFiles(path);
  await reader.locator("#pdf-paper canvas").waitFor({timeout: 30_000});
  await pageReady(reader, 1);
  const firstPaint = Math.round(performance.now() - t0);
  const sources = reader.locator("#passages .source");
  const labels = await reader.locator("#passages .location").count();
  assert(labels >= 3);
  const rows = await sources.count();
  const sample = await sources.allTextContents();
  if (sample[0].startsWith("Exact Results in Stochastic")) {
    assert.deepEqual(sample.slice(3,10).map(t => t.slice(0,6)),
      ["We con", "I. INT", "Active", "The si", "A thir", "In thi", "As a s"]);
    assert.match(sample[6], /individual/iu);
  }
  await reader.locator("#pdf-paper i").first().waitFor();
  const box = await sources.nth(3).boundingBox();
  if (box) await sources.nth(3).click({position:{x:4,y:4}});
  await reader.screenshot({path:snap("pdf-preview")});
  const index = await reader.locator("#passages [data-linked]").getAttribute("data-index");
  await reader.locator("#pdf-paper").click({position:{x:110,y:60}});
  assert.notEqual(await reader.locator("#passages [data-linked]").getAttribute("data-index"), index);
  await reader.locator("#next-page").click();
  await pageReady(reader,2);
  const number = reader.locator("#page-number");
  if (await reader.locator(".pdf-formula").count() && labels > 9) {
    await number.fill("9");
    await number.press("Enter");
    await pageReady(reader,9);
    const diagram = reader.locator(".pdf-formula canvas").first();
    await diagram.waitFor();
    await reader.screenshot({path:snap("pdf-formula")});
  }
  await number.fill(String(labels));
  await number.press("Enter");
  await pageReady(reader,labels);
  await reader.locator("#next-page:disabled").waitFor();
  await number.fill("1");
  await number.press("Enter");
  await pageReady(reader,1);
  await reader.setViewportSize({width:390,height:844});
  await reader.locator("#pdf-pane").waitFor({state:"hidden"});
  await reader.locator("#original").click();
  await pageReady(reader,1);
  await reader.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  await reader.screenshot({path:snap("pdf-compact")});
  assert(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await reader.setViewportSize({width:1280,height:900});
  console.log(JSON.stringify({labels,rows,firstPaint}));
}
