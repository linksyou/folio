import { required } from "./ui.js";
import { matchingTerms, normalizeGlossary } from "../shared/glossary.js";

/** Dry-run the literal matcher on local text. This form has no translation channel. */
export function initializeTermPreview(glossary: HTMLTextAreaElement) {
  const sample = required<HTMLInputElement>("term-sample");
  const result = required("term-matches");
  const update = () => {
    result.replaceChildren();
    if (!sample.value.trim()) return;
    try {
      const terms = normalizeGlossary(glossary.value);
      const matches = matchingTerms(terms, [sample.value]);
      for (const [source, target] of matches) {
        const row = document.createElement("span");
        row.textContent = source + " → " + target;
        result.append(row);
      }
      if (!matches.length) result.textContent = terms ? "没有匹配。请核对拼写和大小写。" : "先在上面添加一组术语。";
    } catch (error) {
      result.textContent = error instanceof Error ? error.message : "请检查术语格式。";
    }
  };
  sample.addEventListener("input", update);
  glossary.addEventListener("input", update);
  return update;
}
