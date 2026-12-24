import assert from "node:assert/strict";
import type { Page } from "playwright";

/** Both occurrences are in one paragraph taller than the viewport. A row
 * highlight alone tells us nothing about whether the reader can see a word. */
export async function checkReaderSearch(page: Page, capture: () => Promise<void>) {
  await page.goto("https://folio.test/reader.html");
  const prose = "Beyond the tide pools, a narrow path follows the water towards the headland. ".repeat(30);
  await page.locator("#file").setInputFiles({
    name: "Coast.txt", mimeType: "text/plain",
    buffer: Buffer.from("Harbour. " + prose + "The inner harbour is still. " + prose),
  });
  await page.locator("#find-open").tap();
  const field = page.locator("#find-text");
  await field.fill("harbour");
  const count = page.locator("#find-count");
  assert.equal(await count.textContent(), "1 / 2");
  for (const [key, expected] of [["Enter", 2], ["Shift+Enter", 1], ["Shift+Enter", 2]] as const) {
    await field.press(key);
    assert.equal(await count.textContent(), expected + " / 2");
    const box = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const range = CSS.highlights.get("found")?.values().next().value as Range;
      const { top, bottom } = range.getBoundingClientRect();
      return { top, bottom, inset: document.querySelector("header")!.getBoundingClientRect().bottom,
        height: innerHeight, text: String(range) };
    });
    assert.equal(box.text, expected === 2 ? "harbour" : "Harbour");
    assert(box.top >= box.inset && box.bottom <= box.height, "match outside visible area " + JSON.stringify(box));
    assert(await field.evaluate(el => document.activeElement === el));
  }
  await capture();
  await field.press("Escape");
  assert(await page.locator("#find-open").evaluate(el => document.activeElement === el));
}
