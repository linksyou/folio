import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { BrowserContext } from "playwright";

/** Exercise the same editor against an explicitly selected loopback service.
 * Original short prose for a smoke test, excluded from the blinded corpus. */
export async function checkLocalSuggestion(ctx: BrowserContext, route: string, directory: string) {
  const reader = await ctx.newPage();
  const lines = [
    "I had expected a final answer. Instead, the letter asked me to come back in the spring.",
    "The last train ran only on Fridays, and this was Thursday.",
    "By the time I reached the coast, the last strip of daylight had faded into the sea.",
    "It was not until I emptied my pockets that I noticed the return ticket was missing.",
  ];
  const observations = [];
  try {
    await reader.goto(route + "reader.html");
    await reader.setViewportSize({ width: 1120, height: 860 });
    await reader.locator("#file").setInputFiles({
      name: "The return ticket.md", mimeType: "text/markdown", buffer: Buffer.from(lines.join("\n\n")),
    });
    await reader.locator("#translate").click();
    await reader.locator("#download").waitFor({ timeout: 60_000 });
    for (const [index, source] of lines.entries()) {
      const row = reader.locator(`section[data-index="${index}"]`);
      await row.scrollIntoViewIfNeeded();
      const first = await row.locator(".result").innerText();
      assert.match(first, /\p{Script=Han}/u);
      await row.locator(".edit-action").click();
      const editor = reader.locator("#edit-text");
      assert.equal(await editor.inputValue(), first);
      const ms = await reader.locator("#refine-edit").evaluate((button: HTMLButtonElement) =>
        new Promise<number>((resolve, reject) => {
          const ready = new MutationObserver(() => {
            if (button.textContent !== "收起") return;
            clearTimeout(timeout);
            ready.disconnect();
            resolve(Math.round(performance.now() - start));
          });
          const timeout = setTimeout(() => {
            ready.disconnect();
            reject(new Error("No passage result in 60 seconds"));
          }, 60_000);
          ready.observe(button, { childList: true });
          const start = performance.now();
          button.click();
        }));
      const text = await reader.locator("#offer-text").innerText();
      const use = reader.locator("#adopt-edit");
      const changed = await use.isVisible();
      assert.equal(await editor.inputValue(), first);
      observations.push({ source, first, ms, changed, text });
      await reader.screenshot({ path: resolve(directory, "review-" + index + ".png") });
      if (changed) {
        await use.click();
        assert.equal(await editor.inputValue(), text);
        await reader.locator("#refine-edit").click();
        assert.equal(await editor.inputValue(), first);
      } else assert.equal(text, "与当前译文相同");
      await reader.locator("#cancel-edit").click();
      assert.equal(await row.locator(".result").innerText(), first);
    }
  } finally {
    await reader.close();
  }
  return observations;
}
