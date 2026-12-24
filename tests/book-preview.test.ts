import assert from "node:assert/strict";
import { test } from "node:test";
import { bookPreview } from "../src/extension/files/book-preview.js";
import { plainFile } from "../src/extension/files/document.js";

const book = () => plainFile(Array.from({ length: 200 }, (_, i) => "Chapter " + i + ".").join("\n\n"));

test("the saved source window starts near the bookmark and does not duplicate a document", () => {
  const file = book();
  const initial = bookPreview(file)!;
  assert.equal(initial.start, 0);
  assert.equal(initial.file.passages.length, 40);
  const deep = bookPreview(file, 90)!;
  assert.equal(deep.start, 87);
  assert.equal(deep.file.passages[3].source, "Chapter 90.");
  assert.equal(deep.file.raw, "");
  assert.deepEqual(Object.keys(deep.file).sort(), ["format", "passages", "raw"]);
  assert.deepEqual(structuredClone(deep), deep);
  assert.equal(bookPreview(file, 200), undefined);
  assert.equal(bookPreview(file, -1), undefined);
});

test("a large neighbouring paragraph never crowds out the bookmark", () => {
  const file = book();
  for (const index of [89,91]) file.passages[index].source = "语".repeat(32_769);
  const preview = bookPreview(file, 90)!;
  assert.equal(preview.start, 90);
  assert.equal(preview.file.passages.length, 1);
  assert.equal(bookPreview(file, 91), undefined);
  const last = bookPreview(file, 199)!;
  assert.equal(last.file.passages.length, 4);
  assert.equal(last.file.passages.at(-1)?.source, "Chapter 199.");
});

test("short prose opens normally, short PDFs can begin reading before the parser finishes", () => {
  const file = plainFile("First.\n\nSecond.");
  assert.equal(bookPreview(file), undefined);
  file.pdf = { pages: [], draw: async () => {}, close() {} };
  const preview = bookPreview(file)!;
  assert(preview);
  assert.equal(structuredClone(preview).file.pdf, undefined);
});
