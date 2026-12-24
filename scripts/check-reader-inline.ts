import assert from "node:assert/strict";
import { markdownFile } from "../src/extension/files/markdown.js";
import type { FileActions } from "./check-files.js";
import { fits, pass } from "./reading-checks.js";

const guide = [
  ["# The colour of water", "水的颜色"],
  ["Start with the [colour chart](https://folio.test/chart). Keep the **shadows** warm.",
    "从⟪FOLIO:0⟫色卡⟪FOLIO:1⟫开始，让⟪FOLIO:2⟫暗部⟪FOLIO:3⟫保留暖意。"],
  ["Try `#3B716E` for the water. Leave a little *paper* showing through.",
    "水面试试 ⟪FOLIO:0⟫，让⟪FOLIO:1⟫纸色⟪FOLIO:2⟫透出来一点。"],
  ["The light changes before the paint dries.", "颜料未干，光已经变了。"],
];

export async function checkReaderInline({ reader, worker, pick, calls, translate, download }: FileActions) {
  const article = guide.map(([line]) => line).join("\n\n");
  const prepared = markdownFile(article);
  await worker.evaluate(pairs => Object.assign(nativeFixture.dictionary, pairs),
    Object.fromEntries(prepared.passages.map((item, i) => [item.input, guide[i][1]])));
  await pick("Watercolour.md", article);
  const text = reader.locator("#passages");
  const link = text.locator(".result a");
  const url = "https://folio.test/chart";
  assert.equal(await text.locator(".source a").getAttribute("href"), url);
  await translate();
  const before = (await calls()).length;
  assert.equal(await link.textContent(), "色卡");
  assert.equal(await link.getAttribute("href"), url);
  assert.deepEqual(await text.locator("strong").allTextContents(), ["shadows", "暗部"]);
  assert.deepEqual(await text.locator("em").allTextContents(), ["paper", "纸色"]);
  assert.deepEqual(await text.locator("code").allTextContents(), ["#3B716E", "#3B716E"]);
  await fits(reader, 1280, 860, "light", "watercolour");
  await fits(reader, 320, 740, "dark", "watercolour-320");
  const input = reader.locator("#find-text");
  await reader.locator("#find-open").click();
  for (const query of ["the colour chart. Keep", "色卡开始，让暗部", "#3B716E for", "面试试 #3B716E"]) {
    await input.fill(query);
    assert.equal(await reader.locator("#find-count").innerText(), "1 / 1");
    assert.equal(await reader.evaluate(() => [...CSS.highlights.get("found")!][0].toString()), query);
  }
  await input.press("Escape");
  await reader.setViewportSize({width:1280,height:900});
  await reader.locator("#translation-only").click();
  assert(await text.locator(".source a").isHidden());
  assert(await link.isVisible());
  const nextTab = reader.context().waitForEvent("page");
  await link.click();
  const destination = await nextTab;
  try {
    await destination.waitForURL(url);
    assert(await destination.evaluate(() => !window.opener && !document.referrer));
  } finally { await destination.close(); }
  await reader.bringToFront();
  assert((await download()).includes("[色卡](" + url + ")"));
  await reader.locator("#bilingual").click();
  assert.equal((await calls()).length, before);

  await pick("Paths.md", [
    "Read the [guide](https://folio.test/intro) **before leaving**.",
    "Read this [file](file:///private), [page](/here), [data](data:text/plain,abc), [account](https://user@folio.test/), [local](javascript:void) or [address](https://folio.test/\\abc).",
    "Do not open `<a href='https://folio.test/'>` inside code.",
  ].join("\n\n"));
  assert.deepEqual(await text.locator("a").evaluateAll(links => links.map(a => a.getAttribute("href"))),
    ["https://folio.test/intro"]);
  assert.equal(await text.locator("code").textContent(), "<a href='https://folio.test/'>");
  await pick("Simple.md", "Read the [guide](https://folio.test/intro) **before leaving**.");
  assert.equal(await text.locator("a").innerText(), "guide");
  assert.equal(await text.locator("strong").innerText(), "before leaving");
  await reader.emulateMedia({colorScheme:"light"});
  pass("reader · local Markdown links, code, emphasis and cross-node find with no new requests");
}
