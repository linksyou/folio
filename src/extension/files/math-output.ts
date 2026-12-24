import { independentMath, PROTECTED_TOKEN } from "../../shared/protected-text.js";
import type { Passage } from "./document.js";

export type Piece = string | { tex: string };

/** Read equations only from the original parser. Translation may refer
 * to one by id, but never supplies input to the typesetter. */
export function mathPieces(part: Passage, masked: string): Piece[] {
  if (part.math === "block") return [{ tex:part.source }];
  const ids = new Set(part.math);
  const replacements = new Map(part.readingTokens?.map(({token,text}) =>
    [token, ids.has(token) ? {tex:text} : text] as const));
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of masked.matchAll(PROTECTED_TOKEN)) {
    if (at < match.index) pieces.push(masked.slice(at,match.index));
    pieces.push(replacements.get(match[0]) ?? match[0]);
    at = match.index + match[0].length;
  }
  if (at < masked.length) pieces.push(masked.slice(at));
  return pieces;
}

/** Compare ids, not rendered glyphs. Repeated occurrences can look identical.
 * A different order may be idiomatic. It is a review aid, never a rejection. */
export function reorderedMath(part: Passage, text: string) {
  if (part.protected.length < 2 || !independentMath(part.layout)) return false;
  const ids = text.match(PROTECTED_TOKEN);
  return ids?.length === part.protected.length && part.protected.some(({token}, i) => ids[i] !== token);
}

const allowed = new Set([
  "math","semantics","annotation","mrow","mi","mn","mo","ms","mtext","mspace",
  "msup","msub","msubsup","mfrac","msqrt","mroot","munder","mover","munderover",
  "mpadded","mstyle","mtable","mtr","mtd","menclose","mphantom","mfenced","mmultiscripts",
]);

/** Parse as inert XML. Only the local MathML subset is imported. Discard
 * styling, links and arbitrary attributes instead of inserting an HTML string. */
export function mathNode(markup: string): Element | undefined {
  const doc = new DOMParser().parseFromString(markup,"application/xml");
  const math = doc.documentElement.firstElementChild;
  if (doc.doctype || doc.documentElement.localName !== "span" || math?.localName !== "math") return;
  for (const el of [math, ...math.querySelectorAll("*")]) {
    if (el.namespaceURI !== "http://www.w3.org/1998/Math/MathML" || !allowed.has(el.localName)) return;
    for (const name of el.getAttributeNames()) {
      if (el.localName === "mspace" && name === "width" && /^-?\d(?:\.\d+)?em$/u.test(el.getAttribute(name)!)) continue;
      if (!/^(?:display|encoding|mathvariant|stretchy|fence|separator|accent|accentunder|displaystyle|scriptlevel|form|largeop|movablelimits|notation|rowalign|columnalign|linethickness|lspace|rspace)$/u.test(name)) {
        el.removeAttribute(name);
      }
    }
  }
  return document.importNode(math,true);
}
