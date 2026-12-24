import assert from "node:assert/strict";
import type { Page } from "playwright";
import { contrastRatio } from "./sample-contrast.js";
import { waves } from "../tests/fixtures/equations.js";

export async function checkReaderEquations(page: Page, capture:(key:string)=>Promise<void>) {
  await page.goto("https://folio.test/reader.html");
  const pick = async (raw: string, name = "Waves.md") => {
    await page.locator("#file").setInputFiles({name,mimeType:"text/markdown",buffer:Buffer.from(raw)});
    await page.waitForFunction(n=>document.querySelector("#filename")?.textContent===n,name);
  };
  await pick(waves);
  const math = page.locator("#passages math");
  await math.nth(5).waitFor();
  assert.equal(await math.count(),6);
  assert.equal(await page.locator(".formula math mfrac").count(),1);
  const paragraph = page.locator("#passages .passage .source").nth(1);
  assert.equal(await paragraph.evaluate(el=>el.childNodes.length),1);
  await capture("md-equations");
  assert.equal(await page.locator('.passage:not(.formula) [part~="equation"][tabindex]').count(),0);
  await page.locator("#find-open").tap();
  const search = page.locator("#find-text");
  await search.fill("\\omega");
  assert.equal(await page.locator("#find-count").textContent(),"1 / 2");
  assert(!await math.first().isVisible());
  await search.press("Enter");
  const match = await page.evaluate(()=>{
    const range = CSS.highlights.get("found")!.values().next().value as Range;
    return { width:range.getBoundingClientRect().width, text:String(range) };
  });
  assert.equal(match.text,"\\omega");
  assert(match.width>0);
  await capture("md-equations-find");
  const colors = await page.evaluate(() => ["found","matches"].map(name => {
    const style = getComputedStyle(document.querySelector(".formula .source")!, "::highlight(" + name + ")");
    return [style.color,style.backgroundColor].map(value=>value.match(/\d+/g)!.map(Number));
  }));
  for (const [ink, paper] of colors) {
    assert(ink.length === 3 && paper.length === 3);
    assert(contrastRatio(ink,paper) >= 4.5);
  }
  await search.press("Escape");
  assert(await math.first().isVisible());

  // Unknown expressions remain readable. Long ones scroll inside the row.
  await pick("Short $x$ and $\\unknownMarkup{q}$.\n\n$$\n"+ "x^{12} + ".repeat(40)+"1\n$$\n\n"+
    "A URL is not a formula $\\href{https://invalid.test/}{q}$.", "Symbols.md");
  await page.locator(".formula math").waitFor();
  const inline = page.locator(".passage .source").first();
  assert(await inline.locator("[part=notation]").innerText().then(s=>s.includes("\\unknownMarkup")));
  assert.equal(await page.locator("#passages a, #passages img").count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  const scrollable = page.locator('.formula [part~="equation"][tabindex="0"]');
  assert(await scrollable.evaluate(el=>el.scrollWidth>el.clientWidth));
  await scrollable.focus();
  assert(await scrollable.evaluate(el=>el.matches(":focus")));
  await scrollable.press("ArrowRight");
  await page.waitForFunction(() => (document.querySelector(".formula .source")?.shadowRoot
    ?.querySelector('[part~="equation"]')?.scrollLeft ?? 0) > 0,undefined,{timeout:3000});
  await pick("The angle is $45\\mbox{${}^{\\circ}$}$ at noon.", "Angles.md");
  await math.first().waitFor();
  assert.equal(await math.count(),1);
  assert.equal(await math.locator("msup").count(),1);
  assert.equal(await math.locator("annotation").textContent(), "45\\mbox{${}^{\\circ}$}");
  await pick(waves,"One moment.md");
  await pick("The file has changed.","Text.md");
  assert.equal(await page.locator("#passages .source").textContent(),"The file has changed.");
  assert.equal(await math.count(),0);

  await page.goto("https://folio.test/reader.html?compare");
  await pick("Measure the amplitude $A_0$ at time $t$ and compare it with the previous reading.\n\n" +
    "Observe the amplitude $A_1$ at time $t_1$ and compare it with the previous reading.", "Measurements.md");
  await page.locator("#translate").tap();
  await page.locator("#download").waitFor();
  await page.locator("#file-menu summary").tap();
  await page.locator("#check-math").tap();
  await page.locator(".formula-pair math").nth(3).waitFor();
  await capture("compare-equations");
  await page.locator("#math-result button").first().tap();
  assert.deepEqual(await page.locator('.formula-pair [aria-pressed=true] annotation').allTextContents(), ["t","t"]);
  await page.locator("#math-next").tap();
  await page.locator("#math-source msub").first().waitFor();
  assert.deepEqual(await page.locator('.formula-pair [aria-pressed=true] annotation').allTextContents(), ["A_1","A_1"]);
  await page.locator("#math-close").tap();
}
