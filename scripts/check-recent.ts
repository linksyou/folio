import assert from "node:assert/strict";
import type { Page } from "playwright";
import { checkBookStorage } from "./check-book-storage.js";
import { fits, pass, snap } from "./reading-checks.js";

const titles = ["The upper room.txt", "Water & Light.srt", "海风经过走廊的下午.md"];
const excerpt = [
  "A curtain moved, though the room was still.",
  "I crossed to the open window and looked down at the boats.",
  "On the stairs a footstep paused.",
  "Someone had brought a bowl of summer pears.",
  "We ate them at the window, catching the juice in our palms.",
  "Below us, the last ferry turned towards the pier.",
  "The oars came up silver and went in black.",
  "We left the lamp unlit for as long as we could.",
  "By the time I looked up, there was a single star over the rooftops.",
  "I drew the curtain and went downstairs.",
];

/** Use the file picker and the opt-in checkbox, not prepared database rows. */
export async function checkRecent(reader: Page) {
  const collection = reader.url().split("?")[0];
  const shelf = await reader.context().newPage();
  await shelf.goto(collection);
  await reader.bringToFront();
  for (const [index,name] of titles.entries()) {
    const source = index === 1
      ? "1\n00:00:00,000 --> 00:00:03,000\nA little light fell on the water."
      : Array.from({length:80}, (_,i) => !index && excerpt[i - 52] ||
          "Passage " + i + " describes the afternoon in " + (index ? "a seaside hall." : "an upstairs room.")).join("\n\n");
    await reader.locator("#file").setInputFiles({name, mimeType:"text/plain",buffer:Buffer.from(source)});
    await reader.locator("#filename").filter({hasText:name}).waitFor();
    const menu = reader.locator("#file-menu summary");
    await menu.click();
    const keep = reader.locator("#keep-book");
    await keep.check();
    await reader.waitForFunction(() => !!sessionStorage.getItem("folio.activeBook") &&
      !document.querySelector<HTMLInputElement>("#keep-book")?.disabled && !document.querySelector("[data-saving]"));
    await menu.click();
    if (index !== 1) {
      await reader.locator(".passage").nth(index ? 34 : 52).evaluate(row=>row.scrollIntoView());
      await reader.waitForFunction(() => {
        const current = JSON.parse(sessionStorage.getItem("folio.position") ?? "null");
        return current?.id === sessionStorage.getItem("folio.activeBook") && current?.spot?.index > 10;
      });
    }
  }
  const open = shelf.locator(".book-open");
  const remove = shelf.locator(".book-remove");
  const confirm = shelf.locator("#recent-list .danger-text");
  const size = (n:number) => shelf.waitForFunction(n => document.querySelectorAll(".book-open").length === n,n);
  try {
    // This tab was already open when the other tab saved the files.
    await size(3);
    await shelf.bringToFront();
    await shelf.waitForFunction(() => document.querySelectorAll(".book-spot").length === 2);
    assert.deepEqual(await open.evaluateAll(list=>list.map(el=>el.getAttribute("aria-label"))), [...titles].reverse());
    assert.equal(await shelf.locator(".book-spot").count(),2);
    await fits(shelf,1280,900,"light","continue");
    await fits(shelf,320,700,"dark","continue-dark");
    const box = await open.first().boundingBox();
    assert(box);
    await shelf.mouse.move(box.x + 15, box.y + 15);
    await shelf.mouse.down();
    await shelf.mouse.move(2, 2);
    await shelf.mouse.up();
    assert(await shelf.locator("#welcome").isVisible());
    await remove.first().focus();
    await shelf.keyboard.press("Enter");
    assert(await shelf.locator("#recent-list .text-button").evaluate(b=>b===document.activeElement));
    await fits(shelf,320,700,"dark","continue-remove");
    await shelf.keyboard.press("Escape");
    assert.equal(await confirm.count(),0);
    assert(await remove.first().evaluate(b=>b===document.activeElement));
    await remove.nth(1).click();
    await confirm.click();
    await size(2);
    assert(await open.last().evaluate(b=>b===document.activeElement));

    // Two intentions arrive while IndexedDB is still busy. Only the last
    // one may replace the welcome screen.
    await open.evaluateAll(nodes => {
      (nodes[0] as HTMLElement).click();
      (nodes[1] as HTMLElement).click();
    });
    await shelf.locator("#filename").filter({hasText:titles[0]}).waitFor();
    assert.equal(await shelf.locator("#filename").textContent(),titles[0]);
    assert(await shelf.locator("#keep-book").isChecked());
    assert.equal(await shelf.locator(".passage").count(),80);
    pass("shelf · saved position, drag cancel, removal and latest selection");
    async function sees(index: number) {
      await shelf.locator(".passage").nth(index).waitFor();
      await shelf.waitForFunction(i => {
        const rect = document.querySelectorAll(".passage")[i].getBoundingClientRect();
        return rect.top < innerHeight / 2 && rect.bottom > 0;
      }, index);
    }
    await sees(52);
    const menu = shelf.locator("#file-menu summary");
    const other = shelf.locator("#shelf-list .book-open:enabled");
    const switcher = shelf.locator("#shelf");
    async function browse() {
      await menu.click();
      await shelf.locator("#shelf-open").click();
      await other.first().waitFor();
      assert.equal(await other.count(),1);
      assert.equal(await other.getAttribute("aria-label"),titles[2]);
      assert.equal(await shelf.locator("#shelf [aria-current]").getAttribute("aria-label"), titles[0]);
    }
    await browse();
    await shelf.screenshot({path:snap("switch-book")});
    assert(await shelf.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await switcher.evaluate(el => el.scrollWidth <= el.clientWidth));
    await shelf.keyboard.press("Escape");
    await switcher.waitFor({state:"hidden"});
    assert(await menu.evaluate(el => el === document.activeElement));
    await browse();
    await other.press("Enter");
    await shelf.locator("#filename").filter({hasText:titles[2]}).waitFor();
    await sees(34);
    assert(await shelf.locator("#keep-book").isChecked());
    assert(!await switcher.isVisible());
    pass("shelf · two tabs update and switch saved files without asking for the original");
  } finally { await shelf.close(); }
}

export async function checkSwitchSafety(reader: Page) {
  const name = "草稿.md";
  await reader.locator("#file").setInputFiles({
    name, mimeType: "text/plain", buffer: Buffer.from("A small hand rested on the handle."),
  });
  const filename = reader.locator("#filename");
  await filename.filter({hasText: name}).waitFor();
  await reader.locator("#translate").click();
  await reader.locator("#download").waitFor();
  const text = reader.locator(".result").first();
  const draft = await text.textContent();
  assert(draft);
  const switchFile = async () => {
    await reader.locator("#file-menu summary").click();
    await reader.locator("#shelf-open").click();
    await reader.locator("#shelf-list .book-open").first().click();
    await reader.locator("#replace").waitFor();
  };
  await switchFile();
  await reader.keyboard.press("Escape");
  await reader.locator("#replace").waitFor({state:"hidden"});
  assert.equal(await filename.textContent(), name);
  assert.equal(await text.textContent(), draft);

  // If the selected file is removed in another tab while the dialog is
  // open, the new click must not drop our draft for a stale copy.
  await switchFile();
  const other = await reader.context().newPage();
  try {
    await other.goto(reader.url().split("?")[0]);
    const remove = other.locator(".book-remove");
    for (let i = 2; i > 0; i--) {
      await remove.first().click();
      await other.locator("#recent-list .danger-text").click();
      await other.waitForFunction(n => document.querySelectorAll(".book-remove").length === n, i - 1);
    }
    await reader.waitForFunction(() => document.querySelector<HTMLElement>("#shelf-open")!.hidden);
    await reader.locator("#confirm").click();
    await reader.locator("#replace").waitFor({state:"hidden"});
    assert.equal(await filename.textContent(), name);
    assert.equal(await text.textContent(), draft);
    pass("shelf · a cancelled switch or a deleted destination keeps the unsaved translation");
  } finally { await other.close(); }
  await checkBookStorage(reader);
}
