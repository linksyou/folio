import { fileContext } from "./file-context.js";
import { AppError, publicError } from "../../shared/errors.js";
import { pageError, settingsAction } from "../../shared/page-feedback.js";
import { independentMath, preservesLayout, preservesProtectedText, PROTECTED_TOKEN } from "../../shared/protected-text.js";
import type { Translation } from "../../shared/protocol.js";
import { chunkSeparator, retryAtSentence } from "../../shared/split-text.js";
import { RenderBudget, yieldToBrowser } from "../render-budget.js";
import { isConnectionError, isContentError, retryDelay, waitForRetry } from "../translation-retry.js";
import { fileQueue, type FileRun, type Work } from "./file-queue.js";
import type { ReadingSession } from "../reading-channel.js";
import type { ReadingFile } from "./document.js";

type Channel = Pick<ReadingSession, "ready" | "translate" | "close"> & { signal?: AbortSignal };

/** Group identical passages in this file only. Available workers pick visible text before background work. */
export async function translateFile(file: ReadingFile, session: Channel, run: FileRun): Promise<void> {
  const { target, workers = 2, useContext, individual, retryMath } = await session.ready;
  const contextAt = useContext ? fileContext(file, run.polish) : undefined;
  let stopped = false;
  const cancelled = () => stopped || run.current?.() === false;
  if (cancelled()) return;
  const queue = fileQueue(file, target, individual ? { ...run, retrySingles: true } : run, cancelled, contextAt);
  const join = chunkSeparator(target);

  async function translateGroup(group: Work[], retries = 0): Promise<void> {
    const done = group.map(() => [] as string[]);
    const lead = group[0];
    for (let n = 0; n < lead.parts.length;) {
      if (cancelled()) return;
      const blocks = group.map((work, i) => {
        const text = work.parts[n];
        const layout = independentMath(work.layout)
          ? "m".repeat(text.match(PROTECTED_TOKEN)?.length ?? 0)
          : work.parts.length === 1 ? work.layout : undefined;
        return { id: String(i + 1), text, ...(layout && { layout }) };
      });
      let receiving = true;
      const preview = (items: Translation[]) => {
        if (!receiving || cancelled()) return;
        for (const item of items) {
          const entry = Number(item.id) - 1;
          const work = group[entry];
          if (!work || !preservesProtectedText(work.parts[n], item.text, true)) continue;
          const text = [...done[entry], work.restore?.(item.text) ?? item.text].join(join);
          for (const index of work.indices) {
            if (index === work.indices[0] || run.visible.has(index)) run.update(index, text, "preview");
          }
        }
      };
      const context = n ? contextAt?.(lead.indices[0], lead.parts[n - 1]) : lead.context;
      const visible = group.some(work => work.indices.some(i => run.visible.has(i)));
      try {
        const result = await session.translate(blocks, visible ? "visible" : "background", preview, undefined, context)
          .finally(() => { receiving = false; });
        if (cancelled()) return;
        if (result.length !== blocks.length) throw new AppError("INVALID_RESPONSE", "返回的段落数有误。");
        // Validate the whole group before appending anything. A rejected
        // response cannot leave a duplicate prefix in the replacement.
        const parts = blocks.map(({ id, text, layout }, i) => {
          const value = result.find(t => t.id === id)?.text.trim();
          if (!value || !preservesLayout(text, value, layout)) throw new AppError("INVALID_RESPONSE", "格式标记有误。");
          return group[i].restore?.(value) ?? value;
        });
        parts.forEach((part, i) => done[i].push(part));
        // A long passage may span several independent requests. A transient
        // error in an accepted part cannot spend the next part's retry budget.
        retries = 0;
        n++;
      } catch (cause) {
        if (cancelled()) return;
        const error = pageError(publicError(cause));
        const delay = retryDelay(error.code, retries);
        if (delay && !session.signal?.aborted) {
          await waitForRetry(delay, session.signal, error.code);
          if (cancelled()) return;
          if (session.signal?.aborted) throw session.signal.reason;
          retries++;
          // Multi-passage batches never contain split passages. Isolate an
          // invalid group without replaying any previously accepted parts.
          if (group.length > 1 && isContentError(error.code)) {
            for (const work of group) await translateGroup([work], retries);
            return;
          }
          if (retryMath && independentMath(lead.layout) && isContentError(error.code)) {
            lead.parts.splice(n, 1, ...retryAtSentence(lead.parts[n]));
          }
          continue;
        }
        if (error.code === "CANCELLED" || settingsAction(error) || isConnectionError(error.code)) {
          stopped = true;
          session.close();
          throw cause;
        }
        for (const work of group) await queue.finish(work, "", error);
        return;
      }
    }
    for (const [i, work] of group.entries()) {
      const text = done[i].join(join);
      if (work.layout && !preservesLayout(file.passages[work.indices[0]].input, text, work.layout)) {
        await queue.finish(work, "", { code: "INVALID_RESPONSE", message: "格式标记缺失或顺序有误。" });
      } else await queue.finish(work, text);
    }
  }

  const budget = new RenderBudget();
  const worker = async () => {
    while (!cancelled()) {
      const pause = budget.checkpoint();
      if (pause) { await pause; continue; }
      const group = queue.take();
      if (!group) return;
      if (!group.length) { await yieldToBrowser(); continue; }
      await translateGroup(group);
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
}
