import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import type { Page } from "playwright";
import { eventually } from "./reading-checks.js";
import { measure } from "./quick-interactions.js";
import type { modelTap } from "./model-tap.js";

// Development examples, not a blind quality set. Only the chosen word or
// sentence may be sent, never the annotation or the distracting neighbour.
const samples = [
  ["bank", "At dusk the ferry returned to the bank.", "岸边"],
  ["bank", "Our bank approved the loan on Thursday.", "银行"],
  ["seal", "They watched a seal dive beneath the ice.", "海豹"],
  ["seal", "Her ring left a seal in the wax.", "印记"],
  ["pitch", "The violinist adjusted the pitch of the last note.", "音高"],
  ["pitch", "The investors listened to her pitch for a new company.", "创业提案"],
  ["current", "The current carried our canoe downstream.", "水流"],
  ["current", "The switch interrupts the current in the circuit.", "电流"],
  ["organ", "The organ filled the chapel with sound.", "管风琴"],
  ["organ", "They waited for an organ donor.", "人体器官"],
  ["match", "He struck a match and lit the stove.", "火柴"],
  ["match", "The match went into extra time.", "比赛"],
];
export const wordInputs = samples.flatMap(([word,text])=>[word,text]);

export async function auditWords(page: Page, tap: Awaited<ReturnType<typeof modelTap>>,
  output: string, build: string, model: string) {
  const worker = page.context().serviceWorkers()[0];
  assert(worker);
  const ready = async (label: string) => {
    await eventually(async()=>!!await measure(worker,label),"missing control "+label);
    return (await measure(worker,label))!;
  };
  const click = async (name:string) => {
    const point = await ready(name);
    await page.mouse.click(point.x,point.y);
  };
  const records: object[] = [];
  const save = () => writeFile(resolve(output,"meanings.json"), JSON.stringify({
    build, model, browser:page.context().browser()?.version(), samples, records, calls:tap.calls,
  },null,2));
  for (const [index,[word,text,sense]] of samples.entries()) {
    const point = await page.locator("article > p").evaluate((p,{word,text})=>{
      p.textContent = "The day was nearly over. "+text+" No one spoke.";
      const range = document.createRange();
      const start = p.textContent.indexOf(word);
      range.setStart(p.firstChild!,start);
      range.setEnd(p.firstChild!,start+word.length);
      const r = range.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    },{word,text});
    for (const expand of [false,true]) {
      const from = tap.calls.length;
      if (!expand) await page.mouse.dblclick(point.x,point.y);
      await ready("选中整句");
      assert.equal(await page.evaluate(()=>getSelection()?.toString().trim()),word);
      if (expand) await click("选中整句");
      const selected = await page.evaluate(()=>getSelection()?.toString().trim());
      assert.equal(selected,expand ? text : word);
      assert.equal(tap.calls.length,from);
      const image = resolve(output,"sample-"+(index+1)+(expand ? "-sentence" : "-word"));
      await page.screenshot({path:image+"-selection.png"});
      await click("译");
      const result = (await ready("复制")).text;
      const calls = tap.calls.slice(from);
      records.push({index,expand,sense,selected,result,requests:calls.length});
      await save();
      assert(result && calls.length===1 && calls[0].status===200 && calls[0].ids.includes(index*2+Number(expand)));
      await page.screenshot({path:image+".png"});
      if (expand) {
        await click("恢复选区");
        assert.equal(await page.evaluate(()=>getSelection()?.toString().trim()),word);
        assert.equal(tap.calls.length,from+1);
        await page.keyboard.press("Escape");
        await page.locator("[data-folio-ui=selection]").waitFor({state:"detached"});
      }
    }
    console.log("two reading scopes",index+1);
  }
}
