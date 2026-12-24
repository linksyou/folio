import { AppError } from "../shared/errors.js";
import { PROTECTED_TOKEN } from "../shared/protected-text.js";

export interface MarkerCodec {
  encoded: string;
  citations?: "inline" | "numbered";
  variables?: "names" | "omitted";
  decode(reply: string, partial?: boolean): string;
}

/** Short aliases cut the number of generated tokens. Wrappers and literals
 * are different: the former need a translated label between matching tags.
 * Never parse the response as markup. Only exact assigned aliases are valid. */
export function markerCodec(text: string, reference: string, layout?: string, citations?: RegExpExecArray[], numberReferences = false) {
  const alias = /\[\d+\]|<\/?x\d/iu;
  // Brackets around ordinary emphasis are unambiguous when there are
  // only tag pairs. A real numeric citation still opts out of aliases.
  if (alias.test(text) || alias.test(reference)
    || (/[\[\]【】［］]/u.test(text) && (!layout || layout.includes(".")))) return;
  const original = protectedSpans(text, citations);
  if (!original.length) return;
  // Ordinary references have their own parenthesized notation. Do not
  // change the layout grammar of equations, rich text or dedicated models.
  if (numberReferences && original.length === citations?.length && !/REF\d/iu.test(text + "\n" + reference)) {
    const names = original.map((_, i) => `(REF${i + 1})`);
    const codec = encode(text, original, names, /[（(]REF\d+[)）]|REF\d+/giu, /[（(](?:R(?:E(?:F\d*)?)?)?$/iu);
    return { ...codec, citations: "numbered" as const };
  }
  const stack: number[] = [];
  let pair = 0;
  const aliases = original.map((_, index) => {
    if (layout?.[index] === "(") {
      stack.push(++pair);
      return `<x${pair}>`;
    }
    if (layout?.[index] === ")") return `</x${stack.pop()}>`;
    return `[${index}]`;
  });
  return encode(text, original, aliases, /\[\d+\]|<\/?x\d+>/gu, /(?:\[\d*|<\/?(?:x\d*)?)$/u);
}

/** Named symbols for one local retry. Do not confuse an abbreviation in
 * the original, context or glossary with a generated variable. */
export function variableCodec(text: string, reference: string, omitted = false, citations?: RegExpExecArray[]): MarkerCodec | undefined {
  if (/FML/iu.test(text) || /FML/iu.test(reference)) return;
  const original = protectedSpans(text, citations);
  if (!original.length) return;
  const names = original.map((_, index) => {
    let suffix = "";
    for (let n = index + 1; n > 0; n = Math.floor((n-1)/26)) {
      suffix = String.fromCharCode(65 + (n-1)%26) + suffix;
    }
    return "FML"+suffix;
  });
  const codec = encode(text, original, names, /FML[A-Z]*/giu, /(?:F|FM|FML[A-Z]*)$/iu);
  return { ...codec, variables: omitted ? "omitted" : "names" };
}

function protectedSpans(text: string, citations?: RegExpExecArray[]) {
  const markers = [...text.matchAll(PROTECTED_TOKEN)];
  if (!citations?.length) return markers;
  return markers.concat(citations).sort((a, b) => a.index - b.index);
}

function encode(text: string, spans: RegExpExecArray[], aliases: string[], match: RegExp, trailing: RegExp): MarkerCodec {
  const byAlias = new Map(aliases.map((tag, i) => [tag, spans[i]]));
  const parts: string[] = [];
  let offset = 0, citations = false;
  for (const [i, span] of spans.entries()) {
    parts.push(text.slice(offset, span.index), aliases[i]);
    offset = span.index + span[0].length;
    if (span[0].startsWith("(")) citations = true;
  }
  parts.push(text.slice(offset));
  return {
    encoded: parts.join(""),
    citations: citations ? "inline" : undefined,
    decode(reply: string, partial = false) {
      // A prefix may end immediately after "[" or "</".
      const full = partial ? reply.replace(trailing, "") : reply;
      // Decode by identity. TranslationExchange validates nesting and order
      // against the destination (DOM vs. fixed document runs) before commit.
      let lastCitation = -1;
      const seen = new Set<string>();
      let invalid = /⟪FOLIO:/u.test(full);
      const value = full.replace(match, raw => {
        const token = raw.startsWith("（") || raw.endsWith("）")
          ? raw.replace("（","(").replace("）",")") : raw;
        const marker = byAlias.get(token);
        if (marker === undefined || seen.has(token)) {
          invalid = true;
          return token;
        }
        if (marker[0].startsWith("(")) {
          if (marker.index <= lastCitation) invalid = true;
          lastCitation = marker.index;
        }
        seen.add(token);
        return marker[0];
      });
      if (invalid || !partial && seen.size !== spans.length) {
        if (partial) return "";
        throw new MarkerError(!invalid && seen.size < spans.length);
      }
      return value;
    },
  };
}

/** One more representation for a failed local translation. Parse only the
 * generated tokens, never provider markup or source HTML. The normal
 * identity, count, nesting and nonempty-label checks still run afterwards. */
export function spanCodec(text: string, reference: string, layout?: string, citations?: RegExpExecArray[]) {
  const compact = markerCodec(text, reference, layout, citations);
  const reserved = /<\/?(?:span|code)\b|VAR\d+/iu;
  if (!compact || reserved.test(text + "\n" + reference)) return;
  // A bracketed number can be mistaken for a footnote or a pronoun.
  // Present each literal as opaque code, without exposing what it contains.
  const encoded = compact.encoded
    .replace(/<x(\d+)>/gu, '<span id="$1">').replace(/<\/x\d+>/gu, "</span>")
    .replace(/\[(\d+)\]/gu, "<code>VAR$1</code>");
  return {
    encoded,
    citations: compact.citations,
    decode(reply: string, partial = false) {
      const body = partial ? reply.replace(/<[^<>]*$/u, "").replace(/<code>[^<>]*$/u, "") : reply;
      let invalid = /<\/?x\d|\[\d+\]/iu.test(body);
      const stack: string[] = [];
      const spans = body.replace(/<code>VAR(\d+)<\/code>/gu, "[$1]");
      const adapted = spans.replace(/<span id="(\d+)">|<\/span>/gu, (_, id: string | undefined) => {
        if (id) {
          stack.push(id);
          return `<x${id}>`;
        }
        if (!stack.length) invalid = true;
        return `</x${stack.pop()}>`;
      });
      if (invalid || (!partial && stack.length) || reserved.test(adapted)) {
        if (partial) return "";
        throw new MarkerError();
      }
      return compact.decode(adapted, partial);
    },
  };
}

export class MarkerError extends AppError {
  constructor(readonly omitted = false) { super("INVALID_RESPONSE", "格式标记或链接文字缺失。"); }
}
