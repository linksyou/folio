import type { ExtensionRequest, PageProgress, Result, Translation } from "../shared/protocol.js";
import type { TimingLog } from "../shared/diagnostics.js";
import type { TranslationTransport } from "./page/PageTranslator.js";

function isDocumentAnchor(): boolean {
  if (!location.hash || /^#(?:!|\/)/u.test(location.hash)) return false;
  try {
    const name = decodeURIComponent(location.hash.slice(1));
    return !!document.getElementById(name) || Array.from(document.getElementsByName(name)).some(element => element.tagName === "A");
  } catch { return false; }
}

/** Own the stream subscriptions for exactly one injected document. */
export function pageTransport(
  sendRuntime: <T>(message: ExtensionRequest)=>Promise<Result<T>>,
  timings: TimingLog,
) {
  let batchSequence = 0;
  const progressListeners = new Map<string, {
    jobId: string;
    update?: (translations: Translation[]) => void;
  }>();
  const transport: TranslationTransport = {
    async translate(jobId, settingsRevision, blocks, options) {
      if (options?.signal?.aborted) {
        return { ok: false, error: { code: "CANCELLED", message: "翻译已停止。" } };
      }
      const batchId = `batch-${++batchSequence}`;
      const identity = { jobId, batchId };
      timings.mark("batch.send", identity, { blocks: blocks.length });
      progressListeners.set(batchId, { jobId, update: options?.onProgress });
      const cancel = () => {
        timings.mark("batch.cancel", identity);
        progressListeners.delete(batchId);
        void sendRuntime({
          type: "translate.cancelBatch", jobId, batchId,
        });
      };
      options?.signal?.addEventListener("abort", cancel, { once: true });
      try {
        return await sendRuntime<Translation[]>({
          type: "translate.batch", jobId, batchId, settingsRevision, blocks, lookupOnly: options?.lookupOnly, priority: options?.priority, contexts: options?.contexts,
          anchorFragment: isDocumentAnchor(),
        });
      } finally {
        timings.mark("batch.reply", identity);
        options?.signal?.removeEventListener("abort", cancel);
        progressListeners.delete(batchId);
      }
    },
    async cancel(jobId) {
      await sendRuntime({ type: "translate.cancel", jobId });
    },
  };

  function deliver(progress: Partial<PageProgress>) {
    if (!progress.batchId) return;
    const listener = progressListeners.get(progress.batchId);
    if (!listener || listener.jobId !== progress.jobId || !Array.isArray(progress.translations)) return;
    listener.update?.(progress.translations);
    return true;
  }
  return { transport, deliver, close: () => progressListeners.clear() };
}
