import { readingInk, readingTheme } from "../src/extension/theme.js";
import { captionCeiling } from "../src/extension/files/cue-fit.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { captionLines, captionStyle, defaultCaptions, positionCue, repaintCue } from "../src/extension/caption-style.js";
import { INKS, normalizeTranslationStyle, translationStyleCss } from "../src/extension/translation-style.js";

const luminance = (hex:string) => hex.match(/[0-9a-f]{2}/giu)!.map(part=>parseInt(part,16)/255)
  .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
  .reduce((sum,value,i)=>sum+value*[.2126,.7152,.0722][i],0);

test("small text, toolbar selections and field hints remain legible in both themes", () => {
  const css = readFileSync(new URL("../src/extension/ui.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /--(?:muted|ink|paper|canvas|accent|tint|action|on-action)\s*:/);
  const palettes = [...readingTheme(":root").matchAll(/:root\s*\{([^}]+)\}/g)];
  assert.equal(palettes.length, 2);
  for (const [, block] of palettes) {
    const palette = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)].map(([, key, hex]) => [key, luminance(hex)]));
    for (const pair of ["on-action/action", "accent/tint", "accent/paper", "accent/wash", "ink/canvas",
      "ink/paper", "muted/paper", "muted/canvas", "muted/wash", "success/tint", "error/warning",
      "rail-ink/rail-paper", "ink/rail-paper", "accent/rail-paper", "ink/settings-paper", "muted/settings-paper",
      "reading-ink/paper", "reading-ink/settings-paper", "reading-ink/canvas", "reading-ink/tint"]) {
      const [a, b] = pair.split("/").map(name => palette[name]);
      const ratio = (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      assert(ratio >= 4.5, pair+" contrast "+ratio);
    }
  }
  // Alpha applied on top of --muted would undo the contrast of this palette.
  assert.match(css, /::placeholder\s*\{\s*color:\s*var\(--muted\);\s*opacity:\s*1;/);
});

test("each ink is readable on both the paper and tinted preview surfaces",()=>{
  for (const [ink,palette] of Object.entries({default:readingInk, ...INKS})) {
    const css = translationStyleCss(normalizeTranslationStyle({ink,preset:"background"}));
    for (const theme of ["light","dark"] as const) {
      assert(css.includes(palette[theme]));
      const text = luminance(palette[theme]);
      for (const background of theme==="light"?["#fcf9f1","#f8f5ed","#f7e8dc"]:["#24211d","#1e1b18","#3c2b24"]) {
        const paper = luminance(background);
        const ratio = (Math.max(text,paper)+.05)/(Math.min(text,paper)+.05);
        assert(ratio >= 4.5,ink+" contrast "+ratio);
      }
    }
  }
  assert.equal(normalizeTranslationStyle({ink:"constructor"}).ink,undefined);
  const literal = normalizeTranslationStyle({ink:"pine",textColor:"#bACDef"});
  assert.equal(literal.ink,undefined);
  assert.equal(literal.textColor,"#bacdef");
});

test("caption styles only accept bounded numbers and native cues stay above controls",()=>{
  assert.deepEqual(captionStyle({size:NaN,offset:"99%",opacity:Infinity}),defaultCaptions);
  const style=captionStyle({size:9000,offset:80,opacity:-10});
  assert.deepEqual(style,{size:150,offset:60,opacity:0,translationFirst:false});
  const cue = {} as VTTCue;
  positionCue(cue,style);
  assert.equal(cue.line,22);
  assert.equal(cue.snapToLines,false);
  positionCue(cue,defaultCaptions);
  assert.equal(cue.line,82);
});

test("caption order is optional, limited to display and preserves literal cue text", () => {
  const legacy = captionStyle({size:100,opacity:80,offset:0});
  assert.equal(captionStyle({translationFirst:"true"}).translationFirst, false);
  assert.equal(captionLines("A & B", "<等>", legacy), "A &amp; B\n&lt;等&gt;");
  const first = captionStyle({translationFirst:true});
  assert.equal(captionLines("A & B", "<等>", first), "&lt;等&gt;\nA &amp; B");
  assert.equal(captionLines("", "只有译文", first), "只有译文");
  assert.equal(captionLines("Source", "", first), "Source");
});

test("long bilingual cues stay above the native controls and short cues can use the full size", () => {
  assert.equal(captionCeiling(288, 162, [5, 4], 0), undefined);
  const long = captionCeiling(288, 162, [31, 20], 0)!;
  assert(long >= 14 && long <= 16);
  assert.equal(captionCeiling(1280, 720, [31, 20], 0), undefined);
  assert(captionCeiling(288, 162, [31, 20], 45)! < long);
  assert.equal(captionCeiling(288, 162, [], 0), undefined);
  assert.equal(captionCeiling(288, 162, [1000], 0), 11);
});

test("a paused repaint updates only the active, showing cue and restores its exact line", () => {
  let line: VTTCue["line"] = 0;
  const changes: VTTCue["line"][] = [];
  const track = { mode: "showing" };
  const cue = { track, text: "A & B", startTime: 3, endTime: 7,
    get line() { return line; },
    set line(value: VTTCue["line"]) { changes.push(value); line = value; },
  } as unknown as VTTCue;
  repaintCue(cue, 2.99);
  repaintCue(cue, 7);
  track.mode = "hidden";
  repaintCue(cue, 4);
  assert.deepEqual(changes, []);
  track.mode = "showing";
  repaintCue(cue, 3);
  line = 71;
  repaintCue(cue, 6.99);
  assert.deepEqual(changes, [1, 0, 0, 71]);
  assert.deepEqual([cue.startTime, cue.endTime, cue.text], [3, 7, "A & B"]);
});
