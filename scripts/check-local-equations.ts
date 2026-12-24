import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BrowserContext } from "playwright";
import { markdownFile } from "../src/extension/files/markdown.js";

// Synthetic source. Keep a copy of every original expression through the
// actual model, inline editor, browser download and subsequent parse.
export async function checkLocalEquations(ctx: BrowserContext, route: string, directory: string) {
  const page = await ctx.newPage();
  const source = [
    "Compute $v_0$ after measuring $t^2$ and $r$.",
    "The average $E_k$ is bounded from above by $E_{max}$ and from below by $E_{min}$.",
    "The probability of $A$ given $B$ is denoted by $P(A|B)$.",
    "The result $x$ is positive only when $y$ exceeds $\\frac{1}{2}$.",
  ].join("\n\n");
  try {
    await page.setViewportSize({width:1080,height:840});
    await page.goto(route+"reader.html");
    const file = page.locator("#file");
    await file.setInputFiles({name:"Mechanics.md",mimeType:"text/markdown",buffer:Buffer.from(source)});
    await page.locator("#translate").click();
    await page.waitForFunction(()=>!document.querySelector<HTMLElement>("#download")?.hidden
      || !document.querySelector<HTMLElement>("#file-error")?.hidden, null,{timeout:60_000});
    await page.locator("#reading .result math").nth(11).waitFor({timeout:8000});
    await page.screenshot({path:resolve(directory,"equations.png")});
    assert(await page.locator("#download").isVisible(), await page.locator("#file-error").textContent() ?? "not ready");
    const entries = markdownFile(source).passages;
    const observed = [];
    for (const [i,entry] of entries.entries()) {
      const row = page.locator(`section[data-index="${i}"]`);
      await row.locator(".edit-action").click();
      const editor = page.locator("#edit-text");
      const translated = await editor.inputValue();
      assert.match(translated,/\p{Script=Han}/u);
      const expected = entry.protected.map(item=>item.text);
      const found = translated.match(/\$[^$\n]+\$/gu)!;
      observed.push({ source:entry.source, translated, reordered:expected.join() !== found?.join() });
      assert.deepEqual(found?.toSorted(),expected.toSorted());
      await editor.fill(translated+" 检查完毕。");
      await page.locator("#save-edit").click();
    }
    const ready = page.waitForEvent("download");
    await page.locator("#download").click();
    const result = await readFile(await (await ready).path(),"utf8");
    await writeFile(resolve(directory,"equations.md"),result);
    const again = markdownFile(result).passages.filter(part=>part.source.includes("检查完毕"));
    assert.equal(again.length,entries.length);
    for (const [i,part] of again.entries()) {
      assert.deepEqual(part.protected.map(t=>t.text).sort(),entries[i].protected.map(t=>t.text).sort());
      assert(!part.source.includes("⟪FOLIO:"));
    }
    await file.setInputFiles({name:"Bilingual.md",mimeType:"text/markdown",buffer:Buffer.from(result)});
    await page.locator("#confirm").click();
    await page.locator("#reading section").filter({hasText:"检查完毕"}).first().waitFor();
    await page.locator("#reading .source math").nth(23).waitFor({timeout:8000});
    await page.screenshot({path:resolve(directory,"equations-reopened.png")});
    await writeFile(resolve(directory,"equations.json"),JSON.stringify(observed,null,2));
  } finally {
    await page.close();
  }
}
