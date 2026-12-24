/** Point FOLIO_REAL_PDF at a public sample. No account, existing profile or remote model. */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";
import { pageReady } from "./test-pdf.js";

const file = process.env.FOLIO_REAL_PDF;
assert(file?.endsWith(".pdf") && file, "A public PDF fixture is required");
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const out = resolve(process.env.FOLIO_PDF_OUTPUT ?? "test-results/local-pdf");
await mkdir(out, { recursive: true });
const dir = await mkdtemp(resolve(tmpdir(), "folio-pdf-"));
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", []);
const details: Record<string, unknown> = { model, calls: tap.calls };
try {
  const ctx = await launchInstalled(dir, "dist");
  try {
    const reader = await ctx.newPage();
    reader.setDefaultTimeout(45_000);
    const errors: string[] = [];
    reader.on("pageerror", e => errors.push(e.message));
    details.errors = errors;
    reader.on("request", r => {if (/^https?:/u.test(r.url())) errors.push("unexpected subresource");});
    await reader.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const configured = await reader.evaluate(settings => chrome.runtime.sendMessage({
      type:"host.request", command:{type:"settings.save", settings}
    }), {provider:"custom", chatgptModel:"", customBaseUrl:tap.url, customModel:model, targetLanguage:"zh-CN"});
    assert(configured.ok, configured.error?.message);
    await reader.goto(`chrome-extension://${EXTENSION_ID}/reader.html`);
    await reader.setViewportSize({width:1440,height:960});
    const shot = (name: string) => reader.screenshot({path:resolve(out,name + ".png")});
    const loadStart = Date.now();
    await reader.locator("#file").setInputFiles(file!);
    await reader.locator("#page-number").waitFor();
    await pageReady(reader,1);
    details.opened = Date.now() - loadStart;
    assert.equal(tap.calls.length,0);
    details.total = await reader.locator(".source").count();
    details.figures = await reader.locator(".pdf-formula").count();
    details.pages = await reader.locator(".location").count();
    const start = await reader.evaluate(() => {
      const started = Date.now();
      document.querySelector<HTMLButtonElement>("#translate")!.click();
      return started;
    });
    await reader.waitForFunction(() => /\p{Script=Han}/u.test(document.querySelector(".result")?.textContent ?? ""));
    details.first = Date.now() - start;
    await reader.locator('#passages [data-state="done"]').nth(2).waitFor({timeout: 120_000});
    await shot("first");
    const number = reader.locator("#page-number");
    if (Number(details.pages) > 9) {
      await number.fill("9");
      await number.press("Enter");
      await pageReady(reader,9);
      await reader.locator(".pdf-formula canvas").first().waitFor();
      await shot("formula");
    }
    await reader.waitForFunction(() => {
      const button = document.querySelector<HTMLButtonElement>("#translate")!;
      return button.hidden || button.textContent !== "停止";
    }, undefined, {timeout: 1_800_000});
    details.ms = Date.now() - start;
    details.timing = await reader.locator("#file-progress").getAttribute("title");
    details.counts = await reader.locator("#file-progress").innerText();
    const problem = await reader.locator("#next-failed").isVisible();
    const partial = !(await reader.locator("#download").isVisible());
    details.partial = partial;
    if (problem) details.failed = await reader.locator("#next-failed").innerText();
    const completed = tap.calls.length;
    const rows = await reader.locator("#passages section").evaluateAll(items => items.map(el => ({
      state: el.getAttribute("data-state"), source: el.querySelector(".source")?.textContent, result: el.querySelector(".result")?.textContent,
    })));
    await writeFile(resolve(out,"rows.json"), JSON.stringify(rows));
    await shot("page-final");
    await number.fill("1");
    await number.press("Enter");
    await pageReady(reader,1);
    await reader.evaluate(() => window.scrollTo(0,0));
    await shot("first-final");
    await reader.locator("#translation-only").click();
    await shot("translation-only");
    await reader.locator("#bilingual").click();

    // Abort a multi-page export as soon as the progress button is visible,
    // then verify a retry and a print to PDF with no further inference.
    async function download() {
      if (partial) await reader.locator("#file-menu summary").click();
      await reader.locator(partial ? "#download-partial" : "#download").click();
    }
    let downloads = 0;
    reader.on("download", () => { downloads++; });
    await download();
    await reader.locator("#cancel-export").click();
    await reader.locator("#cancel-export").waitFor({state:"hidden"});
    assert.equal(downloads,0);
    const event = reader.waitForEvent("download");
    await download();
    const saved = await event;
    assert(saved.suggestedFilename().endsWith(".html"));
    const path = resolve(out,"offline.html");
    await saved.saveAs(path);
    assert.equal(downloads,1);
    const copy = await ctx.newPage();
    const {pathToFileURL} = await import("node:url");
    await copy.route(/^https?:/u, route => { errors.push("unexpected network access"); return route.abort(); });
    await copy.goto(pathToFileURL(path).href);
    assert.equal(await copy.locator("section > img").count(), Number(details.pages));
    assert.equal(await copy.locator("img.formula").count(), Number(details.figures));
    assert(await copy.locator("img").evaluateAll(images => images.every(i => i instanceof HTMLImageElement && i.naturalWidth)));
    await copy.pdf({path:resolve(out,"printed.pdf"),format:"A4",margin:{top:"15mm",bottom:"15mm",left:"15mm",right:"15mm"}});
    assert.deepEqual(errors, []);
    assert.equal(tap.calls.length, completed);
    details.exports = "cancel and retry, offline HTML + PDF";
    console.log({...details, calls:completed});
  } finally { await ctx.close(); }
} finally {
  tap.close();
  await writeFile(resolve(out,"stats.json"),JSON.stringify(details,null,2));
  await rm(dir, {recursive:true,force:true});
}
