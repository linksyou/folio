import { normalizeGlossary } from "../shared/glossary.js";

export type TermConflict = { source: string; mine?: string; saved?: string };
export type Decision = "mine" | "saved";

function table(text: string) {
  const terms = new Map<string, string>();
  for (const line of normalizeGlossary(text).split("\n")) {
    if (!line) continue;
    const [source, target] = line.split("=");
    terms.set(source,target);
  }
  return terms;
}

/** A draft expresses changes to exact source strings, including deletions.
 * Keep the saved order, appending new rows in the reader's editing order. */
export function glossaryMerge(original: string, draft: string, latest: string) {
  const base = table(original);
  const mine = table(draft);
  const saved = table(latest);
  const conflicts: TermConflict[] = [];
  const changed = new Map<string, string | undefined>();
  for (const source of new Set([...mine.keys(), ...base.keys()])) {
    const target = mine.get(source);
    if (target === base.get(source) || target === saved.get(source)) continue;
    if (base.get(source) !== saved.get(source)) conflicts.push({ source, mine:target, saved:saved.get(source) });
    changed.set(source, target);
  }
  function resolve(decisions: Map<string, Decision> = new Map()) {
    const next = new Map(saved);
    for (const {source} of conflicts) {
      if (!decisions.has(source)) throw new Error("请选择要保留的译法");
    }
    for (const [source,value] of changed) {
      if (decisions.get(source) === "saved") continue;
      if (value === undefined) next.delete(source);
      else next.set(source,value);
    }
    return normalizeGlossary(Array.from(next, ([key,value]) => key+"="+value).join("\n"));
  }
  return {conflicts,resolve};
}
