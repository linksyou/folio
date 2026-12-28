import { AppError, publicError } from "../../shared/errors.js";
import type { Result, TextBlock, Translation, TranslationPriority } from "../../shared/protocol.js";
import type { TranslationContext } from "../../shared/translation-context.js";
import { isContentError, retryDelay, waitForRetry } from "../translation-retry.js";
import { preservesWebLayout, PROTECTED_TOKEN } from "../../shared/protected-text.js";
import { retryAtSentence } from "../../shared/split-text.js";
import { inlineLayout } from "./inline.js";
import type { Batch, Chunk } from "./batches.js";
import type { PageSession } from "./PageSession.js";
import type { PageOutput } from "./PageOutput.js";

// Some models repeat the exact same malformed link on a whole paragraph.
// A retry can use smaller sentences only if neither side splits a wrapper.
// Reuse the regular chunk scheduler, final layout check and cancellation.
function splitRejectedLink(chunk: Chunk): boolean {
  const { block, text } = chunk;
  const plan = block.range.inline;
  if (block.chunks.length !== 1 || !inlineLayout(text, plan)?.includes("(")) return false;
  const parts = retryAtSentence(text);
  if (parts.length < 2 || parts.some(part => part.search(PROTECTED_TOKEN) >= 0 && !inlineLayout(part, plan))) return false;
  block.chunks = parts.map((part, index) => ({
    block, text: part, index, id: chunk.id + ".part" + index, retries: chunk.retries,
  }));
  return true;
}

export interface ActiveBatch {
  batch: Batch;
  controller: AbortController;
  generation: number;
  jobId: string;
  pending: Map<Chunk, string>;
}

type PageTranslation = Translation & { cached?: boolean };

export interface TranslationOptions {
  lookupOnly?: boolean;
  onProgress?: (translations: Translation[]) => void;
  signal?: AbortSignal;
  priority?: TranslationPriority;
  contexts?: TranslationContext[];
}

export interface TranslationTransport {
  translate(
    jobId: string,
    settingsRevision: string,
    blocks: TextBlock[],
    options?: TranslationOptions,
  ): Promise<Result<Translation[]>>;
  cancel(jobId: string): Promise<void>;
}

/** Own the lifetime of each provider request, including provisional output.
 * The scheduler decides what to fetch next, even if an abandoned call lingers. */
export class PageRequests {
  readonly active = new Set<ActiveBatch>();
  private frame?: number;
  private lastPaint = -Infinity;

  constructor(
    private readonly session: PageSession,
    private readonly transport: TranslationTransport,
    private readonly output: PageOutput,
    private readonly beforePreview: () => void,
  ) {}

  get visibleCount() {
    let count = 0;
    for (const { controller, batch } of this.active) {
      if (!controller.signal.aborted && batch.priority === "visible") count++;
    }
    return count;
  }

  private renderPreviews = () => {
    this.frame = undefined;
    this.beforePreview();
    const values = new Map<Chunk, string>();
    for (const request of this.active) {
      if (!request.pending.size || request.controller.signal.aborted
        || !this.session.isCurrent(request.generation, request.jobId)) continue;
      for (const [chunk, text] of request.pending) {
        // Do not grow a distant paragraph token by token. Recheck its
        // position so scrolling to it reveals the latest preview.
        if (chunk.block.output || request.batch.priority === "visible" || this.session.viewportRank(chunk.block) === 0) {
          values.set(chunk, text);
        }
      }
      request.pending.clear();
    }
    if (values.size) {
      this.lastPaint = performance.now();
      this.output.acceptProgress(values);
    }
  };

  private schedulePreview(request: ActiveBatch) {
    const view = this.session.document.defaultView;
    // Share one paint across a burst. When the next frame is late, a new
    // on-screen update can flush the latest text from every worker. Limit
    // this path to about 30 writes/s without a polling or per-token timer.
    const first = request.batch.priority === "visible" && request.batch.chunks.every(c => !c.block.output);
    const due = request.batch.priority === "visible" && !this.session.document.hidden
      && performance.now() - this.lastPaint >= 34;
    if (first || due || !view?.requestAnimationFrame) {
      if (this.frame !== undefined) view?.cancelAnimationFrame?.(this.frame);
      this.renderPreviews();
    } else this.frame ??= view.requestAnimationFrame(this.renderPreviews);
  }

  async translate(
    batch: Batch,
    jobId: string,
    settingsRevision: string,
    generation: number,
    onText: (size: number) => void,
  ): Promise<{ result: Result<PageTranslation[]>; aborted: boolean; retry?: boolean }> {
    const active: ActiveBatch = { batch, generation, jobId, controller: new AbortController(), pending: new Map() };
    const { signal } = active.controller;
    const blocks = batch.chunks.map(({ id, text, block }) => {
      const layout = inlineLayout(text, block.range.inline);
      return layout ? { id, text, layout } : { id, text };
    });
    const expected = new Map(batch.chunks.map((chunk, i) => [chunk.id, { chunk, layout: blocks[i].layout }]));
    this.active.add(active);
    let onAbort!: () => void;
    const cancelled = new Promise<Result<Translation[]>>((resolve) => {
      onAbort = () => resolve({
        ok: false,
        error: { code: "CANCELLED", message: "当前段落已取消。" },
      });
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const current = () => !signal.aborted && this.session.enabled && this.session.isCurrent(generation, jobId);
    const send = async (): Promise<Result<PageTranslation[]>> => {
      let receiving = true;
      const request = this.transport.translate(
        jobId, settingsRevision, blocks,
        {
          signal,
          lookupOnly: batch.lookupOnly,
          priority: batch.priority,
          contexts: this.session.context && batch.chunks.map(chunk => this.session.context!.forChunk(chunk, this.session.polish)),
          onProgress: (translations) => {
            if (!receiving || !this.active.has(active) || !current()) return;
            for (const {id, text} of translations) {
              const chunk = expected.get(id)?.chunk;
              if (chunk && typeof text === "string" && text) active.pending.set(chunk, text);
            }
            if (active.pending.size) this.schedulePreview(active);
            if (signal.aborted) return;
            const sample = translations.find(item => item.text);
            if (sample) onText(sample.text.length);
          },
        },
      );
      // Transport cancellation should stop the provider request. Racing here
      // also keeps a disconnected or obsolete transport from freezing scrolling.
      const result = await Promise.race([request, cancelled]).finally(() => { receiving = false; });
      if (!result.ok || (batch.lookupOnly && !result.result.length)) return result;
      const items = result.result;
      if (items.length !== expected.size || new Set(items.map(t => t.id)).size !== items.length ||
          items.some(item => {
            const source = expected.get(item.id);
            return !source || typeof item.text !== "string" || !item.text.trim() ||
              !preservesWebLayout(source.chunk.text, item.text, source.layout);
          })) {
        return { ok: false, error: { code: "INVALID_RESPONSE", message: "译文不完整" } };
      }
      return result;
    };
    try {
      let retries = Math.max(...batch.chunks.map(c => c.retries ?? 0));
      for (;;) {
        const result = await send().catch((cause: unknown) => ({
          ok: false as const, error: cause instanceof AppError || cause instanceof Error && cause.name === "AbortError"
            ? publicError(cause) : { code: "HOST_UNAVAILABLE", message: "本地辅助程序连接中断" },
        }));
        if (result.ok || !current()) return { result, aborted: signal.aborted };
        const delay = retryDelay(result.error.code, retries);
        if (!delay) return { result, aborted: false };
        active.pending.clear();
        this.clearPreview(batch);
        await waitForRetry(delay, signal, result.error.code);
        if (!current() || !this.output.stillCurrent(batch)) return { result, aborted: true };
        // Retry a service outage in the same slot. Re-queuing each time
        // would let the rest of a long page hit the same broken connection.
        retries++;
        const isolate = batch.chunks.length > 1 && isContentError(result.error.code);
        for (const chunk of batch.chunks) {
          chunk.retries = retries;
          if (isolate) chunk.block.retryAlone = true;
        }
        if (isolate || (result.error.code === "INVALID_RESPONSE" && splitRejectedLink(batch.chunks[0]))) {
          return { result, aborted: false, retry: true };
        }
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.active.delete(active);
      if (this.frame !== undefined && !this.active.size) {
        this.session.document.defaultView?.cancelAnimationFrame?.(this.frame);
        this.frame = undefined;
      }
    }
  }

  cancel(active: ActiveBatch): void {
    if (active.controller.signal.aborted) return;
    active.controller.abort();
    this.clearPreview(active.batch);
  }

  private clearPreview(batch: Batch): void {
    // A structured request may contain unchanged peers. Cancellation invalidates
    // every provisional result in that request, but those peers remain schedulable.
    const blocks = [...new Set(batch.chunks.map((chunk) => chunk.block))].filter((block) =>
      this.session.isRegistered(block) && block.status !== "failed" && block.status !== "completed");
    // Removing a preview above the reader shortens the page; hold the
    // paragraph being read instead of letting the browser scroll away.
    const restore = this.session.viewport.readingPlace(this.session.blocks, blocks.filter(block => block.output));
    for (const block of blocks) {
      block.status = "pending";
      block.partialChunks.clear();
      block.output?.remove();
      block.output = undefined;
      this.session.presentation.showSource(block);
    }
    restore?.();
  }
}
