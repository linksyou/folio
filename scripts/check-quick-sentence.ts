import assert from "node:assert/strict";
import type { Page, Worker } from "playwright";
import { pass } from "./reading-checks.js";

export async function checkQuickSentence(web: Page, worker: Worker,
  press: (name:string) => Promise<void>, ready: (name:string) => Promise<void>, snap: (name:string) => string) {
  const sentence = "At dusk the ferry returned to the bank.";
  const paragraph = "The wind dropped. "+sentence+" For once, the water was still.";
  await worker.evaluate(text => { nativeFixture.dictionary[text] = "暮色中，渡船回到了岸边。"; },sentence);
  const calls = () => worker.evaluate(() => nativeFixture.calls);
  const count = (await calls()).length;
  const current = () => web.evaluate(() => getSelection()?.toString().trim());
  const panel = web.locator("[data-folio-ui=selection]");
  const point = await web.evaluate(text => {
    const p = document.createElement("p");
    p.id = "sentence-example";
    p.textContent = text;
    document.querySelector("article > h1")!.after(p);
    const range = document.createRange();
    range.setStart(p.firstChild!,text.indexOf("bank"));
    range.setEnd(p.firstChild!,text.indexOf("bank")+4);
    const {x,y,height,width} = range.getBoundingClientRect();
    return {x:x+width/2, y:y+height/2};
  },paragraph);
  const begin = async () => {
    await web.mouse.dblclick(point.x,point.y);
    await ready("选中整句");
    assert.equal(await current(),"bank");
  };
  try {
    await begin();
    await web.screenshot({path:snap("selection-word")});
    await press("选中整句");
    await ready("恢复选区");
    assert.equal(await current(),sentence);
    await web.screenshot({path:snap("selection-sentence")});
    await press("恢复选区");
    assert.equal(await current(),"bank");
    await press("选中整句");
    assert.equal(await current(),sentence);
    assert.equal((await calls()).length,count);
    await press("译");
    await ready("复制");
    assert.deepEqual((await calls()).slice(count),[sentence]);
    await web.screenshot({path:snap("selection-meaning")});
    await press("恢复选区");
    assert.equal(await current(),"bank");
    await press("选中整句");
    assert.equal(await current(),sentence);
    assert.equal((await calls()).length,count+1);
    await web.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
    await begin();
    await web.locator("#sentence-example").evaluate(el => { el.textContent = "New text on this page."; });
    await press("选中整句");
    await panel.waitFor({state:"detached"});
    assert.equal((await calls()).length,count+1);
    pass("quick · expand and shrink locally, only submit the chosen sentence, never stale text");
  } finally {
    await web.evaluate(() => {
      getSelection()?.removeAllRanges();
      document.getElementById("sentence-example")?.remove();
    });
  }
}
