import { FileError, passage, type Passage, type ReadingFile } from "./document.js";

function seconds(time: string) {
  const parts = time.replace(",", ".").split(":").map(Number);
  if (parts.some(n => !Number.isFinite(n)) || parts.at(-1)! >= 60 || parts.at(-2)! >= 60) return NaN;
  return parts.reduce((total, value) => total * 60 + value, 0);
}

const stamp = /^(?:\d+:)?\d{2}:\d{2}[,.]\d{3}$/u;

export function subtitles(raw: string, format: "srt" | "vtt"): ReadingFile {
  const passages: Passage[] = [];
  if (format === "vtt" && !/^WEBVTT(?:[ \t].*)?(?:\n|$)/u.test(raw)) throw new FileError("缺少 WEBVTT 文件头。");
  // Keep identifiers, timing settings, NOTE, STYLE and REGION entirely local.
  for (const block of raw.matchAll(/^(?![ \t]*$)[^\n]+(?:\n(?![ \t]*$)[^\n]+)*/gmu)) {
    const lines = block[0].split("\n");
    if (format === "vtt" && /^(?:WEBVTT|NOTE|STYLE|REGION)(?:[ \t]|$)/u.test(lines[0])) continue;
    if (!lines[0].trim()) continue;
    const index = lines[0].includes("-->") ? 0 : 1;
    const [left, arrow, right] = (lines[index] ?? "").trim().split(/[ \t]+/u);
    if (arrow !== "-->" || !stamp.test(left) || !stamp.test(right) || !(seconds(right) > seconds(left))) {
      throw new FileError(`第 ${passages.length + 1} 条字幕时间有误，请检查原文件。`);
    }
    const body = lines.slice(index + 1).join("\n");
    if (!body.trim()) continue;
    if (body.includes("-->")) throw new FileError("字幕之间需要空行，请检查时间轴。");
    const end = block.index + block[0].length;
    const start = end - body.length;
    const keep: [number, number][] = [];
    for (const tag of body.matchAll(/<[^<>\n]+>|\{\\[^{}]*\}|&(?:amp|lt|gt|nbsp);/gu)) {
      keep.push([start + tag.index, start + tag.index + tag[0].length]);
    }
    const part = passage(raw, start, end, keep);
    part.label = left.replace(",", ".");
    part.cue = { start: seconds(left), end: seconds(right) };
    passages.push(part);
  }
  if (!passages.length) throw new FileError("没有找到带时间轴的字幕，请检查文件格式。");
  return { raw, format, passages };
}
