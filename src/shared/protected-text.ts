/** Reserved, opaque markers. Original protected text never leaves the page. */
// Bounded markers cannot themselves exceed a chunk (literal webpage text may
// contain arbitrarily long numbers). Ten digits exceed any practical DOM size.
export const PROTECTED_TOKEN = /⟪FOLIO:\d{1,10}⟫/gu;
export interface ProtectedText { token: string; text: string }

export function preservesProtectedText(source: string, translation: string, partial = false): boolean {
  const actual = translation.match(PROTECTED_TOKEN);
  if (!actual) return partial || source.search(PROTECTED_TOKEN) < 0;
  const expected = source.match(PROTECTED_TOKEN);
  if (!expected || actual.length > expected.length || (!partial && actual.length !== expected.length)) return false;
  if (actual.every((token, i) => expected[i] === token)) return true;
  const counts = new Map<string, number>();
  for (const token of expected) counts.set(token, (counts.get(token) ?? 0) + 1);
  for (const token of actual) {
    const count = counts.get(token);
    if (!count) return false;
    counts.set(token, count - 1);
  }
  return true;
}

/** Withhold an unfinished marker during streaming; never render its internals. */
export function restoreProtectedText(text: string, protectedText: ProtectedText[], partial = false): string {
  if (partial) {
    const start = text.lastIndexOf("⟪");
    if (start !== -1 && !text.slice(start).includes("⟫")) text = text.slice(0, start);
  }
  const values = new Map(protectedText.map(item => [item.token, item.text]));
  return text.replace(PROTECTED_TOKEN, token => values.get(token) ?? token);
}

/** Only the Markdown parser can opt in complete, independent inline math.
 * Run boundaries, raw delimiters and links never receive this layout. */
export function independentMath(layout?: string) {
  return !!layout && /^m+$/u.test(layout);
}

/** A layout describes just one complete, balanced chunk. A wrapper may
 * contain other wrappers or a literal, but must not lose its label. */
export function validLayout(text: string, layout: string) {
  if (layout.length > text.length) return false;
  if (independentMath(layout) || /^c{2,}$/u.test(layout)) {
    // Joining two formulas can turn adjacent dollar signs into a block delimiter.
    if (layout[0] === "m" && (text.includes("$") || text.includes("⟫⟪"))) return false;
    const tokens = text.match(PROTECTED_TOKEN);
    return tokens?.length === layout.length && new Set(tokens).size === layout.length;
  }
  if (!layout.includes("(")) return false;
  let depth = 0, index = 0, start = -1;
  for (const token of text.matchAll(PROTECTED_TOKEN)) {
    const kind = layout[index++];
    if (kind === "(") {
      depth++;
      start = token.index + token[0].length;
    } else if (kind === ")") {
      if (depth === 0 || start >= 0 && !text.slice(start, token.index).trim()) return false;
      depth--;
      start = -1;
    } else if (kind === ".") start = -1;
    else return false;
  }
  return depth === 0 && index === layout.length;
}

export function preservesLayout(source: string, result: string, layout?: string) {
  if (layout && independentMath(layout)) {
    return validLayout(source, layout) && validLayout(result, layout) && preservesProtectedText(source, result);
  }
  const left = source.match(PROTECTED_TOKEN) ?? [];
  const right = result.match(PROTECTED_TOKEN) ?? [];
  return left.length === right.length && left.every((token, index) => token === right[index])
    && (layout === undefined || validLayout(result, layout));
}

/** A translated noun phrase may move before its neighbour. Keep the original
 * parent of every tag and literal, including the exact opener for each close.
 * A plain sequence of isolated code names ("cc…") may move as whole
 * words. All other literals (".") have a fixed relative order. */
export function inlineOrder(tokens: string[], layout: string, translated: string[]): string | undefined {
  if (tokens.length !== layout.length || tokens.length !== translated.length) return;
  if (tokens.every((token, i) => translated[i] === token)) return layout;
  const source = new Map<string, { parent?: string; index: number }>();
  const stack: string[] = [];
  for (const [index, token] of tokens.entries()) {
    source.set(token, { parent: stack.at(-1), index });
    if (layout[index] === "(") stack.push(token);
    if (layout[index] === ")" && !stack.pop()) return;
  }
  if (stack.length || source.size !== tokens.length) return;
  let lastLiteral = -1;
  let order = "";
  for (const token of translated) {
    const entry = source.get(token);
    if (!entry || entry.parent !== stack.at(-1)) return;
    source.delete(token);
    const kind = layout[entry.index];
    if (kind === "(") stack.push(token);
    if (kind === ")") stack.pop();
    if (kind === ".") {
      if (lastLiteral >= entry.index) return;
      lastLiteral = entry.index;
    }
    order += kind;
  }
  return order;
}

/** Web links follow their text. Files retain their original run order. */
export function preservesWebLayout(source: string, result: string, layout?: string) {
  if (!layout) return preservesLayout(source, result);
  const order = inlineOrder(source.match(PROTECTED_TOKEN) ?? [], layout, result.match(PROTECTED_TOKEN) ?? []);
  return !!order && validLayout(result, order);
}
