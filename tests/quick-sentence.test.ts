import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { containingSentence, sentenceChoice } from "../src/extension/page/quick-sentence.js";

function around(text: string, fragment: string) {
  const start = text.indexOf(fragment);
  assert(start >= 0);
  const span = containingSentence(text,start,start+fragment.length);
  return span && text.slice(span.start,span.end);
}

test("expand within one sentence, keeping decimals, abbreviations, emoji and quotes", () => {
  assert.equal(around("First. Dr. Fox has 2.5 days. Last.","Fox "), "Dr. Fox has 2.5 days.");
  assert.equal(around("🌑 很晚了。“天明再走吧。”她说。","再走"),"“天明再走吧。”");
  assert.equal(around("Wait! It’s on me. Are you sure?"," on me."),"It’s on me.");
});

test("do not extend a full or cross-sentence range, fragment, multi-line or excessive selection", () => {
  for (const [s,key] of [
    ["Good morning. Go home.","Good morning."], ["Good morning. Go home.","morning. Go"],
    ["Open the","the"], ["Save\nthe files.","files"], ["  . "," "],
    ["The files " + "stay ".repeat(120) + "here.","files"],
    ["The " + "blue ".repeat(900) + "book.","book"],
  ]) assert.equal(around(s,key),undefined);
});

test("expansion preserves backward selection direction, ignores a later selection or edited text", () => {
  const {window} = new JSDOM("<p>Turn the page. Stay here.</p>");
  try {
    const p = window.document.querySelector("p")!.firstChild!;
    const selection = window.getSelection()!;
    const select = () => selection.setBaseAndExtent(p,13,p,9);
    select();
    const toggle = sentenceChoice(selection.getRangeAt(0).cloneRange());
    assert(toggle);
    assert(toggle(false));
    assert.equal(selection.toString(),"Turn the page.");
    assert.equal(selection.focusOffset,0);
    assert(toggle(true));
    assert.equal(selection.toString(),"page");
    assert.equal(selection.anchorOffset,13);
    selection.setBaseAndExtent(p,5,p,8);
    assert.equal(toggle(false),false);
    assert.equal(selection.toString(),"the");
    p.nodeValue = "Keep the page. Stay here.";
    select();
    assert.equal(toggle(false),false);
  } finally { window.close(); }
});

test("do not extend through a link, inline code or form", () => {
  const {window} = new JSDOM("<p>Read this. <a>See also.</a></p><p>Do it. <code>cmd</code></p><label>Read it.</label>");
  try {
    for (const parent of window.document.querySelectorAll("p,a,code,label")) {
      const range = window.document.createRange();
      range.setStart(parent.firstChild!,0);
      range.setEnd(parent.firstChild!,2);
      assert.equal(sentenceChoice(range),undefined);
    }
  } finally { window.close(); }
});
