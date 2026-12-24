import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit, type Page } from "playwright";

const paths = process.argv.slice(2);
assert(paths.length, "Pass a generated review HTML");
const out = "test-results/ballot";
await mkdir(out, {recursive:true});

async function exercise(page:Page, name:string, pageUrl: string) {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => { if (req.url() !== pageUrl) errors.push(req.url()); });
  await page.goto(pageUrl);
  const first = await page.innerText("#source");
  assert(first.length);
  assert.equal(await page.locator("#choice button").count(), 4);
  assert.equal(await page.locator(".metrics select").count(), 6);
  assert(!/"(?:baseline|candidate|variant|key)"/.test((await page.textContent("#samples"))!));
  const at = () => page.innerText("#page");
  const input = page.locator("#note");
  const score = page.getByLabel("A 信", {exact:true});
  const flag = page.getByLabel("B 严重误译");
  const choose = page.getByRole("button",{name:"选 A"});
  const next = page.locator("#next");
  const tap = (item: typeof next) => item.tap();
  for (const width of [320,390,760,768,1280]) {
    await page.setViewportSize({width,height:820});
    await page.emulateMedia({colorScheme:width === 390 ? "dark" : "light"});
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if ([320,390,1280].includes(width)) {
      await page.setViewportSize({width,height:await page.evaluate(()=>document.documentElement.scrollHeight)});
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await page.screenshot({path:out+"/"+name+width+".png"});
      await page.setViewportSize({width,height:820});
    }
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.equal(over,0,name+" "+width+" px overflow");
  }
  await score.selectOption("4");
  await tap(flag);
  await tap(choose);
  const note = "数值有误 <b> & </script> 修改";
  await input.fill(note);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.innerText("#source"),first);
  await tap(next);
  assert.notEqual(await page.innerText("#source"),first);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.innerText("#source"),first);
  assert.equal(await input.inputValue(),note);
  await tap(page.locator("#todo"));
  assert.notEqual(await page.innerText("#source"),first);
  await tap(page.locator("#todo"));
  const wait = page.waitForEvent("download");
  await tap(page.locator("#save"));
  const file = await (await wait).path();
  const data = JSON.parse(await readFile(file, "utf8"));
  assert.equal(data.rows[0].preference,"A");
  assert.deepEqual(data.rows[0].A,[4,null,null,0]);
  assert.equal(data.rows[0].B[3],1);
  assert.equal(data.rows[0].why,note);
  await page.reload();
  assert.equal(await input.inputValue(),"");
  await page.locator("#file").setInputFiles(file);
  await page.getByText("已载入评审").waitFor();
  assert.equal(await score.inputValue(),"4");
  assert(await flag.isChecked());
  assert.equal(await choose.getAttribute("aria-pressed"),"true");
  for (const bad of [{...data,hash:"wrong"},{...data,rows:[{...data.rows[0],A:[-1,2,3,1]}]}]) {
    await page.locator("#status").evaluate(el => el.textContent="");
    await page.locator("#file").setInputFiles({
      name:"invalid.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(bad)),
    });
    await page.getByText("文件与本次对读不匹配").waitFor();
    assert.equal(await input.inputValue(),note);
  }

  if (await page.locator("#genre").isHidden()) {
    assert.equal(await page.locator("#genre option").count(), 2);
    assert.equal(await at(),"1 / 100");
    await tap(page.locator("#todo"));
    assert.equal(await at(),"1 / 99");
    await tap(next);
    assert.equal(await at(),"2 / 99");
    assert.deepEqual(errors, []);
    console.log(name, "single article ok");
    return;
  }
  await page.selectOption("#genre","academic");
  assert.equal(await at(),"1 / 20");
  assert.equal(await page.locator("#pair article").count(),2);
  await tap(page.locator("#todo"));
  for(let i=0;i<20;i++) {
    await tap(choose);
    if (i<19) await tap(next);
  }
  assert(await next.isDisabled());
  await page.selectOption("#genre","dialogue");
  await page.selectOption("#genre","academic");
  assert.equal(await at(),"0 / 0");
  assert(await next.isDisabled());
  await tap(page.locator("#todo"));
  assert.equal(await at(),"1 / 20");
  assert.deepEqual(errors,[]);
  console.log(name,"ok");
}

for (const [engine,executablePath] of [[chromium,process.env.FOLIO_BROWSER_EXECUTABLE],[webkit,process.env.FOLIO_WEBKIT_EXECUTABLE]] as const) {
  const browser = await engine.launch({headless:true,executablePath});
  try {
    for (const [i,path] of paths.entries()) {
      const page = await browser.newPage({acceptDownloads:true,hasTouch:true});
      page.setDefaultTimeout(5000);
      await exercise(page, engine.name() + (i ? "-" + i + "-" : ""), pathToFileURL(path).href);
      await page.close();
    }
  } finally { await browser.close(); }
}
