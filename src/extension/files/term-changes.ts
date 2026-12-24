import { PROTECTED_TOKEN, restoreProtectedText } from "../../shared/protected-text.js";
import { RenderBudget } from "../render-budget.js";
import { editedTranslation, editorTokens, FileError, type ReadingFile } from "./document.js";

export interface Correction { index: number; before: string; after: string }

interface Line {
  index: number;
  text: string;
  offsets: number[];
  first: number;
}

export interface TermMatches {
  query: string;
  total: number;
  lines: Line[];
}

// Search the prose between markers. A literal like "0" must never match
// a token id, even if an unrelated part of this line is editable.
function offsets(text: string, query: string) {
  const found: number[] = [];
  let start = 0;
  function collect(end: number) {
    const prose = text.slice(start, end);
    for (let i = prose.indexOf(query); i !== -1; i = prose.indexOf(query, i + query.length)) {
      found.push(start + i);
    }
  }
  for (const marker of text.matchAll(PROTECTED_TOKEN)) {
    collect(marker.index);
    start = marker.index + marker[0].length;
  }
  collect(text.length);
  return found;
}

export async function findTerms(file: ReadingFile, query: string, read: (index: number) => string | undefined,
  current = () => true): Promise<TermMatches | undefined> {
  const lines: Line[] = [];
  let total = 0;
  if (!query.trim()) return { query, total, lines };
  const budget = new RenderBudget();
  for (let index = 0; index < file.passages.length; index++) {
    const pause = budget.checkpoint();
    if (pause) await pause;
    if (!current()) return;
    const text = read(index);
    if (!text?.includes(query) || !file.passages[index].input) continue;
    const positions = offsets(text, query);
    if (!positions.length) continue;
    lines.push({ index, text, offsets: positions, first: total });
    total += positions.length;
  }
  return { query, lines, total };
}

export function termAt(matches: TermMatches, selection: number) {
  const line = matches.lines.findLast(row => row.first <= selection)!;
  return { line, offset: line.offsets[selection - line.first] };
}

// Keep the original match set while stepping through a document. If "lake"
// becomes "blue lake", the inserted text must not be the next match.
export function remainingTerms(matches: TermMatches, selection: number, change: Correction): TermMatches {
  const { line, offset } = termAt(matches, selection);
  const shift = change.after.length - change.before.length;
  const positions = line.offsets.filter(position => position !== offset)
    .map(position => position > offset ? position + shift : position);
  const lines: Line[] = [];
  for (const item of matches.lines) {
    if (item.first < line.first) lines.push(item);
    else if (item.first > line.first) lines.push({ ...item, first: item.first - 1 });
    else if (positions.length) lines.push({ ...item, text: change.after, offsets: positions });
  }
  return { query: matches.query, total: matches.total - 1, lines };
}

function substitute(text: string, positions: number[], length: number, value: string) {
  const pieces: string[] = [];
  let start = 0;
  for (const offset of positions) {
    pieces.push(text.slice(start, offset), value);
    start = offset + length;
  }
  pieces.push(text.slice(start));
  return pieces.join("");
}

/** Prepare every change before writing any. Reuse the single-line editor's
 * syntax checks, including disambiguation of repeated math symbols. */
export async function prepareCorrections(file: ReadingFile, matches: TermMatches, value: string,
  selection?: number): Promise<Correction[]> {
  if (!value.trim() || value === matches.query || !matches.total) return [];
  if (/[\r\n\0]|⟪FOLIO:/u.test(value)) throw new FileError("请检查替换内容");
  const one = selection === undefined ? undefined : termAt(matches, selection);
  const budget = new RenderBudget();
  const changes: Correction[] = [];
  let growth = 0;
  for (const line of one ? [one.line] : matches.lines) {
    const pause = budget.checkpoint();
    if (pause) await pause;
    const { index, text } = line;
    const positions = one ? [one.offset] : line.offsets;
    const added = positions.length * (value.length - matches.query.length);
    growth += added;
    if (text.length + added > 100_000 || growth > 2_000_000) throw new FileError("替换后文字太长");
    const after = substitute(text, positions, matches.query.length, value);
    const part = file.passages[index];
    const visible = restoreProtectedText(after, editorTokens(part));
    if (editedTranslation(part, visible, text) !== after) throw new FileError("请保留原有格式");
    changes.push({ index, before: text, after });
  }
  return changes;
}

export function canApply(changes: Correction[], read: (index: number) => string | undefined) {
  return changes.every(change => read(change.index) === change.before);
}
