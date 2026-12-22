import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { strToU8, unzipSync, zipSync } from "fflate";
import { epubFile, wordFile } from "../src/extension/files/archive.js";
import { FileError, checked, displayText, editedTranslation, exportFile, passage, plainFile, plainPages, readingSource } from "../src/extension/files/document.js";
import { restoreProtectedText } from "../src/shared/protected-text.js";
import { markdownFile } from "../src/extension/files/markdown.js";
import { subtitles } from "../src/extension/files/subtitles.js";
import { openFile } from "../src/extension/files/open.js";
import { translateFile } from "../src/extension/files/translate.js";
import { splitText } from "../src/shared/split-text.js";
import { AppError } from "../src/shared/errors.js";
import { docx, epub, markdown, vtt } from "./fixtures/reading.js";

const load = (name: string, value: string | Uint8Array<ArrayBuffer>) =>
  openFile(new File([value], name), new AbortController().signal, () => {});

test("TXT masks addresses, handles empty pages and avoids duplicate skipped lines", () => {
  const doc = plainPages(["", "Visit https://example.org or write to a@b.org.\n123", "", "天气很好"], "页", "");
  assert.equal(doc.passages[0].input, "Visit ⟪FOLIO:0⟫ or write to ⟪FOLIO:1⟫.");
  assert.deepEqual(doc.passages.map(p => p.label), ["第 2 页", undefined, "第 4 页"]);
  const result = exportFile(doc, new Map([[0, "访问 ⟪FOLIO:0⟫ 或联系 ⟪FOLIO:1⟫。"], [2, "天气很好"]]), true);
  assert.equal(result, "\n\nVisit https://example.org or write to a@b.org.\n访问 https://example.org 或联系 a@b.org。\n123\n\n\n\n天气很好");
  assert.throws(() => exportFile(doc, new Map(), true), FileError);
});

test("EPUB keeps parent prose, code, breaks and chapter order. Word keeps tabs, excludes deleted text", () => {
  const dom = new JSDOM();
  const parser = globalThis.DOMParser;
  globalThis.DOMParser = dom.window.DOMParser;
  try {
    const archive = unzipSync(epub);
    archive["Book/a.xhtml"] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body>
      <div>First <b>run</b> <code>secret()</code> now.<ul><li>Next<br/>Step</li></ul>Last.</div>
      <pre>const doNotSend = 1;\nreturn doNotSend;</pre><nav>ignore</nav></body></html>`);
    const book = epubFile(zipSync(archive));
    assert.equal(book.passages[0].heading, true);
    assert.equal(book.passages[1].label, "第 2 章");
    assert.equal(book.passages[1].input, "First run ⟪FOLIO:0⟫ now.");
    assert.deepEqual(book.passages.slice(2).map(p => p.input), ["Next","Step","Last.",""]);
    const result = exportFile(book, new Map(book.passages.map((p,i) => [i, p.input.replace("First run", "请执行")])), false);
    assert(result.includes("请执行 secret() now."));
    assert(result.endsWith("const doNotSend = 1;\nreturn doNotSend;"));
    assert(!result.includes("ignore"));
    archive["Book/a.xhtml"] = strToU8('<!DOCTYPE html [<!ENTITY local "x">]><body>&local;</body>');
    assert.throws(() => epubFile(zipSync(archive)), FileError);
    const word = unzipSync(docx);
    word["word/document.xml"] = strToU8(`<w:document xmlns:w="urn:word"><w:body><w:p><w:r>
      <w:t>When</w:t><w:tab/><w:t>where</w:t><w:br/><w:t>Tomorrow</w:t></w:r>
      <w:del><w:r><w:t>private</w:t></w:r></w:del></w:p></w:body></w:document>`);
    assert.equal(wordFile(zipSync(word)).raw, "When\twhere\nTomorrow");
  } finally {
    globalThis.DOMParser = parser;
    dom.window.close();
  }
});

test("BOM, CRLF, UTF-16 and abort signals", async () => {
  const doc = await load("TEXT.TXT", "\ufeffOne\r\n\r\nTwo\r\n");
  assert.equal(exportFile(doc, new Map([[0,"一"], [1,"二"]]), true), "\ufeffOne\r\n一\r\n\r\nTwo\r\n二\r\n");
  assert.equal((await load("file.txt", new Uint8Array([0xff, 0xfe, 97, 0, 98, 0]))).raw, "ab");
  await assert.rejects(openFile(new File(["hi"], "a.txt"), AbortSignal.abort(), () => {}), { name: "AbortError" });
});

test("unreadable files and over-limit input produce actionable errors", async () => {
  for (const [name, value] of [["book.exe", "Hello"], ["doc.txt", "a\0b"], ["hello.txt", "123\n\n"],
    ["book.md", "~~~\ncode!\n~~~"], ["book.txt", "a\n".repeat(12001)], ["huge.txt", "z".repeat(2_000_001)]]) {
    await assert.rejects(load(name, value), FileError);
  }
  await assert.rejects(load("bytes.txt", new Uint8Array([255, 2, 3])), FileError);
  assert.throws(() => checked(plainFile("https://example.com")), FileError);
});

test("Markdown leaves code fences and metadata untouched, masks URLs and inline code", () => {
  const doc = markdownFile(markdown);
  assert(!doc.passages.some(p => p.input.includes("keep-local")));
  assert(doc.passages[0].heading);
  const part = doc.passages.find(p => p.source.startsWith("[Read"))!;
  assert.equal(restoreProtectedText(part.input, part.protected), part.source);
  assert.equal(readingSource(part), "Read the timetable before taking the ferry.keep-local().");
  const out = exportFile(doc, new Map(doc.passages.map((p,i) => [i, p.input.replaceAll("the", "THE")])), false);
  assert(out.startsWith("---\nauthor: keep-local\n---"));
  assert(out.endsWith('~~~js\nconst secret = "keep-local";\n~~~\n'));
  assert(out.includes("[Read THE timetable](https://example.org/keep-local)"));
});

test("Markdown link, list and emphasis boundaries are valid in both languages", () => {
  const doc = markdownFile("- [Map](keep-local)\n- **Hello**\n- `echo` works\n");
  const results = new Map(doc.passages.map((p,i) => [i, p.input.replace("Map", "地图").replace("Hello", "你好").replace("works", "可用")]));
  assert.equal(exportFile(doc, results, true), "- [Map](keep-local)　／　[地图](keep-local)\n- **Hello**　／　**你好**\n- `echo` works　／　`echo` 可用\n");
  assert.equal(exportFile(doc, results, false), "- [地图](keep-local)\n- **你好**\n- `echo` 可用\n");
});

test("Markdown table bars and model markup cannot add columns or an HTML image", () => {
  const table = markdownFile("| City | Year |\n| --- | --- |\n| Paris | 2020 |\n");
  assert.equal(table.passages.filter(p => p.input).length, 3);
  const output = exportFile(table, new Map([[0, "城市 | \\ 省份"], [1, "年份"], [2, "<img src=x>"]]), false);
  assert(output.includes("城市 \\| \\\\ 省份"));
  assert(output.includes("\\<img src=x\\>"));
  assert(output.endsWith(" | 2020 |\n"));
});

test("local edits keep markdown formatting, literal dollar math, URLs and code out of model text", () => {
  const raw = "Read [this](keep-local) with `x = 9` and $a+b$.\n\n$$\nx+1\n$$\n";
  const doc = markdownFile(raw);
  assert.equal(doc.passages.length, 2);
  const [p, formula] = doc.passages;
  assert.equal(formula.input, "");
  assert(!/keep-local|x = 9|a\+b/u.test(p.input));
  assert.equal(readingSource(p), "Read this with x = 9 and a+b.");
  const edit = editedTranslation(p, "阅读[此文](keep-local)，并留意 `x = 9` 和 $a+b$。");
  assert.equal(displayText(p, edit), "阅读此文，并留意 x = 9 和 a+b。");
  assert.equal(exportFile(doc, new Map([[0, edit]]), false), "阅读[此文](keep-local)，并留意 `x = 9` 和 $a+b$。\n\n$$\nx+1\n$$\n");
  assert.throws(() => editedTranslation(p, "阅读此文，不要跳过内容。"), FileError);
  assert.throws(() => editedTranslation(p, "  "), FileError);
  assert.throws(() => editedTranslation(p, p.source + " ⟪FOLIO:123⟫"), FileError);
});

test("VTT skips NOTE, REGION and STYLE and preserves timestamps even with whitespace separators", () => {
  const raw = vtt.replace("NOTE", "STYLE\n::cue { color: white; }\n\nREGION\nid:one\n\nNOTE").replace("\n\nline-1", "\n  \nline-1");
  const doc = subtitles(raw, "vtt");
  assert.equal(doc.passages.length, 6);
  const output = exportFile(doc, new Map(doc.passages.map((p, i) => [i, "译文 " + i])), false);
  assert.equal(output, doc.passages.reduce((value,p,i) => value.replace(p.source, "译文 " + i), raw));
  assert.deepEqual(doc.passages[5].cue, { start: 15, end: 18 });
});

test("SRT masks markup and speaker style, disallows reordered markers and bogus captions", () => {
  const raw = "3\n00:00:00,010 --> 00:00:02,300\n{\\an8}<i>Wait!\nCome here!</i>\n";
  const doc = subtitles(raw, "srt");
  assert.equal(doc.passages[0].input, "⟪FOLIO:0⟫⟪FOLIO:1⟫Wait!\nCome here!⟪FOLIO:2⟫");
  assert.throws(() => exportFile(doc, new Map([[0,"⟪FOLIO:1⟫⟪FOLIO:0⟫翻译⟪FOLIO:2⟫"]]), false), FileError);
  const output = exportFile(doc, new Map([[0,"⟪FOLIO:0⟫⟪FOLIO:1⟫等等\n\n-->\n<hi>⟪FOLIO:2⟫"]]), false);
  assert(output.endsWith("{\\an8}<i>等等 --&gt; &lt;hi&gt;</i>\n"));
  assert.equal(subtitles(output,"srt").passages.length, 1);
});

test("reject malformed timestamps, inverted times, missing separators or VTT headers", () => {
  for (const line of ["00:01.000 --> 00:01.000","00:60.000 --> 01:01.000","00:01.000 -> 00:02.000", "99:xx.000 --> 20:00.000"]) {
    assert.throws(() => subtitles(line + "\nhello", "srt"), FileError);
  }
  assert.throws(() => subtitles("hello", "vtt"), FileError);
  assert.throws(() => subtitles("00:01.000 --> 00:02.100\nhello\n00:02.100 --> 00:03.000\nthere", "srt"), FileError);
});

test("address masking avoids literal markers and keeps adjacent URLs and markup distinct", () => {
  const doc = markdownFile("Note ⟪FOLIO:0⟫ `foo()` https://example.org/a then [read](https://example.org/b) or write to name@example.org.");
  const part = doc.passages[0];
  assert(!part.protected.some(p => p.token === "⟪FOLIO:0⟫"));
  assert(!part.input.includes("example.org"));
  assert.equal(restoreProtectedText(part.input, part.protected), part.source);
  assert.deepEqual(splitText("abcdef⟪FOLIO:1234567890⟫z", 7), ["abcdef", "⟪FOLIO:1234567890⟫", "z"]);
});

test("long chunks do not split a marker or emoji", () => {
  assert.throws(() => splitText("😀", 1), RangeError);
  for (const n of [2, 5, 19, 24, 60]) {
    const original = "🙂".repeat(18) + "⟪FOLIO:1111⟫" + "x".repeat(130);
    const chunks = splitText(original, n);
    assert.equal(chunks.join(""), original);
    assert(chunks.every(s => !/[\uD800-\uDFFF]/u.test(s) && (!s.includes("⟪") || s.includes("⟪FOLIO:1111⟫"))));
  }
  assert.equal(passage("Hello", 0, 5).input, "Hello");
});

test("file workers prioritize the viewport, deduplicate repeated inputs and resume completed items", async () => {
  const file = plainFile("Already done\nOne\nTwo\nThree\nOne\nThree");
  const calls: string[] = [];
  const completed = new Map([[0, "先前的译文"]]);
  const updates = new Set<number>();
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision: "1" }),
    async translate(blocks, _priority, progress) {
      calls.push(...blocks.map(b => b.text));
      const output = blocks.map(b => ({ id: b.id, text: "翻译 " + b.text }));
      progress?.(output);
      return output;
    }, close() {},
  }, { visible: new Set([3]), completed, retrySingles: false, update(i) { updates.add(i); } });
  assert.equal(calls[0], "Three");
  assert.equal(calls.length, 3);
  assert.deepEqual([...updates].sort(), [1,2,3,4,5]);
  assert.equal(completed.size, 6);
  assert.equal(completed.get(3), completed.get(5));
});

test("closing a file between dispatch and response cannot mark a new file complete", async () => {
  let current = true;
  const completed = new Map<number, string>();
  await translateFile(plainFile("The old file"), {
    ready: Promise.resolve({ target: "zh-CN", revision: "1" }),
    async translate(_blocks, _priority, preview) {
      current = false;
      const result = [{ id: "1", text: "旧文件" }];
      preview?.(result);
      return result;
    }, close() {},
  }, { current: () => current, visible: new Set(), completed, retrySingles: false,
    update() { assert.fail("An old result reached the new file"); } });
  assert.equal(completed.size, 0);
});

test("lost markers fail a document batch, a connection failure stops dispatch", async () => {
  const file = markdownFile("[Read](local) now.");
  let failed = false, closed = false;
  const prefs = { ready: Promise.resolve({ target: "zh-CN" as const, revision: "1" }), close() { closed = true; } };
  const run = { visible: new Set<number>(), completed: new Map(), retrySingles: false,
    update(_: number, _text: string, state: string) { if (state === "failed") failed = true; } };
  await translateFile(file, { ...prefs, async translate() { return [{ id: "1", text: "wrong" }]; } }, run);
  assert(failed && !run.completed.size);
  await assert.rejects(translateFile(file, { ...prefs, async translate() {
    throw new AppError("NETWORK_ERROR","failed");
  } }, run), { code: "NETWORK_ERROR" });
  assert(closed);
});
