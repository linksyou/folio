import { PROTECTED_TOKEN } from "./protected-text.js";
import { AppError } from "./errors.js";

/** An empty table is a valid starting version. Do not confuse it with an old client. */
export function checkGlossaryBase(base: string | undefined, current: string | undefined) {
  if (base !== undefined && base !== (current ?? "")) {
    throw new AppError("GLOSSARY_CHANGED", "术语有新改动，请重新保存。");
  }
}

/** One literal source=translation per line. Keep private, unrelated terms out of requests. */
export function normalizeGlossary(input: string): string {
  const seen = new Map<string, number>();
  const lines: string[] = [];
  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    const [source, target, ...extra] = raw.split("=").map(value => value.trim());
    const line = index + 1;
    if (!source || !target || extra.length) throw new AppError("INVALID_CONFIG", `第 ${line} 行请按「原词 = 译法」填写。`);
    if (source.length > 80 || target.length > 80) throw new AppError("INVALID_CONFIG", `第 ${line} 行过长，原词和译法各限 80 个字符。`);
    if (seen.has(source)) throw new AppError("INVALID_CONFIG", `第 ${line} 行与第 ${seen.get(source)} 行原词重复，请保留一种译法。`);
    seen.set(source, line);
    lines.push(`${source}=${target}`);
  }
  if (lines.length > 100 || input.length > 4000) throw new AppError("INVALID_CONFIG", "术语最多 100 组，共 4,000 个字符。");
  return lines.join("\n");
}

/** Use the exact same literal and word boundaries in the Host and cache. */
export function compileGlossary(glossary: string) {
  const entries = glossary.split("\n").map(line => line.split("=")).filter(([source]) => source).map(pair => {
    const [source] = pair;
    const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`${/^\w/.test(source) ? "(?<![a-zA-Z0-9_])" : ""}${escaped}${/\w$/.test(source) ? "(?![a-zA-Z0-9_])" : ""}`, "u");
    return {pair,pattern};
  });
  return (texts: string[]) => {
    const plain = texts.map(text => text.replace(PROTECTED_TOKEN," "));
    return entries.filter(({pattern}) => plain.some(text => pattern.test(text))).map(entry => entry.pair);
  };
}

export function matchingTerms(glossary: string, texts: string[]): string[][] {
  return glossary ? compileGlossary(glossary)(texts) : [];
}
