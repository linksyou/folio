import { PROTECTED_TOKEN, type ProtectedText } from "../../shared/protected-text.js";

// Case matters. Keep the written symbols, never infer dimensions or convert
// units. Spellings which are also function words stay in the sentence.
const scalable = new Set("m g s A K mol cd rad sr Hz N Pa J W C V F Ω S Wb T H lm lx Bq Gy Sv kat L eV Da bar yr pc Jy".split(" "));
const common = new Set(["min", "h", "d", "°C", "°F", "Å", "AU", "mas", "arcsec", "arcmin"]);
const scalePrefix = /^(?:da|[QRYZEPTGMkhdcmunpfazyrqµμ])/u;
const factor = /^([A-Za-zµμΩÅ°]{1,8})(?:[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,2}|\^?[+−-]\d{1,2}|\^\d{1,2})?(?![\p{L}\p{M}\p{N}_^⁻⁺+−'’-])/u;
const product = /^(?:[ \t\p{Zs}]{0,3}[/·⋅×][ \t\p{Zs}]{0,3}|[ \t\p{Zs}]{1,3})/u;

function symbol(text: string) {
  const match = factor.exec(text);
  if (!match) return;
  const name = match[1];
  if (name === "as" || name === "am" || name === "us") return;
  if (common.has(name) || scalable.has(name) || scalable.has(name.replace(scalePrefix, ""))) return match[0];
}

function suffix(text: string) {
  let end = /^[ \t\p{Zs}]{0,3}/u.exec(text)![0].length;
  const first = symbol(text.slice(end));
  if (!first) return "";
  end += first.length;
  for (;;) {
    const join = product.exec(text.slice(end))?.[0];
    if (!join) break;
    const next = symbol(text.slice(end + join.length));
    if (!next) return join.trim() ? "" : text.slice(0, end);
    end += join.length + next.length;
  }
  return text.slice(0, end);
}

// A measurement may span multiple TeX islands. Keep touching exponents,
// values and their unit as one local value. A comma or a word ends a group.
const run = new RegExp(
  `(${PROTECTED_TOKEN.source})(?:[ \\t\\p{Zs}]{1,3}${PROTECTED_TOKEN.source})*`, "gu",
);
// Reject partial identifiers, dates, ranges, fractions and percentages.
const leftValue = /(?<![\p{L}\p{N}_+.,:/−–—-])[+−-]?\d{1,16}(?:\.\d{1,16})?$/u;
const rightValue = /^[ \t\p{Zs}]{0,3}[+−-]?\d{1,16}(?:\.\d{1,16})?(?![\p{L}\p{N}_:/+−–—-]|[.,]\d|[ \t]*[%％])/u;
const relation = /(?:[=≈≃<>≤≥]|\\(?:sim|simeq|approx|leq?|geq?))\s*\$$/u;

export function bindMathUnits(source: string, originals: readonly ProtectedText[] = []) {
  const joined = new Map<string, { value: string; unit: string }>();
  const formulas = new Map(originals.map(item => [item.token, item.text]));
  const pieces: string[] = [];
  let start = 0;
  for (const mark of source.matchAll(run)) {
    const [sequence, id] = mark;
    // Bounded lookback covers sign, two 16-digit parts and their boundaries.
    const before = source.slice(Math.max(start, mark.index - 40), mark.index);
    const prefix = leftValue.exec(before)?.[0] ?? "";
    const from = mark.index - prefix.length;
    const end = mark.index + sequence.length;
    const following = source.slice(end);
    const after = sequence === id && relation.test(formulas.get(id) ?? "")
      ? rightValue.exec(following)?.[0] ?? "" : "";
    const unit = suffix(following.slice(after.length));
    if (source.startsWith("⟪FOLIO:", end + after.length + unit.length)) continue;
    const value = prefix + sequence + after;
    if (value === id && !unit) continue;
    joined.set(id, { value, unit });
    pieces.push(source.slice(start, from), id);
    start = end + after.length + unit.length;
  }
  if (!joined.size) return;
  pieces.push(source.slice(start));
  return {
    input: pieces.join(""),
    restore(text: string) {
      return text.replace(PROTECTED_TOKEN, (id, at: number) => {
        const item = joined.get(id);
        if (!item) return id;
        const next = at + id.length;
        // A unit prefix inside a word ("m" in "means") is not an echo.
        if (item.unit && text.startsWith(item.unit, next)
          && !/[\p{Script=Latin}\p{N}_µμΩ]/u.test(text[next + item.unit.length] ?? "")) {
          return item.value;
        }
        return item.value + item.unit;
      });
    },
  };
}
