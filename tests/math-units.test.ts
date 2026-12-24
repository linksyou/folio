import assert from "node:assert/strict";
import { test } from "node:test";
import { bindMathUnits } from "../src/extension/files/math-units.js";
import { markdownFile } from "../src/extension/files/markdown.js";
import { displayText, editedTranslation, exportFile } from "../src/extension/files/document.js";
import { translateFile } from "../src/extension/files/translate.js";
import { validateBlocks } from "../src/shared/validation.js";
import { restoreProtectedText } from "../src/shared/protected-text.js";

const a = "⟪FOLIO:0⟫", b = "⟪FOLIO:1⟫";

test("a formula keeps its own scale, spaces, case and compound units through a change of order", () => {
  for (const unit of [" kHz","mK"," GHz"," µm"," μmol"," °C"," m/s^2"," N·m"," kg m⁻³"," m s−1",
    "\u2009MJ", " pm", " W / m²", " kpc", " Myr", " hPa"," nA"," mL"," eV"," cm³"," mΩ"," cd"]) {
    const text = "Value " + a + unit + " after " + b + " ms.";
    const prepared = bindMathUnits(text)!;
    assert.equal(prepared.input, "Value " + a + " after " + b + ".", unit);
    assert.equal(prepared.restore(prepared.input), text);
    assert.equal(prepared.restore(b + "后为" + a), b + " ms后为" + a + unit);
    assert.equal(prepared.restore(b + " ms，" + a + unit), b + " ms，" + a + unit);
    assert.equal(prepared.restore(b + "，⟪FOLIO:"), b + " ms，⟪FOLIO:");
  }
});

test("leave prose, identifiers, unknown notation and split tokens alone", () => {
  for (const tail of [" as shown"," am I"," us"," au niveau"," d’après"," in a field"," seconds", " metal"," hydrogen"," mass",
    " ABCDEFG"," mass10"," V2", " units"," mRNA"," cm_index"," MHz2"," kg/suffix"," kWh",
    " m^10x"," K₂"," temperature"," m/s⁻¹²³"," m / unknown"," mλ"," 一米"," is true","°"]) {
    assert.equal(bindMathUnits(a + tail), undefined, tail);
  }
  const pair = bindMathUnits(a + " m")!;
  assert.equal(pair.restore(a + " means"), a + " m means");
  assert.equal(pair.restore(a + " m之后"), a + " m之后");
  assert.equal(bindMathUnits("A price of $2 kg and 100 m."),undefined);
  assert.equal(bindMathUnits("⟪FOLIO:0 m"),undefined);
});

test("restore units before displaying a preview, editing and exporting a translation", async () => {
  const input = "The distance was $12$ km after $4$ ms.";
  const file = markdownFile(input);
  const part = file.passages[0];
  const completed = new Map<number,string>();
  const seen: string[] = [];
  let sent = "";
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision: "1" }),
    async translate(blocks, _priority, progress) {
      sent = blocks[0].text;
      progress?.([{id:"1",text:b}]);
      return [{id:"1",text:b+"后距离为"+a+"。"}];
    }, close() {},
  }, { completed, visible:new Set([0]), retrySingles:false, update(_i, text) { seen.push(displayText(part,text)); } });
  assert.equal(sent, "The distance was " + a + " after " + b + ".");
  assert.deepEqual(seen, ["4 ms","4 ms后距离为12 km。"]);
  assert.equal(exportFile(file,completed,false), "$4$ ms后距离为$12$ km。");
  assert(exportFile(file,completed,true).startsWith(input));
  const result = completed.get(0)!;
  const edited = editedTranslation(part, restoreProtectedText(result,part.protected).replace("距离","路程"), result);
  assert.equal(exportFile(file,new Map([[0, edited]]),false), "$4$ ms后路程为$12$ km。");
});

test("two passages with equal masked text keep distinct scales, and code receives no unit handling", async () => {
  const input = "Measured $3$ mV.\n\nMeasured $2$ V.\n\nMeasured `3` V.";
  const file = markdownFile(input);
  const completed = new Map<number,string>();
  const sent: string[] = [];
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision: "1", workers:1 }),
    async translate(blocks) {
      sent.push(...blocks.map(item => item.text));
      return blocks.map(({id,text}) => ({id,text:text.replace("Measured ","测得")})).reverse();
    }, close() {},
  }, {completed, visible:new Set([0]), retrySingles:false, update() {}});
  assert.deepEqual(sent, ["Measured "+a+".","Measured "+a+".","Measured "+a+" V."]);
  assert.equal(exportFile(file,completed,false),input.replaceAll("Measured ","测得"));
});

test("a long paragraph keeps per-chunk layouts and restores units that straddle the usual cut", async () => {
  const input = "a".repeat(1483) + " $7$ kPa of pressure. Compare against $3$ MPa after testing.";
  const file = markdownFile(input);
  const part = file.passages[0];
  assert.equal(part.layout,"mm");
  const completed = new Map<number,string>();
  const sent:string[] = [];
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision:"1" }),
    async translate(blocks) {
      validateBlocks(blocks);
      assert.equal(blocks.length,1);
      const {id, text, layout} = blocks[0];
      sent.push(text);
      assert.equal(layout,"m");
      assert.doesNotMatch(text,/kPa|MPa/);
      return [{id,text:text.includes(a) ? "压力为"+a+"。" : "另有"+b+"。"}];
    }, close() {},
  }, {completed,visible:new Set(),retrySingles:false,update() {}});
  assert.equal(sent.length,2);
  assert.equal(exportFile(file,completed,false), "压力为$7$ kPa。另有$3$ MPa。");
});

test("a standalone measurement needs no model call and still exports its original syntax", async () => {
  const input = "$120$ GHz";
  const file = markdownFile(input);
  const completed = new Map<number,string>();
  let calls=0;
  const states:string[]=[];
  await translateFile(file, {
    ready:Promise.resolve({target:"zh-CN",revision:"1"}),
    async translate() { calls++;return []; },close(){},
  },{completed,visible:new Set(),retrySingles:false,update(_i,_s,state){states.push(state)}});
  assert.equal(calls,0);
  assert.deepEqual(states,["skipped"]);
  assert.equal(exportFile(file,completed,false),input);
  assert.equal(bindMathUnits(a+" V"+b),undefined);
});


test("keep a measured value and adjacent TeX together, stopping at punctuation or prose", () => {
  const c = "⟪FOLIO:2⟫", d = "⟪FOLIO:3⟫";
  const source = `Set 1.5${a} ${b} mV, then ${c} ${d} at rest.`;
  const groups = bindMathUnits(source)!;
  assert.equal(groups.input, `Set ${a}, then ${c} at rest.`);
  assert.equal(groups.restore(groups.input), source);
  assert.equal(groups.restore(`静止时${c}，设为${a}。`), `静止时${c} ${d}，设为1.5${a} ${b} mV。`);
  assert.equal(bindMathUnits(a + ", " + b), undefined);
  assert.equal(bindMathUnits(a + " and " + b), undefined);
  assert.equal(bindMathUnits(a + "\n" + b), undefined);
});

test("only a terminal relation may take a following decimal and scale", () => {
  const marks = [{token:a, text:"$p \\approx$"}, {token:b, text:"$q$"}];
  for (const number of ["−3.5"," 2.0","12"," -40", " +3"]) {
    const text = a + number + " kPa and " + b + " 2 kPa.";
    const prepared = bindMathUnits(text,marks)!;
    assert.equal(prepared.input,a + " and " + b + " 2 kPa.");
    assert.equal(prepared.restore(prepared.input),text);
  }
  for (const tail of [" 30%", " 100 ％", " 3.5%", " 1999-01-13", " 1,024", " 12–15", " 1:1", " 1/2", " 4e8", "12Hz"]) {
    assert.equal(bindMathUnits(a+tail,marks), undefined, tail);
  }
  for (const word of ["abc12","x_2","1/2","2001-12","12.34.56","15–25","9".repeat(60)]) {
    assert.equal(bindMathUnits(word+a),undefined,word);
  }
});

test("the model only gets group IDs, the reader restores and revalidates every original expression", async () => {
  const original = "At 2.2$^{+0.5}$ $V$ the cutoff is $f \\sim$ 32 kHz.";
  const file = markdownFile(original);
  const part = file.passages[0];
  assert.equal(part.layout, "mmm");
  const completed = new Map<number,string>();
  const seen: string[] = [];
  const last = "⟪FOLIO:2⟫";
  const run = {completed,visible:new Set([0]),retrySingles:false,
    update(_i:number,text:string) { seen.push(displayText(part,text)); }};
  const ready = Promise.resolve({target:"zh-CN" as const,revision:"1"});
  await translateFile(file, {
    ready, close() {},
    async translate(blocks, _priority, progress) {
      validateBlocks(blocks);
      assert.equal(blocks.length,1);
      assert.equal(blocks[0].text, `At ${a} the cutoff is ${last}.`);
      assert.equal(blocks[0].layout,"mm");
      progress?.([{id:"1",text:last}]);
      return [{id:"1",text:`截止频率为${last}，电压为${a}。`}];
    },
  },run);
  const expected = "截止频率为$f \\sim$ 32 kHz，电压为2.2$^{+0.5}$ $V$。";
  const translated = exportFile(file,completed,false);
  assert.equal(translated,expected);
  assert.equal(seen[0],"f \\sim 32 kHz");
  const opened = markdownFile(translated).passages[0];
  assert.equal(opened.layout,part.layout);
  assert.deepEqual(opened.protected.map(item=>item.text).sort(),part.protected.map(item=>item.text).sort());
  for (const bad of [a, a+b+last, a+" "+b+" "+last, a+" "+last+" "+last]) {
    completed.clear();
    await translateFile(file,{ready,close(){},async translate(){return [{id:"1",text:bad}]}},run);
    assert.equal(completed.size,0,bad);
  }
});
