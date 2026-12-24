import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { strToU8, unzipSync, zipSync } from "fflate";
import { epubFile, wordFile } from "../src/extension/files/archive.js";
import { editedTranslation, editorTokens, FileError, readingSource } from "../src/extension/files/document.js";
import { repack } from "../src/extension/files/repack.js";
import { restoreProtectedText } from "../src/shared/protected-text.js";
import { docx, epub } from "./fixtures/reading.js";

function domTest(name: string, run: () => void) {
  test(name, () => {
    const dom = new JSDOM();
    const {DOMParser, XMLSerializer} = globalThis;
    try {
      Object.assign(globalThis, {DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer});
      run();
    } finally {
      Object.assign(globalThis, {DOMParser, XMLSerializer});
      dom.window.close();
    }
  });
}
const parse = (bytes: Uint8Array) => new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
const font = new Uint8Array([0, 2, 255, 9, 8, 0, 22]);

domTest("DOCX preserves lists, cells, style boundaries, links and image relationships on repeated exports", () => {
  const source = unzipSync(docx);
  const name = "word/document.xml";
  source["word/media/photo.jpg"] = font;
  source[name] = strToU8(`<w:document xmlns:w="urn:word" xmlns:r="urn:ref"><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>The ship</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr>
      <w:r><w:t>See </w:t></w:r>
      <w:hyperlink r:id="rLink"><w:r><w:rPr><w:b/></w:rPr><w:t>this note</w:t></w:r></w:hyperlink>
      <w:del><w:r><w:t>secret</w:t></w:r></w:del>
      <w:r><w:t>.</w:t><w:drawing r:id="rPic"/></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Distance</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  </w:body></w:document>`);
  const file = wordFile(zipSync(source));
  assert.equal(file.passages.length, 3);
  assert(file.passages[0].heading);
  const note = file.passages[1];
  assert.equal(note.input, "See ⟪FOLIO:0⟫this note⟪FOLIO:1⟫.");
  assert.equal(readingSource(note), "See this note.");
  const body = editedTranslation(note, "查看‹注释›。");
  assert.equal(restoreProtectedText(body,editorTokens(note)), "查看‹注释›。");
  assert.throws(() => editedTranslation(note, "查看‹›注释。"), FileError);
  const translations = new Map([[0,"渡船"], [1,body],[2,"里程 <a> & 钱"]]);
  const archive = file.archive!;
  for (const both of [true,false,true]) {
    const zip = repack(archive.bytes,archive.changes(translations,both,false),false);
    const result = unzipSync(zip);
    assert.deepEqual(result["word/media/photo.jpg"], font);
    assert.deepEqual(result["_rels/.rels"],source["_rels/.rels"]);
    const doc = parse(result[name]);
    assert(!doc.querySelector("parsererror, a"));
    const nodes = (tag: string) => [...doc.getElementsByTagNameNS("urn:word",tag)];
    for (const tag of ["numPr", "drawing", "tbl", "tc", "pStyle", "del"]) assert.equal(nodes(tag).length, 1);
    assert.equal(nodes("br").length, both ? 3 : 0);
    assert.equal(nodes("hyperlink").length, both ? 2 : 1);
    const anchor = nodes("hyperlink").at(-1)!;
    assert.equal(anchor.textContent, "注释");
    assert.equal(anchor.getAttributeNS("urn:ref","id"), "rLink");
    assert.equal(nodes("b").length, both ? 2 : 1);
    assert(nodes("tc")[0].textContent!.includes("里程 <a> & 钱"));
  }
});

domTest("Word soft breaks and tab stops keep their reading order", () => {
  const name = "word/document.xml";
  const file = wordFile(zipSync({[name]: strToU8(`<document xmlns="urn:word"><body><p><r>
    <t>North</t><br/><t>East</t><br/><t>West</t><tab/><t>South</t>
    </r></p></body></document>`)}));
  const zip = file.archive!;
  const texts = new Map([[0,"北"],[1,"东"],[2,"西⟪FOLIO:0⟫南"]]);
  const output = wordFile(repack(zip.bytes,zip.changes(texts, true, false),false));
  assert.equal(output.raw, "North\n北\nEast\n东\nWest\tSouth\n西\t南");
});

domTest("EPUB3 stores mimetype first and leaves the spine, untouched chapters and images intact", () => {
  const source = unzipSync(epub);
  const page = "Book/a.xhtml";
  source["Book/图.png"] = font;
  source[page] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body>
    <p id="x"><a id="y" href="#x">Map</a> after <code>local()</code>.</p>
    <p>A second paragraph.</p></body></html>`);
  const file = epubFile(zipSync(source));
  const archive = file.archive!;
  const entry = file.passages[1];
  assert.equal(entry.input, "⟪FOLIO:0⟫Map⟪FOLIO:1⟫ after ⟪FOLIO:2⟫.");
  const values = new Map([[1, "请看⟪FOLIO:0⟫地图⟪FOLIO:1⟫ 和 ⟪FOLIO:2⟫。"]]);
  assert.throws(() => archive.changes(values,true,false), FileError);
  for (const both of [true,false]) {
    const packed = repack(archive.bytes,archive.changes(values, both, true),true);
    assert.equal(new DataView(packed.buffer).getUint16(8,true),0);
    assert.equal(new TextDecoder().decode(packed.slice(30,58)), "mimetypeapplication/epub+zip");
    const files = unzipSync(packed);
    for (const path of ["Book/图.png","Book/novel.opf","META-INF/container.xml"]) assert.deepEqual(source[path], files[path]);
    const doc = parse(files[page]);
    assert.equal(doc.querySelectorAll('[id="y"]').length,1);
    assert.equal(doc.querySelectorAll('[href="#x"]').length,both?2:1);
    assert.equal(doc.querySelector("p")!.textContent,(both?"Map after local().":"")+"请看地图 和 local()。");
    assert.equal(doc.querySelectorAll("p")[1].textContent,"A second paragraph.");
    assert.equal(doc.querySelectorAll("code").length,both?2:1);
  }
});

test("reject invalid, signed and ambiguous archives instead of delivering a corrupt download", () => {
  const make = (name:string) => zipSync({[name]:strToU8("untouched")});
  for (const bytes of [docx.slice(0,-1),make("../word.xml"),make("_xmlsignatures/sig1.xml"),
    make("META-INF/signatures.xml"),make("word/vbaProject.bin")]) {
    assert.throws(() => repack(bytes,new Map(),false), FileError);
  }
  const mismatch = docx.slice();
  mismatch[30] = 0;
  assert.throws(() => repack(mismatch,new Map(),false),FileError);
  assert.throws(() => repack(docx,new Map([["missing.xml","foo"]]),false),FileError);
});
