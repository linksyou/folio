import { checkMathCorrections } from "./check-math-corrections.js";
import { deepStrictEqual, ok } from "node:assert";
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { BrowserContext, Page, Request } from "playwright";
import { markdownFile } from "../src/extension/files/markdown.js";
import type { Passage } from "../src/extension/files/document.js";

/** Use a public test file made of unstyled paragraphs with inline math.
 * Preserve missing rows and reparse the real download, even on partial runs. */
export async function checkMathExport(ctx: BrowserContext, route: string, dir: string, path: string) {
  const data = await readFile(path);
  const before = markdownFile(data.toString("utf8")).passages;
  const expressions = (p:Passage) => p.protected.map(token=>token.text);
  ok(before.length && before.every(p=>p.input && p.math?.length && p.protected.length===p.math.length));
  const page=await ctx.newPage();
  try {
    await page.setViewportSize({width:1280,height:944});
    await page.goto(route+"reader.html");
    await page.locator("#file").setInputFiles({name:basename(path),mimeType:"text/markdown",buffer:data});
    await page.locator("#translate").waitFor();
    const start=performance.now();
    await page.locator("#translate").click();
    await page.waitForFunction(()=>!document.querySelector<HTMLElement>("#download")!.hidden ||
      !document.querySelector<HTMLElement>("#file-error")!.hidden,null,{timeout:240_000});
    const ms=Math.round(performance.now()-start);
    const rows=page.locator("#passages section");
    const states=await rows.evaluateAll(items=>items.map(row=>(row as HTMLElement).dataset.state));
    const done=states.filter(s=>s==="done").length;
    const complete=await page.locator("#download").isVisible();
    await page.screenshot({path:resolve(dir,"paper.png")});
    if (!done) throw Error(await page.locator("#file-error").innerText());
    const previews = [];
    const boxed = before.flatMap((part,i)=>part.protected.some(p=>p.text.includes("\\mbox{")) ? [i] : []);
    for (const i of new Set([Math.floor(before.length/2),before.length-1,...boxed])) {
      await rows.nth(i).evaluate(el=>el.scrollIntoView({block:"center"}));
      await rows.nth(i).locator(".source").waitFor();
      const math = rows.nth(i).locator(".source math");
      try { await math.first().waitFor({timeout:3000}); }
      catch (error) { if (!(error instanceof Error && error.name === "TimeoutError")) throw error; }
      previews.push({index:i,rendered:await math.count(),formulas:before[i].math?.length});
      await page.screenshot({path:resolve(dir,"paper-"+i+".png")});
    }

    if (!await page.locator("#reading.only-translation").count()) await page.locator("#translation-only").click();
    if(!complete) await page.locator("#file-menu summary").click();
    const download=page.waitForEvent("download");
    await page.locator(complete?"#download":"#download-partial").click();
    const text=await readFile(await (await download).path(),"utf8");
    await writeFile(resolve(dir,"translated.md"),text);
    const after=markdownFile(text).passages;
    const details=before.map((source,i)=>{
      const expected=expressions(source);
      const received=after[i]?expressions(after[i]):[];
      const match=JSON.stringify(expected.toSorted())===JSON.stringify(received.toSorted());
      return { index:i, state:states[i], count:expected.length, match,
        translated:states[i]==="done" && /\p{Script=Han}/u.test(after[i]?.source ?? ""),
        reordered:match && JSON.stringify(expected)!==JSON.stringify(received) };
    });
    const report={ms,complete,done,previews,expected:before.length,received:after.length,
      expressions:before.flatMap(expressions).length, reordered:details.filter(row=>row.reordered).length,details};
    await writeFile(resolve(dir,"math-check.json"),JSON.stringify(report,null,2));
    deepStrictEqual(after.map(p=>expressions(p).sort()),before.map(p=>expressions(p).sort()));
    ok(!text.includes("⟪FOLIO:") && details.every(r=>r.translated));
    if (process.env.FOLIO_INSPECT_FORMULAS && report.reordered) await inspect(page, dir, report.reordered);
    if (process.env.FOLIO_PROOFREAD_TERMS) {
      await checkMathCorrections(page,dir,text,JSON.parse(process.env.FOLIO_PROOFREAD_TERMS));
    }
  } finally {
    await page.close();
  }
}

async function inspect(page: Page, dir: string, moved: number) {
  let posts = 0;
  const log = (r: Request) => { if (r.method() === "POST") posts++; };
  page.context().on("request", log);
  try {
    await page.locator("#file-menu summary").click();
    await page.locator("#check-math").click();
    const count = Number((await page.locator("#math-count").innerText()).split("/")[1]);
    // Equal-looking occurrences can trade places without changing exported TeX.
    ok(count >= moved);
    const checked: number[] = [];
    for (let i = 0; i < count; i++) {
      const buttons = page.locator("#math-source button");
      await page.locator(".formula-pair math").first().waitFor();
      await page.screenshot({path:resolve(dir, `pair-${i}.png`)});
      const n = await buttons.count();
      for (let k = 0; k < n; k++) {
        await buttons.nth(k).click();
        const labels = await page.locator('.formula-pair [aria-pressed="true"]')
          .evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
        deepStrictEqual(labels, Array(2).fill(await buttons.nth(k).getAttribute("aria-label")));
      }
      checked.push(n);
      if (i + 1 < count) await page.locator("#math-next").click();
    }
    await page.setViewportSize({width:340,height:690});
    await page.emulateMedia({colorScheme:"dark", reducedMotion:"reduce"});
    await page.screenshot({path:resolve(dir,"pair-mobile.png")});
    await page.locator("#math-edit").click();
    await page.waitForFunction(() => document.activeElement?.id === "edit-text");
    await page.locator("#cancel-edit").click();
    await writeFile(resolve(dir, "inspection.json"), JSON.stringify({moved, checked, posts}, null, 2));
    deepStrictEqual(posts, 0);
  } finally {
    page.context().off("request", log);
  }
}
