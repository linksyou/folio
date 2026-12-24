import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page, Request } from "playwright";
import { markdownFile } from "../src/extension/files/markdown.js";

/** Optional manual corrections supplied by the tester. Run only after archiving the original model output. */
export async function checkMathCorrections(page:Page, dir:string, original:string, terms:string[][]) {
  const download = async () => {
    const link = page.waitForEvent("download");
    await page.locator("#download").click();
    return readFile(await (await link).path(),"utf8");
  };
  const math = (text:string) => markdownFile(text).passages.map(part => part.protected.map(t => t.text));
  let posts = 0;
  const request = (r:Request) => { if (r.method() === "POST") posts++; };
  page.context().on("request",request);
  const actions = [];
  let expected = original;
  let previous = original;
  try {
    for (const [from,to] of terms) {
      assert(from && to && from !== to);
      const count = expected.split(from).length - 1;
      const row = page.locator("#passages .result").filter({ hasText:from }).first();
      assert(count > 0, "The selected term was absent in the actual translation");
      await row.evaluate(node=>node.scrollIntoView({block:"center"}));
      await page.locator("#file-menu summary").click();
      await page.locator("#term-open").click();
      await page.locator("#term-from").fill(from);
      await page.locator("#term-to").fill(to);
      await page.locator("#term-count").filter({hasText:count>1?"1 / "+count:"1 处"}).waitFor();
      await page.screenshot({path:resolve(dir,"correction-"+actions.length+".png")});
      await page.locator(count>1?"#term-all":"#term-one").click();
      await page.getByText("已替换 " + count + " 处",{exact:true}).waitFor();
      await page.locator("#term-close").click();
      previous = expected;
      expected = expected.replaceAll(from,()=>to);
      actions.push({from,to,count});
      const result = await download();
      assert.equal(result, expected);
      assert.deepEqual(math(result), math(original));
    }
    await page.screenshot({path:resolve(dir,"corrected.png")});
    await writeFile(resolve(dir,"corrected.md"),expected);
    await page.locator("#file-menu summary").click();
    await page.locator("#term-open").click();
    await page.locator("#term-undo").click();
    await page.locator("#term-close").click();
    assert.equal(await download(),previous);
    await writeFile(resolve(dir,"corrections.json"),JSON.stringify({actions,posts,undo:true,formulas:math(expected).flat().length},null,2));
    assert.equal(posts,0);
  } finally {
    page.context().off("request",request);
  }
}
