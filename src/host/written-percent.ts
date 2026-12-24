// Canonicalize English number words only next to a percentage unit or a
// range separator. No changes are made to the actual request or response.
const simple = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const decades = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const values = new Map(simple.map((name, n) => [name, n]));
decades.forEach((name, i) => values.set(name, (i + 2) * 10));

const space = String.raw`[\s‐‑-]+`;
const digit = `(?:${simple.slice(0,10).join("|")})`;
const tens = `(?:${decades.join("|")})(?:${space}${digit})?`;
const small = `(?:${tens}|${simple.join("|")})`;
const hundreds = `(?:${digit}|a)${space}hundred(?:${space}(?:and${space})?${small})?`;
const half = new RegExp(
  String.raw`(?<![\p{L}\d])(?:(${hundreds}|${small}|\d+)${space}and${space})?(?:(?:a|one)${space})?half(?:\s+a)?(?=${space}per\s*cent\b)`, "giu");
const cardinal = new RegExp(
  String.raw`(?<![\p{L}\d])(?:(minus|negative|plus)\s+)?(${hundreds}|${small})(?:\s+point\s+(${digit}(?:\s+${digit}){0,9}))?(?=\s*(?:%|[-–—−~]|to\b|through\b|per\s*cent\b))`, "giu");

function magnitude(whole: string) {
  let n = 0;
  for (const word of whole.split(/[\s‐‑-]+/u)) {
    if (word === "hundred") n *= 100;
    else if (word === "a") n += 1;
    else if (word !== "and") n += values.get(word)!;
  }
  return n;
}

export function writtenPercent(text: string): string {
  if (!/\bper\s*cent\b|%/iu.test(text)) return text;
  return text
    .replace(half, (_, base: string | undefined) => {
      if (!base) return "0.5";
      const whole = /^\d/.test(base) ? Number(base) : magnitude(base.toLowerCase());
      return String(whole + 0.5);
    })
    .replace(/\b(?:negative|minus)\s+(?=\d)/giu, "-")
    .replace(cardinal, (_, sign: string | undefined, whole: string, points: string | undefined) => {
      const prefix = sign && sign.toLowerCase() !== "plus" ? "-" : "";
      const decimals = points?.toLowerCase().split(/\s+/u).map(word => values.get(word)).join("");
      return prefix + magnitude(whole.toLowerCase()) + (decimals ? "." + decimals : "");
    })
    .replace(/(?<=\d)[‐‑-]?\s*per\s*cent\b/giu, "%");
}
