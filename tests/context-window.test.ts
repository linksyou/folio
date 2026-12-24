import assert from "node:assert/strict";
import { test } from "node:test";
import { contextFor, intactContext, isContext } from "../src/shared/translation-context.js";

test("keep a speaker's initials with the name, including the other side of a quote", () => {
  const lines = [
    ["The team called Dr. M. S. Rao. She agreed.", "The team called Dr. M. S. Rao.", "She agreed."],
    ["U.S. delegates arrived. They stayed.", "U.S. delegates arrived.", "They stayed."],
    ["She stopped. “Really?” He nodded.", "“Really?”", "He nodded."],
    ["天色晚了。“能赶上吗？”她点头。", "“能赶上吗？”", "她点头。"],
    ["他说：“走吧！”“好。”", "他说：“走吧！”", "“好。”"],
    ["Release v3.1.8 failed. Retry after 2.5 seconds.", "Release v3.1.8 failed.", "Retry after 2.5 seconds."],
    ["See Li et al. in Fig. 3. Same result.", "See Li et al. in Fig. 3.", "Same result."],
    ["Now? Yes! No.", "Yes!", "No."],
  ];
  for (const [source, ...expected] of lines) {
    assert.deepEqual(contextFor("dialogue", undefined, [source]).previous, expected);
    assert.deepEqual(intactContext([source]), expected);
  }
});

test("never send a clipped formula or orphaned answer from a previous sentence", () => {
  assert.deepEqual(intactContext(["Old. In Fig. 4 ⟪FOLIO:0⟫ grows. A new result."]), ["A new result."]);
  assert.deepEqual(intactContext(["解释如下。设 ⟪FOLIO:0⟫。“可见。”"]), ["“可见。”"]);
});

test("remove whole addresses and URLs before clipping a long unbroken line", () => {
  const name = "a".repeat(2048);
  const url = "https://example.org/" + name;
  const result = contextFor("article", "Header " + name + "@example.org", [
    "A " + name + "@example.org ends. View " + url + " here.",
    "www.example.org/" + name + " 末尾。末句。",
  ]);
  assert.deepEqual(result, { genre: "article", heading: "Header", previous: ["末尾。", "末句。"] });
  const prev = contextFor("article", undefined, ["A " + name + "@example.org ends. View " + url + " here."]);
  assert.deepEqual(prev.previous, ["A ends.", "View here."]);
  const nonLatin = contextFor("article", undefined, ["文".repeat(2048) + "。"]);
  assert(isContext(nonLatin));
  assert.equal(nonLatin.previous?.[0].length, 176);
});

test("paragraphs without punctuation remain separate reference lines", () => {
  assert.deepEqual(contextFor("dialogue", "Home", ["Earlier", "Home", "One more"]).previous, ["Earlier", "One more"]);
  assert.deepEqual(contextFor("article", undefined, ["First. Unfinished"]).previous, ["First.", "Unfinished"]);
  assert.deepEqual(intactContext(["First. Unfinished"]), ["First."]);
});
