import { PROTECTED_TOKEN, validLayout } from "../../shared/protected-text.js";
import type { Passage } from "./document.js";

/** Preserve headings, list numbering and quote depth. Tables cannot
 * contain a blank line and a Setext underline belongs to its title. */
export function betweenVersions(raw: string, part: Passage) {
  if (part.cell) return "<br>";
  const left = raw.lastIndexOf("\n", part.start - 1) + 1;
  const prefix = raw.slice(left, part.start);
  if (part.heading && (!/^ *#{1,6}\s/u.test(prefix) || /^[ \t]+#+[ \t]*(?:\n|$)/u.test(raw.slice(part.end, part.end + 120)))) {
    return "<br>";
  }
  const indent = prefix.replace(/^([\s>]*)(?:[-+*]|\d{1,9}[.)])([ \t]+)$/u, all => all.replace(/[^\s>]/gu, " "));
  if (!/^[>\t ]*$/u.test(indent)) return "\n\n";
  if (indent.includes(">")) return "\n" + indent.trimEnd() + "\n" + indent;
  return "\n\n" + indent;
}

/** The parser restores original markup separately. Escape only punctuation
 * that could introduce new markup, never a normal a_b identifier or #tag. */
export function markdownProse(text: string, table = false) {
  const safe = text.replace(/[\\`<>]|&(?=(?:#\d+|#x[\da-f]+|\w+);)|\[(?=[^\n\]]*\](?:\s*[\[(]|:))|!(?=\[)|\](?=\()|(?<!\w)_(?=\S)|\*(?=\S)|~~|(?<=\S)_(?!\w)/giu,
    token => "\\" + token)
    .replace(/^(?:#{1,6}(?=\s)|[-+*](?=\s)|-{3,}$|={3,}$)/u, token => "\\" + token)
    .replace(/^(\d{1,9})([.)])(?=\s)/u, "$1\\$2");
  return table ? safe.replace(/\|/gu, "\\|") : safe;
}

/** Expose structure only when the original boundaries are unambiguous.
 * Syntax and destinations remain on this side of the model connection. */
export function markdownLayout(part: Passage) {
  if (!part.protected.length) return;
  const markers = new Map(part.protected.map(item => [item.token, item.text]));
  let open = "";
  const layout = [...part.input.matchAll(PROTECTED_TOKEN)].map(([token]) => {
    const marker = markers.get(token);
    if (marker === "[") return "(";
    if (marker?.startsWith("](") || marker?.startsWith("][")) return ")";
    if (marker === "*" || marker === "**" || marker === "_" || marker === "__") {
      if (open === marker) { open = ""; return ")"; }
      open = marker;
      return "(";
    }
    return ".";
  }).join("");
  return validLayout(part.input, layout) ? layout : undefined;
}
