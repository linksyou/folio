import type { TranslationContext } from "../../shared/translation-context.js";
import { sameSection } from "./file-context.js";
import { yieldToBrowser } from "../render-budget.js";
import type { TargetLanguage } from "../../shared/languages.js";
import type { PublicError } from "../../shared/protocol.js";
import { sentenceEnds } from "../../shared/sentence.js";
import { splitText } from "../../shared/split-text.js";
import { independentMath, PROTECTED_TOKEN } from "../../shared/protected-text.js";
import { bindMathUnits } from "./math-units.js";
import { isAlreadyTargetLanguage } from "../page/language.js";
import type { ReadingFile } from "./document.js";

export interface FileRun {
  completed: Map<number, string>;
  current?(): boolean;
  visible: Set<number>;
  retrySingles: boolean;
  /** Previously rejected math passages may resume at sentence boundaries locally. */
  retryMath?: ReadonlySet<number>;
  /** Limit a refinement to one occurrence, even when the text is repeated. */
  only?: number;
  polish?: boolean;
  update(index: number, text: string, state: "preview" | "done" | "failed" | "skipped", error?: PublicError): void;
}

// Repeating a rejected request verbatim often repeats the same omission.
// Keep the original chunk intact unless a sentence break leaves prose on both sides.
export function retryAtSentence(text: string) {
  const middle = text.length / 2;
  let cut = 0;
  for (const end of sentenceEnds(text)) {
    if (Math.abs(end - middle) < Math.abs(cut - middle)) cut = end;
  }
  if (!cut) return [text];
  const parts = [text.slice(0, cut), text.slice(cut).trimStart()];
  return parts.every(part => /\p{L}/u.test(part.replace(PROTECTED_TOKEN, ""))) ? parts : [text];
}

export interface Work {
  parts: string[];
  restore?(text: string): string;
  layout?: string;
  indices: number[];
  context?: TranslationContext;
  state: "pending" | "active" | "done" | "failed";
  result?: string;
  error?: PublicError;
}

/** Look at visible passages first, then advance one cursor through the book.
 * The first request only pays for the passage it sends. A duplicate can
 * subscribe mid-flight, or reuse a terminal result later in the same run. */
export function fileQueue(file: ReadingFile, target: TargetLanguage, run: FileRun, cancelled: () => boolean,
  contextAt?: (index: number) => TranslationContext) {
  const entries = new Map<string, Work>();
  const visited: (Work | undefined)[] = [];
  let cursor = 0;
  let first = true;

  function apply(index: number, work: Work) {
    if (work.error) run.update(index, "", "failed", work.error);
    else {
      run.completed.set(index, work.result!);
      run.update(index, work.result!, "done");
    }
  }
  function visit(index: number) {
    const part = file.passages[index];
    if (!part?.input || run.completed.has(index)) return;
    if (visited[index]) return visited[index];
    if (!part.protected.length && isAlreadyTargetLanguage(part.input, target)) {
      run.completed.set(index, part.source);
      run.update(index, part.source, "skipped");
      return;
    }
    const context = contextAt?.(index);
    const math = independentMath(part.layout);
    const retry = math && run.retryMath?.has(index);
    const key = (retry ? "retry/" : "") + (context ? JSON.stringify(context) : "") + (part.layout ?? "") + ":" + part.input;
    let work = entries.get(key);
    if (!work) {
      // Keep scales distinct in the deduplication key. Bind before splitting
      // so that a request boundary cannot detach a unit.
      const units = math ? bindMathUnits(part.input, part.protected) : undefined;
      if (units && !/\p{L}/u.test(units.input.replace(PROTECTED_TOKEN, ""))) {
        run.completed.set(index, part.input);
        run.update(index, part.input, "skipped");
        return;
      }
      const parts = splitText(units?.input ?? part.input);
      work = {
        context, indices: [], parts: retry ? parts.flatMap(retryAtSentence) : parts,
        layout: part.layout, restore: units?.restore, state: "pending",
      };
      entries.set(key, work);
    }
    visited[index] = work;
    if (work.state === "failed" || work.state === "done") apply(index, work);
    else work.indices.push(index);
    return work;
  }

  function take() {
    if (run.only !== undefined) {
      const single = visit(run.only);
      if (single?.state !== "pending") return;
      single.state = "active";
      return [single];
    }
    const group: Work[] = [];
    let size = 0;
    function add(work: Work | undefined) {
      if (!work || work.state !== "pending") return true;
      if (group.length && (work.parts.length > 1 || size + work.parts[0].length > 2400)) return false;
      const prior = group.at(-1);
      if (contextAt && prior && !sameSection(file, prior.indices[0], work.indices[0])) return false;
      work.state = "active";
      group.push(work);
      size += work.parts[0].length;
      return !first && !run.retrySingles && work.parts.length === 1 && group.length < 4;
    }
    for (const i of run.visible) if (!add(visit(i))) break;
    if (!group.length) {
      const start = performance.now();
      while (cursor < file.passages.length) {
        const work = visit(cursor);
        // A long passage that would not fit is first up on the next call.
        const more = add(work);
        if (work?.state !== "pending") cursor++;
        if (!more || (cursor % 64 === 0 && performance.now() - start > 6)) break;
      }
    }
    if (group.length) first = false;
    if (!group.length && cursor === file.passages.length) return;
    return group;
  }

  async function finish(work: Work, result: string, error?: PublicError) {
    work.state = error ? "failed" : "done";
    work.result = result;
    work.error = error;
    let start = performance.now();
    for (let i = 0; i < work.indices.length; i++) {
      if (cancelled()) return;
      apply(work.indices[i], work);
      // One repeated sentence may update thousands of rows.
      if ((i + 1) % 32 === 0 && performance.now() - start > 6) {
        await yieldToBrowser();
        start = performance.now();
      }
    }
  }
  return { take, finish };
}
