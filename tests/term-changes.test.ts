import assert from "node:assert/strict";
import { test } from "node:test";
import { exportFile, FileError, plainFile } from "../src/extension/files/document.js";
import { markdownFile } from "../src/extension/files/markdown.js";
import { canApply, findTerms, prepareCorrections, remainingTerms, termAt } from "../src/extension/files/term-changes.js";
import { subtitles } from "../src/extension/files/subtitles.js";

test("literal matches keep document order, stop at protected spans and accept a single occurrence", async () => {
  const file = plainFile("Test 1.\nTest 2.\nTest 3.\n100");
  const values = new Map([[2, ".* 结尾"], [0, ".* 起点.*"], [3, ".*"]]);
  const read = (index: number) => values.get(index);
  const found = (await findTerms(file, ".*", read))!;
  assert.equal(found.total, 3);
  assert.equal(termAt(found, 1).offset, 5);
  assert.equal(termAt(found, 2).line.index, 2);
  assert.deepEqual(await prepareCorrections(file, found, "$&", 1), [
    {index: 0, before: ".* 起点.*", after: ".* 起点$&"},
  ]);
  const changes = await prepareCorrections(file, found, "星");
  assert.deepEqual(changes.map(c => c.after), ["星 起点星", "星 结尾"]);
  assert(canApply(changes, read));
  values.set(2, "新校对");
  assert(!canApply(changes, read));
  assert.equal(await findTerms(file, ".*", read, () => false), undefined);
  assert.equal((await findTerms(file," ",read))!.total, 0);
});

test("a replacement containing the search term cannot re-select itself", async () => {
  const file = plainFile("First\nSecond");
  const text = ["湖的湖", "湖水"];
  const match = (await findTerms(file, "湖", i => text[i]))!;
  const [first] = await prepareCorrections(file, match, "镜湖", 0);
  const rest = remainingTerms(match,0,first);
  assert.equal(rest.total,2);
  assert.equal(termAt(rest,0).offset,3);
  assert.equal(termAt(rest,1).line.index,1);
  assert.deepEqual((await prepareCorrections(file,rest,"镜湖")).map(c=>c.after), ["镜湖的镜湖","镜湖水"]);
});

test("markers, reordered math, links and code stay literal in the downloaded file", async () => {
  const file = markdownFile("The $x$ and $y$ values.\n\nSee `x` or https://example.test/x.\n\nA link [x](https://test.invalid/x).");
  const values = ["x 为 ⟪FOLIO:1⟫，x 为 ⟪FOLIO:0⟫。", "查 ⟪FOLIO:0⟫ 或 ⟪FOLIO:1⟫。", "链接 ⟪FOLIO:0⟫x⟪FOLIO:1⟫。"];
  const read = (index: number) => values[index];
  assert.equal((await findTerms(file, "0", read))!.total, 0);
  assert.equal((await findTerms(file, "LO:", read))!.total, 0);
  assert.equal((await findTerms(file, "为 ⟪", read))!.total, 0);
  const found = (await findTerms(file, "x", read))!;
  assert.equal(found.total, 3);
  const updates = await prepareCorrections(file, found, "位置");
  assert.equal(updates.length, 2);
  for (const {index, after} of updates) values[index] = after;
  const result = exportFile(file, new Map(values.entries()), false);
  assert.equal(result, "位置 为 $y$，位置 为 $x$。\n\n查 `x` 或 https://example.test/x。\n\n链接 [位置](https://test.invalid/x)。");
  await assert.rejects(prepareCorrections(file, found, "$z$"), FileError);
});

test("no partial write for an invalid last line or excessive expansion", async () => {
  const file = plainFile("First\nLast");
  const values = ["沿岸", "岸".repeat(501)];
  const found = (await findTerms(file,"岸",i => values[i]))!;
  for (const value of ["⟪FOLIO:1⟫","\n字","河\0","字".repeat(210)]) {
    await assert.rejects(prepareCorrections(file,found,value),FileError);
  }
  assert.deepEqual(await prepareCorrections(file,found,"岸"),[]);
  assert.deepEqual(await prepareCorrections(file,found,""),[]);
  assert.equal(values[0], "沿岸");
});

test("subtitle terms stay out of headers, timestamps and style tags", async () => {
  const file = subtitles("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<i>Harbour.</i>\n", "vtt");
  const found = (await findTerms(file, "港", () => "⟪FOLIO:0⟫港。⟪FOLIO:1⟫"))!;
  const [change] = await prepareCorrections(file,found,"渔港");
  assert.equal(exportFile(file,new Map([[0,change.after]]),false),
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<i>渔港。</i>\n");
});
