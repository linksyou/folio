import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { fieldEdit } from "../src/extension/page/field-edit.js";

function fixture() {
  const doc = new JSDOM("<textarea>Blue light here</textarea><input value=Sun>").window.document;
  const field = doc.querySelector("textarea")!;
  const other = doc.querySelector("input")!;
  field.focus();
  field.setSelectionRange(5, 10);
  const edit = fieldEdit(field, () => field.isConnected && !field.readOnly);
  const events: string[] = [];
  for (const event of ["beforeinput", "input", "change", "submit", "keydown"]) {
    doc.addEventListener(event, e => events.push(e.type));
  }
  return { doc, field, other, edit, events };
}

test("edit only the selected range, including a surrogate pair, in editors without insertText", () => {
  const {field, edit, events} = fixture();
  assert.equal(edit.text, "light");
  assert.equal(edit.replace("☀🌻"),undefined);
  assert.equal(field.value,"Blue ☀🌻 here");
  assert.deepEqual([field.selectionStart,field.selectionEnd],[8,8]);
  assert.deepEqual(events,["beforeinput","input"]);
});

test("never continue into a stale selection or a field changed by the page", () => {
  for (const change of ["text","selection","readonly","remove","focus","cancel"]) {
    const {field,other,edit,events} = fixture();
    field.addEventListener("beforeinput",e => {
      if (change === "selection") field.setSelectionRange(0,4);
      if (change === "readonly") field.readOnly = true;
      if (change === "text") field.value = "New text";
      if (change === "remove") field.remove();
      if (change === "focus") other.focus();
      if (change === "cancel") e.preventDefault();
    });
    assert(edit.replace("Translated"));
    assert.equal(field.value,change === "text" ? "New text" : "Blue light here");
    assert.equal(other.value, "Sun");
    assert.deepEqual(events,["beforeinput"]);
  }
});

test("losing focus or changing the selection never moves focus back or sends an edit", () => {
  const {field, other, edit, events, doc} = fixture();
  other.focus();
  assert.equal(edit.replace("A"),"选区已变化");
  assert.equal(doc.activeElement,other);
  field.focus();
  field.setSelectionRange(5,5);
  assert(!edit.valid());
  assert.equal(edit.replace("B"),"选区已变化");
  assert.equal(field.value,"Blue light here");
  assert.deepEqual(events,[]);
});

test("reject a newline or overlong replacement without truncating a single-line control", () => {
  const {other,events} = fixture();
  other.maxLength = 5;
  other.focus();
  other.setSelectionRange(1,1);
  const all = fieldEdit(other,()=>true);
  assert.equal(all.text,"Sun");
  assert.equal(all.replace("夕\n阳"),"含有换行");
  assert.equal(all.replace("Sunset"),"超出字数");
  assert.equal(other.value,"Sun");
  assert.deepEqual(events,[]);
});

test("a declined native edit preserves the caret and never falls through to a second write", () => {
  const {doc,field,events} = fixture();
  field.setSelectionRange(4,4);
  doc.queryCommandSupported = () => true;
  doc.execCommand = command => {
    assert.equal(command,"insertText");
    return false;
  };
  assert.equal(fieldEdit(field,()=>true).replace("Light"),"未替换");
  assert.equal(field.value,"Blue light here");
  assert.deepEqual([field.selectionStart,field.selectionEnd],[4,4]);
  assert.deepEqual(events,["beforeinput"]);
});

test("use just the visible selection and release its live range after reading geometry", () => {
  const {field, edit, doc} = fixture();
  const Rect = doc.defaultView!.DOMRect;
  const box = new Rect(20,30,200,250);
  field.getBoundingClientRect = () => box;
  const released: boolean[] = [];
  let target = new Rect(6,75,300,35);
  Object.assign(field, {createValueRange(start: number,end: number) {
    assert.deepEqual([start,end],[5,10]);
    return {getBoundingClientRect:()=>target, disconnect(){ released.push(true); }};
  }});
  assert.deepEqual(edit.rect().toJSON(),new Rect(20,75,200,35).toJSON());
  target = new Rect(5,-600,210,35);
  assert.equal(edit.rect(),box);
  assert.equal(released.length,2);
  Object.assign(field, {createValueRange:()=>{throw Error("unsupported");}});
  assert.equal(edit.rect(),box);
});
