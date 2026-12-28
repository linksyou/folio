import { authorYearList } from "./citations.js";
import { abbreviatedPeriod, sentenceEnds } from "./sentence.js";
import { PROTECTED_TOKEN } from "./protected-text.js";

const longestMarker = "⟪FOLIO:1234567890⟫".length;

export function splitText(text: string, limit = 1_500): string[] {
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError("Chunks must hold a Unicode code point.");
  if (text.length <= limit) return [text];

  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    // Preserve a complete sentence, including closing punctuation, before
    // falling back to a clause or a word. A late space must not beat a stop.
    const floor = Math.floor(limit / 2);
    const boundary = (pattern: RegExp, target = limit) => {
      let end = 0;
      for (const match of window.matchAll(pattern)) {
        if (match[0] === "." && abbreviatedPeriod(window, match.index)) continue;
        const at = match.index + match[0].length;
        if (at < floor) continue;
        if (!end || Math.abs(at - target) <= Math.abs(end - target)) end = at;
      }
      return end;
    };
    // If only two chunks remain, prefer a sentence break near the middle.
    // For longer inputs the midpoint lies beyond the window, so the last
    // sentence still wins. Keep clauses and whitespace as late as possible.
    let cut = boundary(/(?:[。！？]+|[.!?]+(?=[”’"')\]]*\s)|\n+)[”’"')」』》】）\]]*/gu, rest.length / 2)
      || boundary(/[，、；：]|[,;:](?=\s)/gu)
      || boundary(/\s+/gu)
      || limit;
    // A comma, semicolon or space inside a short citation is a bad cut.
    // Only look ahead one chunk, even for malformed or unclosed parentheses.
    const open = window.lastIndexOf("(", cut - 1);
    if (open > 0) {
      const group = rest.slice(open, open + limit);
      const close = group.indexOf(")");
      if (open + close >= cut && authorYearList(group.slice(1, close), true)) cut = open;
    }
    // Only a marker at the boundary matters. Avoid scanning the rest of a book for every chunk.
    for (const match of rest.slice(0, cut + longestMarker).matchAll(PROTECTED_TOKEN)) {
      if (match.index >= cut) break;
      if (match.index + match[0].length > cut) { cut = match.index || match[0].length; break; }
    }
    if (/[\uD800-\uDBFF]/u.test(rest[cut - 1]) && /[\uDC00-\uDFFF]/u.test(rest[cut])) cut--;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts.filter(Boolean);
}

// Repeating a rejected request verbatim often repeats the same omission.
// Keep the original chunk intact unless a sentence break leaves prose on both sides.
export function retryAtSentence(text: string) {
  const middle = text.length / 2;
  let cut = 0;
  for (const end of sentenceEnds(text)) {
    if (Math.abs(end - middle) < Math.abs(cut - middle)) cut = end;
  }
  if (!cut) return [text];
  const parts = [text.slice(0, cut), text.slice(cut).trimStart()];
  return parts.every(part => /\p{L}/u.test(part.replace(PROTECTED_TOKEN, ""))) ? parts : [text];
}

export function chunkSeparator(target: string) {
  return target === "zh-CN" || target === "zh-TW" || target === "ja" ? "" : " ";
}
