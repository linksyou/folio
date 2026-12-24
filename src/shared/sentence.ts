// Inspect a fixed-size suffix even on a page with no spaces or paragraphs.
const abbreviation = /(?:^|[^\p{L}])(?:\p{Lu}|Dr|Mr|Ms|Mrs|Mx|Prof|Fig|Eq|No|Vol|[Ee]\.g|[Ii]\.e|et al)$/u;

export function abbreviatedPeriod(text: string, index: number) {
  return abbreviation.test(text.slice(Math.max(0, index - 8), index));
}

/** Sentence boundaries keep closing quotes and brackets with the preceding
 * words. Indices are UTF-16 offsets, like the DOM Range API. */
export function* sentenceEnds(text: string) {
  for (const match of text.matchAll(/[.?!。！？]+["'’”」』）)】\]»]*/gu)) {
    const stop = match.index + match[0].length;
    if (stop < text.length && !/[。！？]/u.test(match[0])) {
      if (!/\s/u.test(text[stop])) continue;
      if (match[0] === "." && abbreviatedPeriod(text, match.index)) continue;
    }
    yield stop;
  }
}
