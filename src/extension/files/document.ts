import type { Genre } from "../../shared/translation-context.js";
import type { Box } from "./pdf-order.js";
import { betweenVersions, markdownProse } from "./markdown-output.js";
import { maskEditedMath } from "./inline-math.js";
import { independentMath, PROTECTED_TOKEN, preservesLayout, restoreProtectedText, type ProtectedText } from "../../shared/protected-text.js";

export interface Passage {
  start: number;
  end: number;
  source: string;
  input: string;
  protected: ProtectedText[];
  readingTokens?: (ProtectedText & { href?: string })[];
  code?: boolean;
  /** Only from Markdown AST leaves. Do not typeset pasted or model-produced TeX. */
  math?: "block" | string[];
  heading?: boolean;
  cell?: boolean;
  layout?: string;
  label?: string;
  cue?: { start: number; end: number };
  page?: number;
  boxes?: Box[];
}

export interface ArchiveContent {
  format: "epub" | "docx";
  genre?: Genre;
  bytes: Uint8Array;
  changes(translations: Map<number, string>, bilingual: boolean, partial: boolean): Map<string, string>;
}

export interface PdfSource {
  pages: { width: number; height: number }[];
  draw(index: number, canvas: HTMLCanvasElement, width: number, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface ReadingFile {
  pdf?: PdfSource;
  archive?: ArchiveContent;
  raw: string;
  format: "txt" | "md" | "srt" | "vtt";
  passages: Passage[];
  note?: string;
  bom?: boolean;
  newline?: string;
}

export class FileError extends Error {}

export function checked(file: ReadingFile): ReadingFile {
  if (!file.passages.some(part => part.input)) throw new FileError("没有找到可翻译的文字。");
  if (file.passages.length > 12_000 || file.raw.length > 2_000_000) throw new FileError("文字太多，请拆成较小的文件再试。");
  return file;
}

export function passage(raw: string, start: number, end: number, ranges: [number, number][] = [],
  forReading?: (left: number, right: number) => string, links?: Map<number, string>): Passage {
  const source = raw.slice(start, end);
  // Mask bare links and email even when surrounded by prose.
  const extras: [number, number][] = [];
  let range = 0;
  for (const m of source.matchAll(/(?:https?:\/\/|www\.)[^\s<>]+|(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/giu)) {
    const left = start + m.index;
    const right = left + m[0].replace(/[.,;!?，。！？)]+$/u, "").length;
    while (range < ranges.length && ranges[range][1] <= left) range++;
    if (range === ranges.length || ranges[range][0] >= right) extras.push([left, right]);
  }
  if (extras.length) ranges = [...ranges, ...extras].sort((a, b) => a[0] - b[0]);
  const keep: ProtectedText[] = [];
  const readingTokens: NonNullable<Passage["readingTokens"]> = [];
  const reserved = ranges.length ? new Set(source.match(PROTECTED_TOKEN)) : undefined;
  let input = "", offset = start, seq = 0;
  for (const [left, right] of ranges) {
    if (left >= right || left < offset || right > end) continue;
    let token: string;
    do { token = `⟪FOLIO:${seq++}⟫`; } while (reserved?.has(token));
    keep.push({ token, text: raw.slice(left, right) });
    if (forReading) {
      const href = links?.get(left);
      readingTokens.push({ token, text: forReading(left, right), ...(href && {href}) });
    }
    input += raw.slice(offset, left) + token;
    offset = right;
  }
  input += raw.slice(offset, end);
  const prose = input.replace(PROTECTED_TOKEN, "").trim();
  if (!/\p{L}/u.test(prose) || /^(?:https?:\/\/|www\.)\S+$/iu.test(prose) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(prose)) input = "";
  return { start, end, source, input, protected: keep, ...(forReading && keep.length ? { readingTokens } : {}) };
}

export function plainFile(raw: string): ReadingFile {
  const passages: Passage[] = [];
  for (const match of raw.matchAll(/[^\n]+/gu)) {
    const source = match[0].trim();
    if (!source) continue;
    const start = match.index + match[0].indexOf(source);
    if (passages.length >= 12_000) throw new FileError("段落过多，请拆成较小的文件再试。");
    passages.push(passage(raw, start, start + source.length));
  }
  return { raw, passages, format: "txt" };
}

export function plainPages(pages: string[], unit: string, note: string): ReadingFile {
  const file = plainFile(pages.join("\n\n"));
  let offset = 0, index = 0;
  for (const [number, page] of pages.entries()) {
    const part = file.passages[index];
    if (part && part.start < offset + page.length) part.label = `第 ${number + 1} ${unit}`;
    offset += page.length + 2;
    while (file.passages[index]?.start < offset) index++;
  }
  return { ...file, note };
}

export function cueText(text: string) {
  return text.replace(/<[^<>\n]+>|\{\\[^{}]*\}/gu, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
}

export function displayText(part: Passage, text: string, preview = false) {
  const restored = restoreProtectedText(text, part.readingTokens ?? part.protected, preview);
  return part.cue ? cueText(restored) : restored;
}

export function readingSource(part: Passage) {
  if (part.cue) return cueText(part.source);
  return part.readingTokens && part.input ? displayText(part, part.input) : part.source;
}

/** Format runs have no visible markup in Word or EPUB. Their editable
 * boundaries are a pair of angle quotes that stay out of the final file. */
export function editorTokens(part: Passage) {
  return part.protected.map((item, i) => {
    const kind = part.layout?.[i];
    if (item.text || !kind || kind === ".") return item;
    return {token: item.token, text: kind === "(" ? "‹" : "›"};
  });
}

/** An editor can change prose but cannot delete or rearrange the file's local syntax. */
export function editedTranslation(part: Passage, edited: string, previous?: string) {
  const value = edited.trim();
  if (!value || value.length > 100_000 || value.includes("\0")) throw new FileError("请输入有效的译文。");
  if (independentMath(part.layout)) {
    const masked = maskEditedMath(part, value, previous);
    if (!masked) throw new FileError("请完整保留每个公式。");
    return masked;
  }
  let result = "", offset = 0;
  for (const item of editorTokens(part)) {
    const next = value.indexOf(item.text, offset);
    if (next < 0) throw new FileError("请保留原有的代码、链接和格式标记，并保持它们的顺序。");
    result += value.slice(offset, next) + item.token;
    offset = next + item.text.length;
  }
  result += value.slice(offset);
  if (!preservesLayout(part.input, result, part.layout)) {
    throw new FileError("译文含有保留标记，请检查后再试。");
  }
  return result;
}

/** Apply replacements to positions in the original, never re-create a timestamp or file header. */
export function exportFile(file: ReadingFile, translations: Map<number, string>, bilingual: boolean, partial = false): string {
  let output = "", offset = 0;
  for (const [index, part] of file.passages.entries()) {
    if (!part.input) continue;
    const value = translations.get(index);
    if (value === undefined && partial) continue;
    if (!value?.trim()) throw new FileError("请先完成所有段落的翻译。");
    if (value === part.source && !part.protected.length) continue;
    if (!preservesLayout(part.input, value, part.layout)) {
      throw new FileError("译文中的格式标记顺序发生变化，请重试。");
    }
    let safe = value.trim().replace(/[\r\n\u0000]+/gu, " ");
    if (part.cue) safe = safe.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    if (file.format === "md") safe = markdownProse(safe, part.cell);
    const translated = restoreProtectedText(safe, part.protected);
    output += file.raw.slice(offset, part.start);
    if (bilingual) output += part.source + (file.format === "md" ? betweenVersions(file.raw, part) : "\n");
    output += translated;
    offset = part.end;
  }
  output += file.raw.slice(offset);
  return (file.bom ? "\ufeff" : "") + output.replace(/\n/g, file.newline ?? "\n");
}
