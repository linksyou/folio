import { AppError, publicError } from "../../shared/errors.js";
import { pageError, settingsAction } from "../../shared/page-feedback.js";
import { PROTECTED_TOKEN, preservesProtectedText } from "../../shared/protected-text.js";
import type { PublicError, Translation } from "../../shared/protocol.js";
import { chunkSeparator, splitText } from "../../shared/split-text.js";
import { isAlreadyTargetLanguage } from "../page/language.js";
import type { ReadingSession } from "../reading-channel.js";
import type { ReadingFile } from "./document.js";

interface Work {
  input: string;
  indices: number[];
  parts: string[];
  done: string[];
}

interface FileRun {
  completed: Map<number, string>;
  current?(): boolean;
  visible: Set<number>;
  retrySingles: boolean;
  update(index: number, text: string, state: "preview" | "done" | "failed" | "skipped", error?: PublicError): void;
}

/** Group identical passages in this file only. Two workers pick visible text before background work. */
export async function translateFile(file: ReadingFile, session: Pick<ReadingSession, "ready" | "translate" | "close">,
  run: FileRun): Promise<void> {
  const { target } = await session.ready;
  let stopped = false;
  const cancelled = () => stopped || run.current?.() === false;
  if (cancelled()) return;
  const pending = new Map<string, Work>();
  for (const [i, part] of file.passages.entries()) {
    if (!part.input || run.completed.has(i)) continue;
    if (!part.protected.length && isAlreadyTargetLanguage(part.input, target)) {
      run.completed.set(i, part.source);
      run.update(i, part.source, "skipped");
      continue;
    }
    const item = pending.get(part.input) ?? { input: part.input, indices: [], parts: splitText(part.input), done: [] };
    item.indices.push(i);
    pending.set(item.input, item);
  }

  const visible = (work: Work) => work.indices.some(i => run.visible.has(i));
  let first = true;
  function take(): Work[] {
    const group: Work[] = [];
    let size = 0;
    // No geometry reads in the hot path. Re-evaluate visible passages after each batch.
    for (const i of run.visible) {
      const work = pending.get(file.passages[i]?.input);
      if (work) { group.push(work); break; }
    }
    if (!group.length) group.push(pending.values().next().value!);
    const lead = group[0];
    pending.delete(lead.input);
    if (first || run.retrySingles || lead.parts.length > 1) { first = false; return group; }
    size = lead.input.length;
    for (const work of pending.values()) {
      if (work.parts.length > 1 || size + work.input.length > 2400 || group.length >= 4 ||
          visible(work) !== visible(lead)) break;
      size += work.input.length;
      pending.delete(work.input);
      group.push(work);
    }
    return group;
  }

  const worker = async () => {
    while (!cancelled() && pending.size) {
      const group = take();
      const join = chunkSeparator(target);
      try {
        for (let n = 0; n < group[0].parts.length; n++) {
          const blocks = group.map((work, i) => ({ id: String(i + 1), text: work.parts[n] }));
          const preview = (items: Translation[]) => {
            if (cancelled()) return;
            for (const item of items) {
              const work = group[Number(item.id) - 1];
              if (!work || !preservesProtectedText(work.parts[n], item.text, true)) continue;
              for (const index of work.indices) run.update(index, [...work.done, item.text].join(join), "preview");
            }
          };
          const result = await session.translate(blocks, group.some(visible) ? "visible" : "background", preview);
          if (cancelled()) return;
          for (const [i, work] of group.entries()) {
            const text = result.find(t => t.id === blocks[i].id)?.text.trim();
            const original = work.parts[n];
            if (!text || !preservesProtectedText(original, text) ||
                (original.match(PROTECTED_TOKEN) ?? []).join() !== (text.match(PROTECTED_TOKEN) ?? []).join()) {
              throw new AppError("INVALID_RESPONSE", "格式标记缺失或顺序有误。");
            }
            work.done.push(text);
          }
        }
        for (const work of group) for (const index of work.indices) {
          const text = work.done.join(join);
          run.completed.set(index, text);
          run.update(index, text, "done");
        }
      } catch (cause) {
        const error = pageError(publicError(cause));
        if (cancelled()) return;
        if (error.code === "CANCELLED" || settingsAction(error) || error.code === "NETWORK_ERROR") {
          stopped = true;
          session.close();
          throw cause;
        }
        for (const work of group) for (const index of work.indices) run.update(index, "", "failed", error);
      }
    }
  };
  await Promise.all([worker(), worker()]);
}
