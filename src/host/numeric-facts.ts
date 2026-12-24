import { writtenPercent } from "./written-percent.js";

// Compare facts with machine-checkable notation only. A translation may
// legitimately reorder a list, use full-width punctuation or write a fraction.
const names = "零一二三四五六七八九";
function parseHan(input: string) {
  const [integer, fractional] = input.replace(/[〇○]/g, "零").replace(/[兩两]/g, "二").split(/[點点]/);
  let result = 0;
  let pending = 0;
  for (const digit of integer) {
    const unit = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[digit];
    if (unit) {
      result += (pending || 1) * unit;
      pending = 0;
    } else {
      pending = 10 * pending + names.indexOf(digit);
    }
  }
  const decimals = fractional && [...fractional].map(n => names.indexOf(n)).join("");
  return Number(`${result + pending}.${decimals || 0}`);
}

const negative = /[负負−-]/u;
const digit = "[零〇一二兩两三四五六七八九十百千]";
const han = digit + "+";
const fractionForms = [
  String.raw`(?:一半|半数|半數|半分|(?<!\p{Script=Latin})(?:half|moitié|hälfte|mitad)(?!\p{Script=Latin})|절반)`,
  String.raw`(?<!${digit})(${han})分之(\d+(?:\.\d+)?|${han}(?:[點点]${han})?)`,
  String.raw`(?<![\d/⁄∕])(\d+)[/⁄∕](\d+)(?![\d/⁄∕])`,
];
const fraction = new RegExp(String.raw`(?:([负負−-])\s*)?(?:${fractionForms.join("|")})`, "giu");

function fractions(text: string) {
  const values: number[] = [];
  for (const [, sign, divisor, dividend, top, bottom] of text.matchAll(fraction)) {
    if (divisor === "百") continue; // Already counted as an explicit percentage.
    let value = 50;
    if (divisor) {
      const n = /^\d/.test(dividend) ? Number(dividend) : parseHan(dividend);
      value = 100 * n / parseHan(divisor);
    } else if (top) {
      value = 100 * Number(top) / Number(bottom);
    }
    values.push(sign ? -value : value);
  }
  return values;
}

// Signed decimals and explicit units. The leading value may share the unit
// on the right (3–5%) or repeat it (3%-5%). Match the range before individual
// numbers, so the separator is not confused with the sign of the second value.
const amount = String.raw`(?:[+\-−负負]\s*)?(?:\d{1,3}(?:,\d{3}){1,5}\.\d+|\d{1,3}(?:\.\d{3}){1,5},\d+|\d+(?:[.,]\d+)?|\.\d+|(?<!\S),\d+)`;
const unit = String.raw`(?:%|percent\b|per cent\b|por ciento\b|pour cent\b|prozent\b|퍼센트|パーセント)`;
const separator = String.raw`(?:[-−–—~〜至到]|to|through|bis|à)`;
const percentRange = new RegExp(
  String.raw`(?<!\d)(?:(${amount})(?:\s*${unit})?\s*${separator}\s*)?(${amount})\s*${unit}`, "giu");

function decimal(raw: string) {
  const value = raw.replace(negative, "-").replace(/\s+/gu, "");
  const point = Math.max(value.lastIndexOf("."),value.lastIndexOf(","));
  if (point < 0) return Number(value);
  const whole = value.slice(0,point).replace(/[.,]/g,"");
  return Number(whole + "." + value.slice(point+1));
}

function percentages(text: string) {
  const values: number[] = [];
  // Adjacent word and number can form a compound adjective. Treat its ASCII
  // joiner like a typographic hyphen. Spaced signs, uppercase codes, single
  // variables and the mathematical minus still carry a sign.
  const units = writtenPercent(text).replace(/(?<=\p{Script=Latin}\p{Ll})-(?=\d)/gu, "‐");
  for (const [,from,to] of units.matchAll(percentRange)) {
    if (from) values.push(decimal(from));
    values.push(decimal(to));
  }
  for (const [,before,after,amount] of text.matchAll(/(?:([负負−-])\s*)?百分之\s*([负負−-])?\s*(\d+(?:[.,]\d+)?|[零〇一二兩两三四五六七八九十百千點点]+)/gu)) {
    const n = /^\d/.test(amount) ? decimal(amount) : parseHan(amount);
    values.push(before || after ? -n : n);
  }
  return values;
}

function remove(values: number[], target: number) {
  const i = values.findIndex(v => Math.abs(v - target) < 1e-8);
  if (i < 0) return false;
  values.splice(i, 1);
  return true;
}

export function preservesNumericFacts(source: string, translation: string): boolean {
  const before = source.normalize("NFKC");
  const after = translation.normalize("NFKC");
  const versions = (s: string) => (s.match(/v\d+(?:\.\d+){2,}/giu) ?? []).map(v => v.toLowerCase()).sort().join("|");
  const expected = versions(before);
  if (expected && expected !== versions(after)) return false;
  const required = percentages(before);
  if (!required.length) return true;
  const explicit = percentages(after);
  const missing = required.filter(n => !remove(explicit, n));
  if (explicit.length) return false;
  if (!missing.length) return true;
  const equivalent = fractions(after);
  return missing.every(n => remove(equivalent, n));
}
