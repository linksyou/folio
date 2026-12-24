import type { Nodes } from "mdast";
import { PROTECTED_TOKEN, preservesLayout, validLayout } from "../../shared/protected-text.js";
import type { Passage } from "./document.js";

// A single dollar inside a TeX text box can open math again. Recognize
// those groups only, never treat plain prose between formulas as TeX.
const box = /\\(?:[mh]box|text(?:rm|it|bf|sf|tt)?)\s*$/u;
function readFormula(value: string, start: number, limit = value.length) {
  if (value[start] !== "$" || value[start + 1] === "$") return { end: start + 1, closed: false };
  let depth = 0, boxDepth = 0, nested = false;
  for (let i = start + 1; i < limit; i++) {
    const c = value[i];
    if (c === "\n" || c === "\r") return { end: i + 1, closed: false };
    if (c === "\\" && /[\\{}$]/u.test(value[i + 1])) { i++; continue; }
    if (c === "{") {
      depth++;
      if (!boxDepth && box.test(value.slice(Math.max(i - 16, start), i))) boxDepth = depth;
    } else if (c === "}" && depth) {
      if (depth === boxDepth) {
        if (nested) return { end: i + 1, closed: false };
        boxDepth = 0;
      }
      depth--;
    } else if (c === "$") {
      if (!boxDepth) return { end: i + 1, closed: true };
      nested = !nested;
    }
  }
  return { end: limit, closed: false };
}

/** The Markdown tokenizer closes at the first dollar. Rejoin only complete
 * runs bounded by two actual math leaves, with no links or markup between.
 * No second scan over the rest of a book for an unbalanced opening. */
export function nestedMath(nodes: Nodes[], raw: string, base: number): Nodes[] {
  if (!nodes.some(n => n.type === "inlineMath" && n.value.includes("\\"))) return nodes;
  const merged: Nodes[] = [];
  const limit = base + (nodes.at(-1)?.position?.end.offset ?? 0);
  let scanned = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    merged.push(node);
    const start = node.position?.start.offset;
    if (node.type !== "inlineMath" || start === undefined || start < scanned || !node.value.includes("\\")) continue;

    const {end, closed} = readFormula(raw, base + start, limit);
    scanned = end - base;
    if (!closed || scanned <= node.position!.end.offset!) continue;
    for (let j = i + 1; j < nodes.length; j++) {
      const last = nodes[j];
      if (last.type !== "text" && last.type !== "inlineMath") break;
      const stop = last.position?.end.offset;
      if (stop === undefined || stop > scanned) break;
      if (stop !== scanned) continue;
      if (last.type === "inlineMath") {
        merged[merged.length - 1] = {
          type: "inlineMath", value: raw.slice(base + start + 1, end - 1),
          position: { start: node.position!.start, end: last.position!.end },
        };
        i = j;
      }
      break;
    }
  }
  return merged;
}

/** Match actual AST leaves to the original bytes. A neighbouring link,
 * wrapper, email, newline or double delimiter keeps the whole passage fixed. */
export function mathLayout(part: Passage, nodes: Nodes[], raw: string, base: number) {
  if (!part.math || !part.protected.length || nodes.some(n => n.type !== "text" && n.type !== "inlineMath")) return;
  const math = nodes.filter(n => n.type === "inlineMath");
  if (math.length !== part.protected.length) return;
  for (const [i, node] of math.entries()) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const text = raw.slice(base + start, base + end);
    const span = readFormula(text, 0);
    if (text !== part.protected[i].text || !span.closed || span.end !== text.length) return;
  }
  const layout = "m".repeat(math.length);
  return validLayout(part.input, layout) ? layout : undefined;
}

/** A formula is an indivisible value. Do not accept new TeX, pasted aliases,
 * a missing id or two references to the same id in the edited prose. */
export function maskEditedMath(part: Passage, value: string, previous = part.input) {
  if (value.search(PROTECTED_TOKEN) >= 0) return;
  // Equal-looking symbols can occur twice with distinct ids. Their order
  // in the current translation is the stable tie breaker for editor round trips.
  const text = new Map(part.protected.map(item => [item.token, item.text]));
  const table = new Map<string, string[]>();
  for (const token of (previous.match(PROTECTED_TOKEN) ?? []).reverse()) {
    const original = text.get(token);
    if (!original) return;
    const marks = table.get(original) ?? [];
    marks.push(token);
    table.set(original, marks);
  }
  let masked = "", offset = 0;
  for (let start = value.indexOf("$"); start >= 0; start = value.indexOf("$", offset)) {
    const { end, closed } = readFormula(value, start);
    if (!closed) return;
    const token = table.get(value.slice(start,end))?.pop();
    if (!token) return;
    masked += value.slice(offset,start) + token;
    offset = end;
  }
  masked += value.slice(offset);
  return preservesLayout(part.input, masked, part.layout) ? masked : undefined;
}
