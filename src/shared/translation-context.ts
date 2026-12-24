import { sentenceEnds } from "./sentence.js";
import { PROTECTED_TOKEN } from "./protected-text.js";

export const genres = ["technical", "article", "academic", "literature", "news", "dialogue"] as const;
export type Genre = typeof genres[number];

/** Context is source data, never model instructions. Only use passages already
 * admitted for translation, not browser history, filenames or page metadata. */
export interface TranslationContext {
  genre: Genre;
  heading?: string;
  previous?: string[];
  polish?: boolean;
}

export function isContext(value: unknown): value is TranslationContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as TranslationContext;
  return genres.includes(c.genre)
    && Object.keys(value).every(key => ["genre", "heading", "previous", "polish"].includes(key))
    && (c.heading === undefined || typeof c.heading === "string" && c.heading.length <= 96)
    && (c.previous === undefined || Array.isArray(c.previous) && c.previous.length <= 2
      && c.previous.every(item => typeof item === "string" && item.length <= 176))
    && (c.polish === undefined || typeof c.polish === "boolean");
}

// Try an address only at the start of a whitespace-delimited word. Retrying \S+@ from every
// character of an unbroken paragraph makes a long CJK passage quadratic.
const addresses = /(?:https?:\/\/|www\.)\S+|(?<!\S)\S+@\S+/giu;

function clean(text?: string) {
  return text?.replace(PROTECTED_TOKEN, " ").replace(addresses, " ").replace(/\s+/gu, " ").trim() ?? "";
}

const sentenceLimit = 176;

/** Keep closing quotes, dotted initials and decimals with their sentence.
 * Discard earlier spans as we go, including on a whole unbroken book page. */
function recentSentences(lines: string[], exclude = "") {
  const result: string[] = [];
  const keep = (text: string) => {
    const line = text.trim();
    if (!line || line === exclude) return;
    if (result.length === 2) result.shift();
    result.push(line);
  };
  for (const text of lines) {
    let start = 0;
    for (const stop of sentenceEnds(text)) {
      keep(text.slice(start, stop));
      start = stop;
    }
    keep(text.slice(start));
  }
  return result;
}

/** Removing a formula can leave a sentence without its subject or value.
 * Keep only intact neighbours from the same two-sentence window. */
export function intactContext(lines: string[]) {
  return recentSentences(lines)
    .filter(line => line.length <= sentenceLimit && /[.?!。！？]["'’”」』）)】\]»]*$/u.test(line)
      && line.search(PROTECTED_TOKEN) < 0);
}

/** Short heading + at most two recent sentences, in source order. Truncate
 * on word boundaries when possible without splitting surrogate pairs. */
export function contextFor(genre: Genre, heading?: string, preceding: string[] = [], polish = false): TranslationContext {
  const title = clean(heading).slice(0, 96).replace(/[\uD800-\uDBFF]$/, "");
  const previous = recentSentences(preceding.map(clean), title)
    .map(text => text.length <= sentenceLimit ? text : text.slice(-sentenceLimit).replace(/^[\uDC00-\uDFFF]/, "").replace(/^\S{1,25}\s+/, ""));
  return { genre, ...(title && { heading: title }), ...(previous.length && { previous }), ...(polish && { polish }) };
}
