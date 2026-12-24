import assert from "node:assert/strict";
import { test } from "node:test";
import { requestedText } from "../scripts/model-tap.js";

test("a measured request never includes the previous passage as its target", () => {
  const content = "Which one?";
  const previous = "In the first paragraph.";
  const role = { content: "Instruction" };
  const reference = { preceding: [previous] };
  for (const name of ["词句", "段落"]) {
    const label = `上下文：${JSON.stringify([previous])}\n目标${name}：${JSON.stringify(content)}`;
    assert.equal(requestedText([role,{content:label}]),content);
  }
  assert.equal(requestedText([{content:previous + "\nInstruction\n\n" + content}]), content);
  assert.equal(requestedText([role,{content:JSON.stringify({reference,translate:content})}]),content);
  assert.equal(requestedText([role,{content:JSON.stringify({reference,translate:{"1":content,"2":"Next."}})}]),content + "\nNext.");
  for (const rows of [[{id:"one", text:content}], [["one", content]]]) {
    assert.equal(requestedText([role,{content:JSON.stringify(rows)}]),content);
  }
});
