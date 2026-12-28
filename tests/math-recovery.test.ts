import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownFile } from "../src/extension/files/markdown.js";
import { translateFile } from "../src/extension/files/translate.js";
import { exportFile } from "../src/extension/files/document.js";
import { validateBlocks } from "../src/shared/validation.js";
import type { TranslationContext } from "../src/shared/translation-context.js";

const sample = "See Fig. 4 for $X$ at rest. We then measure $Y$ in motion.";
const a = "⟪FOLIO:0⟫", b = "⟪FOLIO:1⟫";
const phrases = ["See Fig. 4 for " + a + " at rest.", "We then measure " + b + " in motion."];
const ready = Promise.resolve({target:"zh-CN" as const,revision:"rev",individual:true,useContext:true,workers:1});

test("a local math retry changes just the rejected occurrence and preserves the resolved ones", async () => {
  const file = markdownFile([sample,sample,"Leave this alone."].join("\n\n"));
  const completed = new Map([[2,"已有校对。"]]);
  const calls: string[] = [];
  const contexts: (TranslationContext|undefined)[] = [];
  await translateFile(file, {
    ready, close() {},
    async translate(blocks,_mode, _progress, _cancel, context) {
      validateBlocks(blocks);
      assert.equal(blocks.length,1);
      const {id,text,layout} = blocks[0];
      calls.push(text);
      contexts.push(context);
      assert.equal(layout,text===phrases.join(" ")?"mm":"m");
      const result = ["静止时的" + a + "见图4。", "接着测量运动中的" + b + "。"];
      return [{id,text:result[phrases.indexOf(text)] ?? result.join("")}];
    },
  },{completed,visible:new Set(),retrySingles:true,retryMath:new Set([0]),update(){}});
  assert.deepEqual(calls,[...phrases,phrases.join(" ")]);
  assert.equal(contexts[1]?.genre,"academic");
  assert.equal(completed.get(2),"已有校对。");
  assert.equal(exportFile(file,completed,false).split("\n\n")[0],"静止时的$X$见图4。接着测量运动中的$Y$。");
});

test("keep the normal path for a remote retry, an indivisible sentence and non-math text", async () => {
  for (const [source,retryMath] of [
    [sample,undefined],
    ["Compare $C$ and $D$ using Eq. 2.",new Set([0])],
    ["First paragraph. Second sentence.",new Set([0])],
    ["Test `name`. Follow the link.",new Set([0])],
    ["$F$. A single clause.",new Set([0])],
  ] as const) {
    const file = markdownFile(source);
    const calls: string[] = [];
    await translateFile(file,{
      ready,close() {},
      async translate(blocks) {
        validateBlocks(blocks);
        calls.push(...blocks.map(b=>b.text));
        return blocks;
      },
    },{completed:new Map(),visible:new Set(),only:0,retrySingles:true,retryMath,update(){}});
    assert.deepEqual(calls,[file.passages[0].input]);
  }
});

test("an incomplete retry never commits a partial result or changes another passage", async () => {
  const file = markdownFile(sample+"\n\nAlready done.");
  for (const cancel of [false,true]) {
    let active=true;
    const completed=new Map([[1,"已校订。"]]);
    const states: string[]=[];
    const calls: string[]=[];
    await translateFile(file, {
      ready,close() {},
      async translate(blocks,_priority,progress) {
        const {id,text}=blocks[0];
        calls.push(text);
        if(cancel)active=false;
        progress?.([{id,text}]);
        return [{id,text:calls.length===1?text:"丢失了符号。"}];
      },
    },{completed,retrySingles:true,retryMath:new Set([0]),only:0,current:()=>active,visible:new Set([0]),
      update(index,_value,state){assert.equal(index,0);states.push(state);}});
    assert.deepEqual(calls,cancel?[phrases[0]]:[...phrases, phrases[1]]);
    assert.deepEqual([...completed],[[1,"已校订。"]]);
    assert.deepEqual(states,cancel?[]:["preview","preview","preview","failed"]);
  }
});
