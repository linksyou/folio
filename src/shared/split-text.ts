import { PROTECTED_TOKEN } from "./protected-text.js";

const longestMarker = "⟪FOLIO:1234567890⟫".length;

export function splitText(text: string, limit = 1_500): string[] {
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError("Chunks must hold a Unicode code point.");
  if (text.length <= limit) return [text];

  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const candidates = [
      window.lastIndexOf("。"),
      window.lastIndexOf("！"),
      window.lastIndexOf("？"),
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
      window.lastIndexOf("; "),
      window.lastIndexOf(", "),
      window.lastIndexOf(" "),
    ];
    const best = Math.max(...candidates);
    let cut = best >= Math.floor(limit * 0.5) ? best + 1 : limit;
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

export function chunkSeparator(target: string) {
  return target === "zh-CN" || target === "zh-TW" || target === "ja" ? "" : " ";
}
