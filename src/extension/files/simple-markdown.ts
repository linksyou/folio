import { markdownLayout } from "./markdown-output.js";
import { passage, type Passage, type ReadingFile } from "./document.js";

// Accept a small, unambiguous subset. A single unsupported line sends the
// entire file to the full parser, preserving references, fences and metadata.
const ordinary = /^[\p{L}\p{M}\p{N}\p{Zs}.,:;!?'"()“”‘’—–…、。，：；！？「」（）·%+/-]*$/u;
const inline = /(?<!\S)(?:(\*{1,2})([\p{L}\p{N}][\p{L}\p{M}\p{N} -]*)\1|\[([\p{L}\p{N}][\p{L}\p{M}\p{N} -]*)\]\(([\w./:+#%-]+)\))(?=$|[ .,，。!?！？])/gu;

export function simpleMarkdown(raw: string): ReadingFile | undefined {
  const passages: Passage[] = [];
  let end = -2;
  for (const line of raw.matchAll(/[^\n]+/gu)) {
    if (line.index < end) continue; // Already consumed by a fenced block.
    if (line.index < end + 2) return;
    const fence = line[0].match(/^(~{3}|`{3})[a-zA-Z0-9#+.-]*$/u)?.[1];
    if (fence) {
      // No indentation, nesting, escaped fences or trailing decoration.
      // Copy from the original source, leaving code out of model input.
      const content = line.index + line[0].length + 1;
      const close = raw.indexOf(fence, content);
      end = close + fence.length;
      if (close < 0 || raw[close - 1] !== "\n" || (end < raw.length && raw[end] !== "\n")) return;
      passages.push({ start: line.index, end, source: raw.slice(content, close - 1),
        input: "", protected: [], code: true });
      continue;
    }
    if (line[0].startsWith("|")) {
      const after = pipeTable(raw, line.index, passages);
      if (after === undefined) return;
      end = after;
      continue;
    }
    const prefix = line[0].match(/^#{1,6} /u)?.[0].length ?? 0;
    const body = line[0].slice(prefix);
    if (!body || body !== body.trim() || /^(?:[-+]|\d+[.)](?: |$))/u.test(body)) return;
    const start = line.index + prefix;
    end = start + body.length;
    const item = inlinePassage(raw, body, start, !!prefix);
    if (!item) return;
    passages.push(item);
  }
  return { raw, format: "md", passages };
}

// A bare address requires the full parser. An address inside an explicit
// Markdown link is already in the protected closing marker.
function plainWords(text: string) {
  return ordinary.test(text) && !/(?:https?:\/\/|www\.)/iu.test(text);
}

function inlinePassage(raw: string, body: string, start: number, heading = false) {
  const keep: [number, number][] = [];
  let links: Map<number, string> | undefined;
  let offset = 0;
  for (const mark of body.matchAll(inline)) {
    const value = mark[2] ?? mark[3];
    if (value.endsWith(" ") || !plainWords(body.slice(offset, mark.index))) return;
    const left = start + mark.index;
    if (mark[4]) (links ??= new Map()).set(left, mark[4]);
    const word = left + (mark[1]?.length ?? 1);
    offset = mark.index + mark[0].length;
    keep.push([left, word], [word + value.length, start + offset]);
  }
  if (!plainWords(body.slice(offset))) return;
  const item = passage(raw, start, start + body.length, keep, () => "", links);
  item.heading = heading;
  const layout = markdownLayout(item);
  if (layout) item.layout = layout;
  return item;
}

// Handle only isolated, rectangular tables with explicit outer pipes.
// Any ambiguity falls back for the whole file, including surrounding prose.
function pipeTable(raw: string, start: number, passages: Passage[]): number | undefined {
  const split = raw.indexOf("\n\n", start);
  const end = split === -1 ? raw.length : split;
  const lines = raw.slice(start, end).split("\n");
  if (!lines.at(-1)) lines.pop();
  if (lines.length < 2 || !/^\|(?: *:?-{3,}:? *\|)+$/u.test(lines[1])) return;
  const columns = lines[1].split("|").length - 2;
  let left = start;
  for (const [i, line] of lines.entries()) {
    const row = left;
    left += line.length + 1;
    if (i === 1) continue;
    const parts = line.split("|");
    if (parts.length !== columns + 2 || parts[0] || parts.at(-1)) return;
    let pos = row + 1;
    for (let c = 1; c <= columns; ++c) {
      const cell = parts[c];
      if (/[^\S ]/u.test(cell)) return;
      const body = cell.trim();
      if (body) {
        const item = inlinePassage(raw, body, pos + cell.indexOf(body));
        if (!item) return;
        item.cell = true;
        passages.push(item);
      }
      pos += cell.length + 1;
    }
  }
  return end;
}
