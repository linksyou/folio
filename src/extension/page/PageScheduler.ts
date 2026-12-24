import { holdPosition } from "./reading-position.js";
import { PageRequests, type TranslationTransport } from "./PageRequests.js";
import type { PageSchedule } from "../../shared/protocol.js";
import { validParallelism } from "../../shared/capacity.js";
import { pageError } from "../../shared/page-feedback.js";
import { RenderBudget } from "../render-budget.js";
import type { RetainedOutput } from "./RetainedOutput.js";
import { DispatchGroup } from "./DispatchGroup.js";
import { chooseBatch, visibleOrder, type PageBlock, type Batch } from "./batches.js";
import type { PageSession } from "./PageSession.js";
import type { PageOutput } from "./PageOutput.js";

const PAUSE_ERROR_CODES = new Set([
  "AUTH_REQUIRED",
  "AUTH_EXPIRED",
  "NEEDS_LOGIN",
  "PLAN_DISABLED",
  "LIMIT_REACHED",
  "UNAUTHORIZED",
  "ACCESS_DENIED",
  "LOCAL_ACCESS_REQUIRED",
  "INVALID_CONFIG",
  "CONFIG_REQUIRED",
  "HOST_UNAVAILABLE",
  "NATIVE_DISCONNECTED",
]);

/** Schedules viewport reads, dispatches from the live window and aborts stale requests. */
export class PageScheduler {
  retained?: RetainedOutput;
  private readonly requests: PageRequests;
  private warm = false;
  private readonly singles = new WeakSet<PageBlock>();
  private dispatchSequence = 0;
  private workers = 2;
  private focus?: Map<PageBlock,number>;
  private individual = false;
  private staged = false;
  private flushViewport?: () => void;
  private rescanViewport = false;
  private group?: DispatchGroup;
  viewportTask: Promise<void> = Promise.resolve();
  activeRun: Promise<void> = Promise.resolve();
  scrollScheduled = false;
  lastViewportTop?: number;

  constructor(
    private readonly session: PageSession,
    private readonly transport: TranslationTransport,
    private readonly output: PageOutput,
    private readonly invalidateIfPageChanged: () => void,
  ) {
    this.requests = new PageRequests(session,transport,output, () => this.checkJump());
  }

  // A programmatic jump can precede its native scroll event. Recenter before
  // an old preview has a chance to move the target.
  private checkJump() {
    if (!this.session.viewport.jumped()) return false;
    this.scheduleViewport(true, true);
    this.flushViewport?.();
    return true;
  }

  invalidate(block: PageBlock) {
    for (const active of this.requests.active) {
      if (active.batch.chunks.some(chunk => chunk.block === block)) this.requests.cancel(active);
    }
  }

  setSchedule({ workers, useContext, individual, staged }: PageSchedule) {
    this.individual = !!individual;
    this.staged = !!staged;
    this.session.useContext = !!useContext;
    this.workers = validParallelism(workers) ? workers : 2;
  }

  scheduleViewport(fromScroll = false, pageScroll = false): void {
    if (!this.session.enabled) return;
    const rescan = !pageScroll || !this.session.viewport.coversScroll();
    const expand = rescan && !this.rescanViewport;
    this.rescanViewport ||= rescan;
    if (fromScroll) {
      this.focus = undefined;
      if (this.group?.drawingScreen) this.group.newScreen();
      this.session.timings.mark("viewport.changed", { jobId: this.session.jobId });
      if (this.session.jobId) this.session.reading.deferScroll(this.session.jobId,
        this.rescanViewport ? this.session.blocks : [...this.session.viewport.nearby], expand);
      this.scrollScheduled = true;
      const top = this.session.blocks[0] ? this.session.geometryBounds(this.session.blocks[0])?.top : undefined;
      if (top !== undefined && this.lastViewportTop !== undefined && top !== this.lastViewportTop) {
        this.session.scrollDirection = top < this.lastViewportTop ? 1 : -1;
      }
      this.lastViewportTop = top;
    }
    if (this.flushViewport) return;
    this.session.beginViewport();
    this.viewportTask = new Promise((resolve) => {
      const view = this.session.document.defaultView;
      let frame: number | undefined;
      const run = this.flushViewport = () => {
        if (this.flushViewport !== run) return;
        this.flushViewport = undefined;
        if (frame !== undefined) view?.cancelAnimationFrame(frame);
        clearTimeout(deadline);
        if (this.session.enabled) {
          this.session.initialLayout = new Map();
          try {
            if (this.rescanViewport || !this.session.viewport.coversScroll()) {
              this.session.viewport.recenter(block => this.session.geometryBounds(block));
            }
            if (this.scrollScheduled) this.session.beginReading(true);
            this.abortDistantBatches();
            if (this.session.runningGeneration === this.session.generation) this.session.refreshState("running");
            this.pump();
            this.session.checkViewportSettled();
          } finally { this.session.initialLayout = undefined; }
        }
        this.scrollScheduled = this.rescanViewport = false;
        resolve();
      };
      // A native scroll normally precedes the frame callback. Keep a deadline
      // for hidden tabs, where animation frames can stop altogether.
      const canFrame = view?.requestAnimationFrame && this.session.document.visibilityState !== "hidden";
      const deadline = setTimeout(run, canFrame ? 32 : 16);
      if (canFrame) frame = view.requestAnimationFrame(run);
    });
  }

  pump(): void {
    this.invalidateIfPageChanged();
    if (!this.session.enabled || !this.session.jobId || !this.session.settingsRevision) return;
    if (this.session.runningGeneration === this.session.generation) {
      this.group?.wake();
      return;
    }
    const generation = this.session.generation;
    this.session.runningGeneration = generation;
    this.activeRun = this.run(this.session.jobId, this.session.settingsRevision, generation);
  }

  abortDistantBatches(): void {
    if (!this.requests.active.size || this.session.document.visibilityState === "hidden") return;
    const reserved = new Set([...this.requests.active]
      .filter((active) => !active.controller.signal.aborted)
      .flatMap((active) => active.batch.chunks.map((chunk) => chunk.id)));
    // Translation insertion can itself move the scroll anchor. Only preempt
    // useful background work when the reader has new, unassigned visible text.
    const height = this.session.document.defaultView?.innerHeight || 800;
    const visible = visibleOrder(this.session.viewport.nearby, reserved, b => this.session.geometryBounds(b), height);
    if (!visible.size) return;
    // Collect before removing anything. Otherwise the second batch is measured
    // against a different page and a read/write loop forces repeated layout.
    const distant = [...this.requests.active].filter(active => !active.controller.signal.aborted &&
      active.batch.chunks.every(({ block }) => {
        const rect = this.session.geometryBounds(block);
        return !rect || rect.bottom < -height * 1.5 || rect.top > height * 2.5;
      }));
    if (!distant.length) return;
    const hasPreview = distant.some(active => active.batch.chunks.some(c => c.block.output?.isConnected));
    const restore = hasPreview && this.scrollScheduled ? holdPosition(visible.keys()) : undefined;
    for (const active of distant) {
      this.requests.cancel(active);
      this.session.timings.mark("batch.cancelDistant", { jobId: this.session.jobId }, { blocks: active.batch.chunks.length });
    }
    restore?.();
    if (this.scrollScheduled) {
      this.focus = visible;
      this.group?.newScreen(true);
    }
  }

  private nextBatch(reserved: Set<string>): Batch | undefined {
    const batch = chooseBatch({
      nearby: this.session.viewport.nearby,
      // Individual local streams are cheap to cancel. Keep both lanes busy
      // on long pages, including when only off-screen paragraphs remain.
      backgroundSlots: this.workers - this.requests.active.size,
      canPreempt: this.individual,
      backlog: this.session.viewport.backlog,
      reserved,
      hidden: this.session.document.visibilityState === "hidden",
      firstVisible: this.session.firstVisible,
      focus: this.focus,
      rank: block => this.session.viewportRank(block, true),
    });
    if (this.individual && batch) {
      if (this.warm && batch.priority !== "visible" && batch.chunks.length > 1 && !batch.chunks.some(c => this.singles.has(c.block))) {
        batch.lookupOnly = true;
      } else batch.chunks.length = 1;
    }
    return batch;
  }

  private async run(jobId: string, settingsRevision: string, generation: number): Promise<void> {
    const retained = this.retained;
    this.retained = undefined;
    // Visible cache misses should not wait for off-screen DOM writes.
    const replay = retained?.render(this.session, this.output, generation, jobId);
    const reserved = new Set<string>();
    const budget = new RenderBudget(this.session.initialLayout && this.session.runStarted);
    const stagger = this.individual && this.workers > 2;
    const view = this.session.document.defaultView;
    const group = this.group = new DispatchGroup(stagger,view,this.staged);
    if (stagger && !this.session.firstVisible) {
      this.focus = visibleOrder(this.session.viewport.nearby, reserved,
        b => this.session.geometryBounds(b), view?.innerHeight || 800);
      group.newScreen();
    }
    const worker = async (): Promise<void> => {
      while (this.session.enabled && this.session.isCurrent(generation, jobId)) {
        // Pick at dispatch time, so a scroll changes what is sent next.
        if (stagger && !reserved.size) {
          // A frame deadline can run before the browser delivers its scroll.
          // Check the actual offsets before refilling all idle decoder slots.
          if (this.checkJump()) group.newScreen();
          else if (this.scrollScheduled) this.flushViewport?.();
        }
        const batch = group.waitingForFirst ? undefined : this.nextBatch(reserved);
        if (!batch) {
          if (!reserved.size) return;
          // Stay available while the other worker is busy. Scrolls, discovery
          // and visibility changes can immediately reuse this otherwise idle slot.
          await group.wait();
          continue;
        }
        // A deferred prefetch is still work. Keep a worker awake even if
        // the last on-screen request just finished and reserved is empty.
        if (stagger && batch.priority !== "visible" && this.session.document.visibilityState !== "hidden"
            && group.deferPrefetch(this.requests.visibleCount)) {
          await group.wait();
          continue;
        }
        for (const chunk of batch.chunks) {
          this.focus?.delete(chunk.block);
          reserved.add(chunk.id);
          chunk.block.status = "running";
          chunk.block.lastDispatched = ++this.dispatchSequence;
        }
        if (this.session.state.status !== "running") this.session.refreshState("running");
        const release = group.dispatch(batch.priority === "visible");
        let previews = 0;
        const { result, aborted } = await this.requests.translate(batch, jobId, settingsRevision, generation, size => {
          if (++previews >= 2) group.sawStream(batch.priority === "visible");
          release?.(size);
        });
        release?.();
        for (const chunk of batch.chunks) reserved.delete(chunk.id);
        group.wake();
        if (!this.session.isCurrent(generation, jobId)) {
          this.invalidateIfPageChanged();
          return;
        }
        if (aborted) continue;
        if (!result.ok) {
          this.output.failBatch(batch, result.error);
          if (PAUSE_ERROR_CODES.has(result.error.code)) {
            this.session.enabled = false;
            this.session.viewport.clear();
            this.abortActiveBatches();
            this.output.resetUnfinished();
            this.session.operationError = pageError(result.error);
            this.session.refreshState("paused");
            this.session.generation += 1;
            await this.transport.cancel(jobId).catch(() => undefined);
            return;
          }
        } else {
          this.warm = !!result.result[0]?.cached;
          if (batch.lookupOnly && !result.result.length) {
            // Any miss returns the whole group to the normal single-passage
            // path. No speculative batch can reach the model or retry forever.
            for (const {block} of batch.chunks) {
              this.singles.add(block);
              if (block.status === "running") block.status = "pending";
            }
          } else this.output.acceptBatch(batch, result.result, settingsRevision);
        }
        // Budget the writes, not the initial dispatch or a viewport wake-up.
        const pause = budget.checkpoint();
        if (pause) await pause;
      }
    };

    const jobs = Array.from({ length: this.workers }, worker);
    if (replay) jobs.push(replay);
    await Promise.all(jobs);
    if (replay) this.invalidateIfPageChanged();
    group.finish();
    if (this.group === group) this.group = undefined;
    if (this.session.runningGeneration === generation) this.session.runningGeneration = undefined;
    if (!this.session.isCurrent(generation, jobId)) return;
    // New content can arrive between the last worker's exit and this cleanup.
    // Retry only dispatchable work, never spin on ranges with no layout.
    if (this.session.enabled && this.nextBatch(new Set())) {
      this.pump();
      return;
    }
    const hasPending = this.session.blocks.some((block) => block.status === "pending" || block.status === "running");
    this.session.refreshState(hasPending || !this.session.blocks.length ? "watching" : "completed");
  }

  abortActiveBatches(): void {
    this.retained = undefined;
    this.warm = false;
    this.focus = undefined;
    this.group?.finish();
    for (const active of this.requests.active) active.controller.abort();
  }
}
