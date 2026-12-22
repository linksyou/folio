import { AppError } from "./errors.js";

/** One literal source=translation per line. Keep private, unrelated terms out of requests. */
export function normalizeGlossary(input: string): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of input.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const [source, target, ...extra] = raw.split("=").map(value => value.trim());
    if (!source || !target || source.length > 80 || target.length > 80 || extra.length || seen.has(source)) {
      throw new AppError("INVALID_CONFIG", "术语请按「原词 = 译法」填写，每行一组，原词不能重复，每项最多 80 个字符。");
    }
    seen.add(source);
    lines.push(`${source}=${target}`);
  }
  if (lines.length > 100 || input.length > 4000) throw new AppError("INVALID_CONFIG", "术语最多 100 组，共 4,000 个字符。");
  return lines.join("\n");
}

export function matchingTerms(glossary: string, texts: string[]): string[][] {
  if (!glossary) return [];
  const terms = glossary.split("\n").map(line => line.split("="));
  return terms.filter(([source]) => {
    if (!source) return false;
    const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`${/^\w/.test(source) ? "(?<![a-zA-Z0-9_])" : ""}${escaped}${/\w$/.test(source) ? "(?![a-zA-Z0-9_])" : ""}`, "u");
    return texts.some(text => pattern.test(text));
  });
}
