import assert from "node:assert/strict";
import type { Page } from "playwright";

interface BookmarkGate { waiting?: boolean; release?: () => void }

/** Hold the original file read in this one tab. A restored bookmark must be
 * readable from the saved window before parsing or network activity. */
export async function checkBookmarkPreview(page: Page, snapshot: string) {
  const index = 1701;
  const row = page.locator(`section[data-index="${index}"]`);
  const original = await row.locator(".source").textContent();
  const result = await row.locator(".result").textContent();
  assert(original && result);
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer;
    const gate = (window as unknown as { bookmark: BookmarkGate }).bookmark = {} as BookmarkGate;
    File.prototype.arrayBuffer = async function() {
      if (this.name === "Reading.md") {
        gate.waiting = true;
        await new Promise<void>(resolve => { gate.release = resolve; });
      }
      return read.call(this);
    };
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => (window as unknown as { bookmark: BookmarkGate }).bookmark.waiting);
  try {
    const preview = page.locator(`#reading[inert] [data-bookmark="${index}"]`);
    assert.equal(await preview.count(), 1, "resume should show the bookmarked paragraph before parsing");
    assert.equal(await preview.locator(".source").textContent(), original);
    assert.equal(await preview.locator(".result").textContent(), result);
    assert.equal(await page.locator("#opening").isVisible(), false);
    const box = await preview.boundingBox();
    assert(box && box.y < 110 && box.y + box.height > 54, "the bookmark is outside the screen");
    await page.screenshot({ path: snapshot });
  } finally {
    await page.evaluate(() => (window as unknown as { bookmark: BookmarkGate }).bookmark.release!());
  }
  await page.locator("#download").waitFor();
  assert.equal(await page.locator("[data-bookmark]").count(), 0);
  assert.equal(await row.locator(".result").textContent(), result);
}

/** The second frame of bookmark alignment must not undo a newer navigation.
 * Trigger a browser-style jump as soon as the full reader is interactive. */
export async function checkJumpOnOpen(page: Page) {
  const target = 901;
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => (window as unknown as { bookmark: BookmarkGate }).bookmark.waiting);
  await page.evaluate(index => {
    const observer = new MutationObserver(() => {
      const line = document.querySelector<HTMLElement>('section[data-index="' + index + '"]');
      if (!line || document.querySelector<HTMLElement>("#download")?.hidden ||
          !performance.getEntriesByName("folio.reader.restored").length) return;
      observer.disconnect();
      line.scrollIntoView();
      window.scrollBy(0,18);
      performance.mark("test.jump");
    });
    observer.observe(document.body, {childList:true, attributes:true, subtree:true});
    (window as unknown as { bookmark: BookmarkGate }).bookmark.release!();
  }, target);
  await page.waitForFunction(() => !!performance.getEntriesByName("test.jump").length);
  await page.waitForFunction(index => JSON.parse(sessionStorage.getItem("folio.position") ?? "null")?.spot?.index === index, target);
  const box = await page.locator('section[data-index="' + target + '"]').boundingBox();
  assert(box && box.y < 110 && box.y + box.height > 54, "The new destination left the viewport");
}
