import assert from "node:assert/strict";
import { test } from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { markdownFile } from "../src/extension/files/markdown.js";
import { markdownProse } from "../src/extension/files/markdown-output.js";
import { exportFile, FileError } from "../src/extension/files/document.js";
import { subtitles } from "../src/extension/files/subtitles.js";

test("bilingual Markdown keeps one heading, one list item and a nested quote, with separate paragraphs", () => {
  const file = markdownFile("# Title\n\n> Quote\n\n> 10. Step\n\nPlain text\n");
  const output = exportFile(file, new Map(["标题", "引文", "步骤", "正文"].map((s, i) => [i, s])), true);
  assert.equal(output, "# Title\n\n标题\n\n> Quote\n>\n> 引文\n\n> 10. Step\n>\n>     步骤\n\nPlain text\n\n正文\n");
  const tree = fromMarkdown(output);
  assert.deepEqual(tree.children.map(n => n.type), ["heading", "paragraph", "blockquote", "blockquote", "paragraph", "paragraph"]);
  const quote = tree.children[3];
  assert(quote.type === "blockquote" && quote.children[0].type === "list");
  assert.equal(quote.children[0].children.length, 1);
  assert.equal(quote.children[0].children[0].children.length, 2);
});

test("tables, Setext headings and closing hashes stay on their physical line", () => {
  const file = markdownFile("Title\n===\n\n## Book ##\n\n| City | Year |\n| --- | --- |\n| Paris | 2020 |\n");
  const values = ["标题", "手册", "城市", "年份", "巴黎"];
  const output = exportFile(file, new Map(values.map((s,i) => [i, s])), true);
  assert.equal(output, "Title<br>标题\n===\n\n## Book<br>手册 ##\n\n| City<br>城市 | Year<br>年份 |\n| --- | --- |\n| Paris<br>巴黎 | 2020 |\n");
});

test("a partial export keeps missing source text, order, cue times and original metadata", () => {
  const raw = "1\n00:00:00,500 --> 00:00:01,310\nOne\n\n2\n00:00:02,840 --> 00:00:05,000\nTwo\n";
  const file = subtitles(raw, "srt");
  const done = new Map([[1, "二"]]);
  assert.throws(() => exportFile(file, done, true), FileError);
  assert.equal(exportFile(file, done, true, true), raw.replace("Two", "Two\n二"));
  assert.equal(exportFile(file, done, false, true), raw.replace("Two", "二"));
});

test("safe punctuation and variable names survive while untrusted Markdown stays prose", () => {
  const note = "C# · x_y_z · 分组 [A] · 第 #1 名 · 10 * 20";
  assert.equal(markdownProse(note), note);
  for (const syntax of ["# Injected", "3. Injected", "[label](https://example.com)", "<a href='x'>hi</a>"]) {
    const tree = fromMarkdown(markdownProse(syntax));
    assert.equal(tree.children[0].type, "paragraph");
    assert.equal(tree.children[0].children.every(p => p.type === "text"), true);
  }
  const file = markdownFile("See [our policy](private).");
  assert.equal(file.passages[0].layout, "()");
  assert.throws(() => exportFile(file, new Map([[0, "查看细则⟪FOLIO:0⟫⟪FOLIO:1⟫。"]]), false), FileError);
});
