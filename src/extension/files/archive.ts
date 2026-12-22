import { Unzip, UnzipInflate } from "fflate";
import { FileError, passage, plainFile, type ReadingFile } from "./document.js";

const MAX_TEXT_BYTES = 12 * 1024 * 1024;

function entries(bytes: Uint8Array, include: (name: string) => boolean): Map<string, string> {
  const result = new Map<string, string>();
  let remaining = MAX_TEXT_BYTES, count = 0;
  const zip = new Unzip(file => {
    if (++count > 8_000) throw new FileError("压缩包中的文件过多。");
    if (!include(file.name)) return;
    if ((file.originalSize ?? 0) > remaining) throw new FileError("文档解压后过大，请分章节导入。");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let content = "";
    file.ondata = (error, piece, final) => {
      if (error) throw error;
      remaining -= piece.length;
      if (remaining < 0) throw new FileError("文档解压后过大，请分章节导入。");
      content += decoder.decode(piece, { stream: !final });
      if (final) result.set(file.name, content);
    };
    file.start();
  });
  zip.register(UnzipInflate);
  for (let pos = 0; pos < bytes.length; pos += 4096) {
    zip.push(bytes.subarray(pos, pos + 4096), pos + 4096 >= bytes.length);
  }
  return result;
}

function xml(source?: string) {
  if (!source || /<!ENTITY\b/iu.test(source)) throw new FileError("文档内容缺失或不受支持。");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror")) throw new FileError("文档结构损坏，无法读取。");
  return doc;
}

export function wordFile(bytes: Uint8Array): ReadingFile {
  const archive = entries(bytes, name => name === "word/document.xml");
  const doc = xml(archive.get("word/document.xml"));
  const ns = doc.documentElement.namespaceURI;
  function text(node: Element, depth: number): string {
    if (depth > 128) throw new FileError("Word 文档结构过深。");
    if (node.namespaceURI === ns) {
      switch (node.localName) {
        case "del": case "moveFrom": case "instrText": case "pPr": case "rPr": return "";
        case "t": return node.textContent ?? "";
        case "br": case "cr": return "\n";
        case "tab": return "\t";
      }
    }
    return Array.from(node.children, child => text(child, depth + 1)).join("")
      + (node.namespaceURI === ns && node.localName === "p" ? "\n\n" : "");
  }
  const lines = text(doc.documentElement, 0).trim();
  if (!lines.length) throw new FileError("这份 Word 文档没有可读取的正文。");
  return { ...plainFile(lines), note: "按段落读取正文，导出为纯文本。" };
}

const block = /^(?:article|aside|blockquote|br|div|dl|dt|dd|figcaption|h[1-6]|li|ol|p|section|td|th|ul)$/u;

// Flatten XHTML in reading order. Text on either side of a child list or a
// block quote still belongs in the book. Code remains local and in the export.
function appendChapter(file: ReadingFile, doc: Document, number: number) {
  const body = doc.getElementsByTagNameNS("*", "body")[0];
  if (!body) throw new FileError("电子书章节缺少正文。");
  const first = file.passages.length;
  let line = "";
  let ranges: [number, number][] = [];
  function flush(heading = false) {
    const source = line.trim();
    if (source) {
      if (file.passages.length >= 12_000 || file.raw.length + source.length > 2_000_000) {
        throw new FileError("电子书内容过多，请分章节导入。");
      }
      if (file.raw) file.raw += "\n\n";
      const start = file.raw.length;
      const trim = line.indexOf(source);
      file.raw += source;
      const part = passage(source, 0, source.length, ranges.map(([a,b]) =>
        [Math.max(0, a - trim), Math.min(source.length, b - trim)]));
      part.start = start;
      part.end = file.raw.length;
      if (heading) part.heading = true;
      if (file.passages.length === first) part.label = `第 ${number} 章`;
      file.passages.push(part);
    }
    line = "";
    ranges = [];
  }
  function visit(node: Node, depth: number) {
    if (depth > 128) throw new FileError("电子书的章节结构过深。");
    if (node.nodeType === 3 || node.nodeType === 4) {
      line += (node.textContent ?? "").replace(/\s+/gu, " ");
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (/^(?:script|style|nav|svg|iframe|template)$/u.test(tag) || element.hasAttribute("hidden")) return;
    if (tag === "pre") flush();
    if (/^(?:pre|code|kbd|samp|math)$/u.test(tag)) {
      const start = line.length;
      line += element.textContent ?? "";
      ranges.push([start, line.length]);
      if (tag === "pre") flush();
      return;
    }
    if (block.test(tag)) flush();
    for (const child of element.childNodes) visit(child, depth + 1);
    if (block.test(tag)) flush(/^h[1-6]$/u.test(tag));
  }
  visit(body, 0);
  flush();
}

export function epubFile(bytes: Uint8Array): ReadingFile {
  const archive = entries(bytes, name => name === "META-INF/container.xml" || /\.(opf|xhtml|html|htm)$/iu.test(name));
  const metadata = xml(archive.get("META-INF/container.xml"));
  const path = metadata.getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  if (!path) throw new FileError("找不到电子书目录。");
  const book = xml(archive.get(path));
  const items = new Map(Array.from(book.getElementsByTagNameNS("*", "item"), item =>
    [item.getAttribute("id"), item.getAttribute("href")]));
  const file: ReadingFile = { raw: "", passages: [], format: "txt", note: "按电子书目录读取文字，导出为纯文本。" };
  let chapter = 0, size = 0;
  for (const ref of book.getElementsByTagNameNS("*", "itemref")) {
    const href = items.get(ref.getAttribute("idref"));
    if (!href) throw new FileError("电子书的章节索引不完整。");
    const url = new URL(href, new URL(path, "https://folio.invalid/"));
    if (url.origin !== "https://folio.invalid") throw new FileError("此电子书包含外部章节。");
    const key = decodeURIComponent(url.pathname.slice(1));
    // XML parsing avoids loading images, iframes, fonts or scripts from the book.
    const source = archive.get(key);
    size += source?.length ?? 0;
    if (++chapter > 2000 || size > MAX_TEXT_BYTES) throw new FileError("电子书章节过多，请分章节导入。");
    appendChapter(file, xml(source?.replace(/&nbsp;/gu, "&#160;")), chapter);
  }
  return file;
}
