import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";

export const output = resolve("test-results/reading");
export const done: string[] = [];
export function pass(title: string) { done.push(title); console.log("PASS", title); }
export function snap(name: string) { return resolve(output, name + ".png"); }
export async function eventually(check: () => Promise<boolean>, why: string) {
  const end = Date.now() + 8000;
  do {
    if (await check()) return;
    await delay(35);
  } while (Date.now() < end);
  assert.fail(why);
}
export async function fits(page: Page, width: number, height: number, theme: "light" | "dark", name: string) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.bringToFront();
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await page.screenshot({ path: snap(name) });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow ${name}`);
  assert.equal(await page.locator(".brand-icon, .folio-mark").count(), 1);
}
