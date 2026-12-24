import { belongsTo, frameBounds } from "./ReadingRoots.js";
import type { PageState, PublicError } from "../../shared/protocol.js";
import { TimingLog } from "../../shared/diagnostics.js";
import type { TargetLanguage } from "../../shared/languages.js";
import { rangeStillMatches, type RangeReaders, type SourceRange } from "./extract.js";
import type { PageBlock } from "./batches.js";
import { PagePresentation } from "./PagePresentation.js";
import type { PageContext } from "./page-context.js";
import { ReadingWindow } from "./ReadingWindow.js";
import { ReadingCohort, sourceRangeBounds, sourceRangeVisible } from "./ReadingCohort.js";

interface CacheEntry {
  range: SourceRange;
  source: string;
  url: string;
  settingsRevision: string;
  translation: string;
  sourceContext?: PageBlock["sourceContext"];
}

export interface PageTranslatorOptions {
  getUrl?: () => string;
  onStateChange?: (state: PageState) => void;
  onOutput?: (node: HTMLElement, jobId?: string) => void;
}

function stateMessage(status: PageState["status"], failed: number): string {
  if (status === "running") return "翻译中…";
  if (status === "watching") return "等待正文…";
  if (status === "paused") return "翻译已暂停";
  if (status === "partial") return `${failed} 段待重试`;
  if (status === "failed") return "尚未译出内容，可重试未完成段落。";
  if (status === "completed") return "已译完";
  if (status === "stopped") return "已停止";
  if (status === "error") return "翻译未完成，请检查页面或连接。";
  return "";
}

/** Owns one document's identity, reversible presentation and visible progress.
 * Generations invalidate late results even when the browser URL stays the same. */
export class PageSession {
  constructor(
    readonly document: Document,
    private readonly options: PageTranslatorOptions,
    readMutations: () => MutationRecord[],
    handleMutations: (records: MutationRecord[]) => void,
  ) {
    this.onOutput = options.onOutput;
    this.viewport = new ReadingWindow(document);
    this.presentation = new PagePresentation(document, readMutations, handleMutations, block => this.isRegistered(block));
  }

  readonly onOutput: PageTranslatorOptions["onOutput"];
  readonly timings = new TimingLog("page");
  readonly reading = new ReadingCohort<PageBlock>(this.timings);
  firstVisible = false;
  private replayed?: WeakSet<PageBlock>;
  // One synchronous read pass covers cohort capture and the first two dispatches.
  initialLayout?: Map<SourceRange, DOMRect[]>;
  runStarted = 0;
  initialPassEnded = true;
  state: PageState = {
    status: "idle",
    total: 0,
    completed: 0,
    failed: 0,
    message: stateMessage("idle", 0),
  };

  blocks: PageBlock[] = [];
  readonly byNode = new Map<Node, PageBlock>();
  readonly presentation: PagePresentation;
  readonly viewport: ReadingWindow;
  targetLanguage: TargetLanguage = "zh-CN";
  forceTranslation = false;
  polish = false;
  cache = new WeakMap<Node, CacheEntry>();
  generation = 0;
  jobId?: string;
  settingsRevision?: string;
  useContext = false;
  selector?: string;
  context?: PageContext;
  runUrl = "";
  scrollDirection = 1;
  discoveryScheduled = false;
  runningGeneration?: number;
  enabled = false;
  disposed = false;
  operationError?: PublicError;
  private viewportEpoch = 0;
  private settledViewportEpoch = -1;
  private viewportStarted = 0;
  private publishedState = "";

  currentUrl(): string {
    return this.options.getUrl?.() ?? this.document.location?.href ?? "";
  }

  isRegistered(block: PageBlock): boolean {
    return this.byNode.get(block.key) === block && block.status !== "superseded";
  }

  blockStillMatches(block: PageBlock, readers?: RangeReaders): boolean {
    return (
      this.currentUrl() === this.runUrl &&
      this.isRegistered(block) &&
      belongsTo(block.element, this.document) &&
      block.languageHint === (block.element.closest("[lang]")?.getAttribute("lang") ?? undefined) &&
      (this.presentation.hidden(block)
        ? this.presentation.withOriginalVisibility(() => rangeStillMatches(block.range), [block])
        : rangeStillMatches(block.range, readers))
    );
  }

  isCurrent(generation: number, jobId: string): boolean {
    return generation === this.generation && jobId === this.jobId && this.currentUrl() === this.runUrl;
  }

  /** Prefer the viewport and nearby text; fill the rest only with spare capacity. */
  viewportRank(block: PageBlock, includeDistant = false): number | undefined {
    const height = this.document.defaultView?.innerHeight || 800;
    const rect = this.geometryBounds(block);
    if (!rect) return undefined;
    const before = this.scrollDirection < 0 ? height : height * 0.5;
    const after = this.scrollDirection > 0 ? height : height * 0.5;
    if (rect.bottom < -before || rect.top > height + after) return includeDistant ? 2 : undefined;
    // A paragraph touching an edge without crossing it is a prefetch.
    // Keep an origin-only fallback for environments without range geometry.
    return rect.top < height && (rect.bottom > 0 || rect.top === 0) ? 0 : 1;
  }

  geometryBounds(block: PageBlock) {
    const bounds = this.localBounds(block);
    return block.element.ownerDocument === this.document ? bounds : frameBounds(block.element, bounds);
  }

  private localBounds(block: PageBlock): Pick<DOMRect, "top" | "bottom"> | undefined {
    if (this.presentation.hidden(block)) return sourceRangeBounds(block.range, block.output);
    const source = sourceRangeBounds(block.range, undefined, this.initialLayout);
    const output = block.output?.getBoundingClientRect();
    if (!output || output.width <= 0 || output.height <= 0) return source;
    // The reader may have scrolled into a long streaming translation while its
    // source is already above the window. Include only this range's own output,
    // never its host's nested list/table subtree, when deciding whether to cancel.
    if (!source) return output;
    return { top: Math.min(source.top, output.top), bottom: Math.max(source.bottom, output.bottom) };
  }

  beginViewport(): void {
    this.viewportEpoch += 1;
    this.viewportStarted = performance.now();
  }

  // Measure a cache group only after its writes and source hiding are done.
  recordOutput(block: PageBlock, replay = false): void {
    if (this.firstVisible) return;
    if (replay) {
      (this.replayed ??= new WeakSet()).add(block);
    } else if (block.output?.isConnected && this.viewportRank(block) === 0) {
      this.firstVisible = true;
      this.timings.mark("dom.firstVisible", { jobId: this.jobId }, { sinceSessionMs: performance.now() - this.runStarted });
    }
  }

  resetViewport(): void {
    this.viewport.reset(this.blocks, block => this.geometryBounds(block));
    this.recordReplay();
  }

  recordReplay() {
    if (!this.replayed) return;
    for (const block of this.viewport.nearby) {
      if (this.replayed.has(block)) this.recordOutput(block);
      if (this.firstVisible) break;
    }
    this.replayed = undefined;
  }

  beginReading(fromScroll: boolean): void {
    if (!this.jobId) return;
    this.reading.start(this.jobId, Array.from(this.viewport.nearby), fromScroll, (block) =>
      this.viewportRank(block) === 0 && sourceRangeVisible(block.range, this.presentation.hidden(block) ? block.output : undefined, this.initialLayout));
  }

  checkViewportSettled(): void {
    if (!this.enabled || this.discoveryScheduled || this.settledViewportEpoch === this.viewportEpoch) return;
    let visible = 0, failed = 0;
    for (const block of this.viewport.nearby) {
      if (block.status === "superseded" || this.viewportRank(block) !== 0) continue;
      if (block.status === "pending" || block.status === "running") return;
      visible++;
      if (block.status === "failed") failed++;
    }
    this.settledViewportEpoch = this.viewportEpoch;
    this.timings.mark("viewport.settled", { jobId: this.jobId }, {
      sinceSessionMs: performance.now() - this.runStarted,
      durationMs: performance.now() - this.viewportStarted,
      blocks: visible, failed,
      epoch: this.viewportEpoch,
    });
  }

  endInitialPass(status: PageState["status"]): void {
    if (this.initialPassEnded || !this.jobId || !["completed", "partial", "failed", "paused", "error", "stopped"].includes(status)) return;
    // An empty enabled SPA is still waiting for content, not an instant success.
    if (status === "completed" && this.blocks.length === 0) return;
    this.initialPassEnded = true;
    const count = (state: PageBlock["status"]) => this.blocks.filter((block) => block.status === state).length;
    const completed = count("completed"), skipped = count("skipped"), failed = count("failed");
    const pending = count("pending") + count("running"), invalidated = count("superseded");
    this.timings.mark("session.end", { jobId: this.jobId }, {
      durationMs: performance.now() - this.runStarted, blocks: this.blocks.length,
      completed, skipped, failed, pending, invalidated,
      success: status === "completed" && failed === 0 && pending === 0 && invalidated === 0,
      cancelled: status === "stopped",
    });
  }

  refreshState(status: PageState["status"], message?: string): void {
    const total = this.blocks.length;
    let completed = 0, failed = 0, skipped = 0;
    let error = this.operationError;
    for (const block of this.blocks) {
      if (block.status === "completed") completed++;
      else if (block.status === "skipped") skipped++;
      else if (block.status === "failed") {
        failed++;
        error ??= block.error;
      }
    }
    if (status === "completed" && failed) status = completed ? "partial" : "failed";
    this.endInitialPass(status);
    if (!message && status === "running") {
      if (this.document.visibilityState === "hidden") message = "后台翻译中…";
      else if (!Array.from(this.viewport.nearby).some((block) =>
        (block.status === "pending" || block.status === "running" || block.status === "failed") && this.viewportRank(block) === 0)) {
        message = "正在翻译下文…";
      }
    }
    this.state = {
      status,
      targetLanguage: this.targetLanguage,
      total,
      completed,
      skipped,
      failed,
      error,
      continuing: this.enabled,
      message: message || (error && ["paused", "partial", "failed"].includes(status)
        ? `${completed ? `已翻译 ${completed} / ${total} 段，${failed} 段失败` : "尚未译出内容"} · ${error.message}`
        : status === "completed" && total > 0 && skipped === total
        ? "无需翻译"
        : status === "watching" && total === 0 ? "等待正文…" : stateMessage(status, failed)),
    };
    this.checkViewportSettled();
    this.reading.check();
    this.publishState();
  }

  setState(status: PageState["status"], message?: string): void {
    this.endInitialPass(status);
    this.state = { ...this.state, status, message: message || stateMessage(status, this.state.failed) };
    this.publishState();
  }

  publishState(): void {
    if (this.disposed || !this.options.onStateChange) return;
    const key = JSON.stringify(this.state);
    if (key === this.publishedState) return;
    this.publishedState = key;
    this.options.onStateChange({ ...this.state });
  }
}
