import assert from "node:assert/strict";
import type { Page } from "playwright";

/** The extension permission check is stubbed. Rendering, parsing and storage
 * use the real browser APIs, including structured cloning of the input file. */
export async function checkBookLayout(page: Page, capture: (state: string) => Promise<void>) {
  const start = "https://folio.test/reader.html?shelf";
  await page.goto(start);
  const titles = ["Letters from the northern islands — Spring.txt", "海风经过走廊的下午 · 校订稿.md"];
  const menu = page.locator("#file-menu summary");
  for (const [index, name] of titles.entries()) {
    const source = index ? "# The corridor\n\nI walked past the window." : "The boat came in an hour before dawn.";
    await page.locator("#file").setInputFiles({name, mimeType:"text/plain", buffer:Buffer.from(source)});
    await page.locator("#filename").filter({hasText:name}).waitFor();
    await menu.tap();
    await page.locator("#keep-book").check();
    await page.waitForFunction(() => !!sessionStorage.getItem("folio.activeBook") ||
      document.querySelector("#keep-note.problem"));
    assert(await page.evaluate(() => !!sessionStorage.getItem("folio.activeBook")),
      (await page.locator("#keep-note").textContent()) ?? "missing book");
    await page.waitForFunction(() => !document.querySelector<HTMLInputElement>("#keep-book")?.disabled &&
      !document.querySelector("[data-saving]"));
    await menu.tap();
  }
  await page.goto(start + "-home");
  const books = page.locator("#recent-list .book-open");
  await books.first().waitFor();
  assert.equal(await books.count(), 2);
  await capture("books");
  await page.locator("#recent-list .book-remove").first().tap();
  const undo = page.locator("#recent-list .text-button");
  await undo.waitFor();
  await capture("books-confirm");
  await undo.tap();
  await books.last().tap();
  await page.locator("#filename").filter({hasText:titles[0]}).waitFor();
  await menu.tap();
  await page.locator("#shelf-open").tap();
  const next = page.locator("#shelf-list .book-open:enabled");
  await next.waitFor();
  await capture("books-switch");
  await next.tap();
  await page.locator("#filename").filter({hasText:titles[1]}).waitFor();
  assert(!await page.locator("#shelf").isVisible());
}
