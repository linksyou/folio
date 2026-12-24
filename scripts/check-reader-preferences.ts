import assert from "node:assert/strict";
import type { Page } from "playwright";

/** The first reader already has a translated document in two-column mode. */
export async function checkReaderPreferences(reader: Page) {
  const size = reader.locator("#normal-size");
  await reader.locator("#typeset").click();
  await reader.locator("#larger").click();
  await reader.locator("#larger").click();
  assert.equal(await size.textContent(), "120%");
  await reader.locator("#larger").press("Escape");
  await reader.waitForFunction(async () => {
    const prefs = await chrome.storage.local.get(["folio.readerZoom", "folio.readerColumns"]);
    return prefs["folio.readerZoom"] === 120 && prefs["folio.readerColumns"] === undefined;
  });
  // A split preference left behind by a previous release must not change a fresh book.
  await reader.evaluate(() => chrome.storage.local.set({ "folio.readerColumns": true }));
  const second = await reader.context().newPage();
  try {
    await second.goto(reader.url());
    await second.locator("#file").setInputFiles({
      name: "new.txt", mimeType: "text/plain", buffer: Buffer.from("No connection needed to preview."),
    });
    await second.waitForFunction(() => document.documentElement.style.getPropertyValue("--zoom") === "1.2"
      && document.querySelector("#columns")?.getAttribute("aria-pressed") === "false");
    assert.equal(await second.locator("#keep-book").isChecked(), false);
    assert.equal(await second.locator("#bilingual").getAttribute("aria-pressed"), "true");
    await second.locator("#typeset").click();
    await second.locator("#normal-size").click();
    await second.waitForFunction(async () => (await chrome.storage.local.get("folio.readerZoom"))["folio.readerZoom"] === 100);
    assert.equal(await size.textContent(), "120%", "a new reader must not reflow an open book");
    await second.reload();
    await second.waitForFunction(() => document.documentElement.style.getPropertyValue("--zoom") === "1");
    assert(await second.locator("#welcome").isVisible(), "zoom does not opt in to retaining a file");
  } finally {
    await second.close();
    await reader.evaluate(() => chrome.storage.local.remove("folio.readerColumns"));
  }
  await reader.locator("#typeset").click();
  await size.click();
  await size.press("Escape");
  assert.equal(await size.textContent(), "100%");
  assert.equal(await reader.locator("#columns").getAttribute("aria-pressed"), "true");
}
