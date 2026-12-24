import { fileContext } from "./file-context.js";
import { AppError, publicError } from "../../shared/errors.js";
import { pageError, settingsAction } from "../../shared/page-feedback.js";
import { independentMath, preservesLayout, preservesProtectedText, PROTECTED_TOKEN } from "../../shared/protected-text.js";
import type { Translation } from "../../shared/protocol.js";
import { chunkSeparator } from "../../shared/split-text.js";
import { RenderBudget, yieldToBrowser } from "../render-budget.js";
import { fileQueue, type FileRun } from "./file-queue.js";
import type { ReadingSession } from "../reading-channel.js";
import type { ReadingFile } from "./document.js";

/** Group identical passages in this file only. Available workers pick visible text before background work. */
export async function translateFile(file: ReadingFile, session: Pick<ReadingSession, "ready" | "translate" | "close">,
  run: FileRun): Promise<void> {
  const { target, workers = 2, useContext, individual } = await session.ready;
  const contextAt = useContext ? fileContext(file, run.polish) : undefined;
  let stopped = false;
  const cancelled = () => stopped || run.current?.() === false;
  if (cancelled()) return;
  const queue = fileQueue(file, target, individual ? { ...run, retrySingles: true } : run, cancelled, contextAt);
  const join = chunkSeparator(target);

  const budget = new RenderBudget();
  const worker = async () => {
    while (!cancelled()) {
      const pause = budget.checkpoint();
      if (pause) { await pause; continue; }
      const group = queue.take();
      if (!group) return;
      if (!group.length) { await yieldToBrowser(); continue; }
      const done = group.map(() => [] as string[]);
      const visible = group.some(work => work.indices.some(i => run.visible.has(i)));
      try {
        for (let n = 0; n < group[0].parts.length; n++) {
          const blocks = group.map((work, i) => {
            const text = work.parts[n];
            // Each visible math group gets one marker. The complete
            // original layout is checked again after local expansion.
            const layout = independentMath(work.layout)
              ? "m".repeat(text.match(PROTECTED_TOKEN)?.length ?? 0)
              : work.parts.length === 1 ? work.layout : undefined;
            return { id: String(i + 1), text, ...(layout && { layout }) };
          });
          const preview = (items: Translation[]) => {
            if (cancelled()) return;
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
          const lead = group[0];
          const context = n ? contextAt?.(lead.indices[0], lead.parts[n - 1]) : lead.context;
          const result = await session.translate(blocks, visible ? "visible" : "background", preview, undefined, context);
          if (cancelled()) return;
          if (result.length !== blocks.length || new Set(result.map(item => item.id)).size !== blocks.length) {
            throw new AppError("INVALID_RESPONSE", "返回的段落数或编号有误。");
          }
          for (const [i, work] of group.entries()) {
            const text = result.find(t => t.id === blocks[i].id)?.text.trim();
            const original = work.parts[n];
            if (!text || !preservesLayout(original, text, blocks[i].layout)) {
              throw new AppError("INVALID_RESPONSE", "格式标记缺失或顺序有误。");
            }
            done[i].push(work.restore?.(text) ?? text);
          }
        }
        for (const [i, work] of group.entries()) {
          const text = done[i].join(join);
          if (work.layout && !preservesLayout(file.passages[work.indices[0]].input, text, work.layout)) {
            await queue.finish(work, "", { code: "INVALID_RESPONSE", message: "格式标记缺失或顺序有误。" });
          } else await queue.finish(work, text);
        }
      } catch (cause) {
        const error = pageError(publicError(cause));
        if (cancelled()) return;
        if (error.code === "CANCELLED" || settingsAction(error) || error.code === "NETWORK_ERROR") {
          stopped = true;
          session.close();
          throw cause;
        }
        for (const work of group) await queue.finish(work, "", error);
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
}
