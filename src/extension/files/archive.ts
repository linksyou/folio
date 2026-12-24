import { bookGenre } from "./file-context.js";
import { Unzip, UnzipInflate } from "fflate";
import { readWord } from "./word.js";
import { appendChapter } from "./epub.js";
import type { Versions } from "./native-line.js";
import { FileError, type ReadingFile } from "./document.js";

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
  const path = "word/document.xml";
  const source = entries(bytes, name => name === path).get(path);
  const file = readWord(xml(source));
  file.archive = {
    format: "docx", bytes,
    changes(translations, bilingual, partial) {
      const doc = xml(source);
      readWord(doc, {translations, bilingual, partial});
      return new Map([[path, new XMLSerializer().serializeToString(doc)]]);
    },
  };
  return file;
}

export function epubFile(bytes: Uint8Array): ReadingFile {
  const archive = entries(bytes, name => name === "META-INF/container.xml" || /\.(opf|xhtml|html|htm)$/iu.test(name));
  const metadata = xml(archive.get("META-INF/container.xml"));
  const path = metadata.getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  if (!path) throw new FileError("找不到电子书目录。");
  const book = xml(archive.get(path));
  const items = new Map(Array.from(book.getElementsByTagNameNS("*", "item"), item =>
    [item.getAttribute("id"), item.getAttribute("href")]));
  const spine: string[] = [];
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
    spine.push(key);
  }
  function chapters(versions?: Versions) {
    const result: ReadingFile = {raw: "", passages: [], format: "txt"};
    const changes = new Map<string,string>();
    for (const [i, key] of spine.entries()) {
      const doc = xml(archive.get(key)?.replace(/&nbsp;/gu, "&#160;"));
      const start = result.passages.length;
      appendChapter(result, doc, i + 1, versions);
      if (versions && start < result.passages.length) changes.set(key, new XMLSerializer().serializeToString(doc));
    }
    return {result, changes};
  }
  const file = chapters().result;
  file.archive = {
    format: "epub", bytes, genre: bookGenre(book),
    changes(translations, bilingual, partial) {
      return chapters({translations, bilingual, partial}).changes;
    },
  };
  return file;
}
