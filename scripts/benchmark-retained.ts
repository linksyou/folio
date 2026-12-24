/** Mechanical cache checks and a diagnostic for unchanged, ambiguous sentences.
 * For use with a caller-started, keyless loopback model only. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";

const examples = [
  ["They made their way to the bank.", "The couple needed a loan for a house.", "Water was running high after the heavy rain."],
  ["The current was too strong.", "Our boat almost capsized in the rapids.", "We connected an ammeter in series with the motor."],
  ["She checked the draft.", "The manuscript was not ready to publish.", "A cold wind was coming through a crack in the door."],
  ["The port was closed.", "No ships could unload their containers.", "A firewall was blocking incoming network connections."],
  ["It was a close match.", "Both teams scored twice before the penalty shootout.", "We compared the new fabric with the faded armchair."],
  ["We checked the seal.", "The aquarium had just taken in an injured marine mammal.", "Liquid was leaking from the lid of the jar."],
];
const guard = "The morning train left for the mountains just after sunrise.";
const passages = [...examples.flat(), guard];
const dist = resolve(process.env.FOLIO_TEST_DIST ?? "dist");
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const out = resolve(process.env.FOLIO_CONTEXT_OUTPUT ?? "test-results/retained");
await mkdir(out, { recursive: true });
const content = createHash("sha256").update(await readFile(resolve(dist, "extension/content.js"))).digest("hex");
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", passages);

async function profile(first: number) {
  const dir = await mkdtemp(resolve(tmpdir(), "folio-references-"));
  const context = await launchInstalled(dir, dist).catch(async error => {
    await rm(dir, { recursive: true, force: true });
    throw error;
  });
  try {
    const html = examples.map(([target], i) =>
      `<article><p data-lead>${examples[i][first]}</p><p>${target}</p></article>`).join("");
    await context.route("https://folio.test/**", route => route.fulfill({ contentType: "text/html",
      body: `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><main>${html}<article><p>${guard}</p></article></main></html>` }));
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const saved = await popup.evaluate(settings => chrome.runtime.sendMessage({
      type: "host.request", command: { type: "settings.save", settings },
    }), { provider: "custom", chatgptModel: "", customBaseUrl: tap.url, customModel: model, targetLanguage: "zh-CN" });
    assert(saved.ok);
    const page = await context.newPage();
    await page.goto("https://folio.test/short-stories");
    await page.bringToFront();
    await popup.reload();
    await popup.waitForFunction(name => document.querySelector("#connection-summary")?.textContent?.includes(name), model);
    const button = popup.locator("#start");
    const click = () => button.evaluate((b: HTMLElement) => b.click());
    const wait = (...labels: string[]) => popup.waitForFunction(values =>
      values.includes(document.querySelector("#start:enabled")?.textContent?.trim() ?? ""), labels, { timeout: 90_000 });
    const steps: { lead: number; texts: string[]; calls: typeof tap.calls; targeted: boolean[] }[] = [];
    const second = 3 - first;
    for (const lead of [first, second, second, first]) {
      if (steps.length) {
        await click();
        await wait("翻译此页", "翻译正文");
        assert.equal(await page.locator(".folio-translation").count(), 0);
        if (steps.at(-1)?.lead !== lead) {
          await page.locator("[data-lead]").evaluateAll((rows, text) => {
            rows.forEach((row, i) => { row.firstChild!.nodeValue = text[i]; });
          }, examples.map(row => row[lead]));
        }
      }
      const start = tap.calls.length;
      await wait("翻译此页", "翻译正文");
      await click();
      await page.waitForFunction(count =>
        document.querySelectorAll("article p .folio-translation:not([aria-busy])").length === count,
        examples.length * 2 + 1, { timeout: 90_000 });
      await wait("恢复原文");
      const texts = await page.locator("article p").evaluateAll(rows =>
        rows.map(row => row.querySelector(".folio-translation:not([aria-busy])")?.textContent ?? ""));
      const calls = tap.calls.slice(start);
      const submitted = new Set(calls.flatMap(call => call.ids));
      const targeted = examples.map((_, i) => submitted.has(i * 3));
      steps.push({ lead, texts, calls, targeted });
      await writeFile(resolve(out, `order-${first}.json`),
        JSON.stringify({ content, model, browser: context.browser()?.version(), passages, steps }, null, 2));
      console.log(first, lead, texts.filter(Boolean).length, calls.length, targeted.filter(Boolean).length);
      assert.equal(texts.filter(Boolean).length, examples.length * 2 + 1);
      if (steps.length > 1) assert(!submitted.has(passages.length - 1));
      if (steps.length > 2) assert.equal(calls.length, 0);
    }
    return steps[1].targeted.filter(Boolean).length;
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
}

try {
  const changed = [await profile(1), await profile(2)];
  if (!process.argv.includes("--observe")) assert.deepEqual(changed, [examples.length, examples.length]);
} finally { tap.close(); }
