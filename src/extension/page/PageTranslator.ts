import { ReadingRoots } from "./ReadingRoots.js";
import type { PageAction, PageSchedule, PageState, PublicError } from "../../shared/protocol.js";
import { pageError } from "../../shared/page-feedback.js";
import type { DisplayMode, TargetLanguage } from "../../shared/languages.js";
import { PageSession, type PageTranslatorOptions } from "./PageSession.js";
import { PageScheduler } from "./PageScheduler.js";
import type { TranslationTransport } from "./PageRequests.js";
import { PageOutput } from "./PageOutput.js";
import { PageChanges } from "./PageChanges.js";
import { GENERATED_ATTRIBUTE } from "./PagePresentation.js";

export type { TranslationTransport, TranslationOptions } from "./PageRequests.js";
export type { PageTranslatorOptions } from "./PageSession.js";

/** Entry point for commands and navigation. Each collaborator lives for one document. */
export class PageTranslator {
  private readonly session: PageSession;
  private readonly output: PageOutput;
  private readonly scheduler: PageScheduler;
  private readonly changes: PageChanges;
  private readonly roots: ReadingRoots;
  private readonly onScroll = (event: Event) => this.scheduler.scheduleViewport(true, event.target === this.session.document);
  private readonly onViewportChange = () => this.scheduler.scheduleViewport();
  // CSS can reveal initially transparent prose without a DOM mutation.
  private readonly onPresentationEnd = (event: Event) => {
    const target = event.target as Element | null;
    if (this.session.disposed || target?.nodeType !== 1
      || target.closest(`[${GENERATED_ATTRIBUTE}], [data-folio-ui]`)) return;
    if (event.type === "transitionend"
      && !["opacity", "visibility", "display"].includes((event as TransitionEvent).propertyName)) return;
    this.changes.scheduleDiscovery();
  };

  constructor(
    document: Document,
    private readonly transport: TranslationTransport,
    options: PageTranslatorOptions = {},
  ) {
    this.roots = new ReadingRoots(document, records => this.changes.validateExistingBlocks(records),
      () => this.changes.scheduleDiscovery(), () => this.scheduler.scheduleViewport(true));
    this.session = new PageSession(document, options, () => this.roots.takeRecords(),
      records => this.changes.validateExistingBlocks(records));
    this.output = new PageOutput(this.session, block => {
      this.changes.invalidateBlock(block);
      this.changes.scheduleDiscovery();
    });
    const onNavigation = () => this.invalidateIfPageChanged();
    this.scheduler = new PageScheduler(this.session, transport, this.output, onNavigation);
    this.changes = new PageChanges(this.session, this.output, this.scheduler, onNavigation, this.roots);
    // Capturing also observes scrolls inside an article's own scroll container.
    document.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    document.addEventListener("visibilitychange", this.onViewportChange);
    document.addEventListener("animationend", this.onPresentationEnd, true);
    document.addEventListener("transitionend", this.onPresentationEnd, true);
    document.defaultView?.addEventListener("resize", this.onViewportChange, { passive: true });
  }

  setSchedule(schedule: PageSchedule) {
    this.scheduler.setSchedule(schedule);
  }

  getState(): PageState {
    if (!this.session.disposed) this.invalidateIfPageChanged();
    return { ...this.session.state };
  }

  getDiagnostics() { return this.session.timings.read(); }

  /** Preflight failures use the same state as errors received during translation. */
  reportError(error: PublicError): PageState {
    if (this.session.disposed) return this.getState();
    this.invalidateIfPageChanged();
    // Preflight can fail before beginStart records the new SPA URL.
    this.session.runUrl = this.session.currentUrl();
    void this.stop();
    this.session.operationError = pageError(error);
    this.session.refreshState("paused");
    return this.getState();
  }

  /** Retire an invalid extension context without removing completed translations. */
  dispose(): void {
    if (this.session.disposed) return;
    this.session.disposed = true;
    this.roots.dispose();
    this.session.document.removeEventListener("scroll", this.onScroll, true);
    this.session.document.removeEventListener("visibilitychange", this.onViewportChange);
    this.session.document.removeEventListener("animationend", this.onPresentationEnd, true);
    this.session.document.removeEventListener("transitionend", this.onPresentationEnd, true);
    this.session.document.defaultView?.removeEventListener("resize", this.onViewportChange);
    void this.stop();
  }

  setSelector(value?: string) { this.session.selector = value; }

  setAppearance(css: string, style?: HTMLStyleElement) {
    if (this.session.disposed) return;
    const changed = style && style.textContent !== css;
    const restore = changed ? this.session.viewport.readingPlace(this.session.blocks) : undefined;
    this.roots.style(css);
    if (changed) style.textContent = css;
    restore?.();
  }

  setDisplayMode(mode: DisplayMode): void {
    if (this.session.disposed) return;
    const restore = this.session.viewport.readingPlace(this.session.blocks);
    this.session.presentation.setMode(mode, this.session.blocks);
    restore?.();
    this.scheduler.scheduleViewport();
  }

  setTargetLanguage(language: TargetLanguage): void {
    if (!this.session.disposed) this.session.targetLanguage = language;
  }

  async whenIdle(): Promise<void> {
    // A scroll may start another drain while the current promises settle.
    for (;;) {
      // Deliver source MutationObserver records before taking the task snapshot.
      await Promise.resolve();
      const discovery = this.changes.discoveryTask;
      await discovery;
      const viewport = this.scheduler.viewportTask;
      await viewport;
      const run = this.scheduler.activeRun;
      await run;
      await Promise.resolve();
      if (discovery === this.changes.discoveryTask && viewport === this.scheduler.viewportTask && run === this.scheduler.activeRun) return;
    }
  }

  handle(action: PageAction, jobId?: string, settingsRevision?: string): PageState {
    if (this.session.disposed) return this.getState();
    if (action === "status") return this.getState();
    if (action === "restore") {
      void this.restore();
      return this.getState();
    }
    if (action === "stop") {
      void this.stop();
      return this.getState();
    }
    if (!jobId || !settingsRevision) {
      this.session.setState("error", "后台没有提供有效的翻译任务，请重试。");
      return this.getState();
    }
    if (action === "retry") {
      // The background may replace a job while dynamic content starts running.
      // Only the identical command can be ignored; a new route must take over.
      if (this.session.state.status === "running" && this.session.jobId === jobId && this.session.settingsRevision === settingsRevision) return this.getState();
      return this.beginRetry(jobId, settingsRevision);
    }
    this.session.polish = action === "polish";
    return this.beginStart(jobId, settingsRevision, action === "retranslate" || this.session.polish);
  }

  private beginStart(jobId: string, settingsRevision: string, force = false, preserve = false): PageState {
    this.session.endInitialPass("stopped");
    this.session.reading.end();
    this.scheduler.scrollScheduled = false;
    void this.cancelCurrent();
    this.session.generation += 1;
    this.session.enabled = true;
    this.session.operationError = undefined;
    this.session.forceTranslation = force;
    if (force) this.session.cache = new WeakMap();
    if (!preserve) {
      const keep = this.session.viewport.readingPlace(this.session.blocks);
      this.output.removeOutputs();
      keep?.();
    }
    this.session.jobId = jobId;
    this.session.settingsRevision = settingsRevision;
    this.session.runUrl = this.session.currentUrl();
    this.session.runStarted = performance.now();
    this.session.initialPassEnded = false;
    this.session.firstVisible = false;
    this.session.timings.mark("session.start", { jobId });
    this.session.blocks = this.changes.extractBlocks(settingsRevision, preserve);
    this.session.timings.mark("extraction.end", { jobId }, { durationMs: performance.now() - this.session.runStarted, blocks: this.session.blocks.length });
    this.session.initialLayout = new Map();
    try {
      this.session.resetViewport();
      this.session.beginReading(false);
      this.session.beginViewport();
      this.scheduler.lastViewportTop = this.session.blocks[0] ? this.session.geometryBounds(this.session.blocks[0])?.top : undefined;

      if (this.session.blocks.length === 0) {
        // An enabled empty SPA can acquire its article after the initial click.
        this.session.refreshState("watching", "等待页面正文出现…");
        return this.getState();
      }

      if (this.session.blocks.every((block) => block.status === "completed" || block.status === "skipped")) {
        this.session.refreshState("completed");
      } else {
        this.session.refreshState("watching");
        this.scheduler.pump();
      }
      return this.getState();
    } finally { this.session.initialLayout = undefined; }
  }

  private beginRetry(jobId: string, settingsRevision: string): PageState {
    // Re-extraction includes changed source text; the per-element cache preserves
    // successful paragraphs and only missing/invalid results are requested again.
    return this.beginStart(jobId, settingsRevision, false,
      this.session.settingsRevision === settingsRevision && this.session.runUrl === this.session.currentUrl());
  }

  private async stop(): Promise<void> {
    this.session.endInitialPass("stopped");
    const oldJob = this.session.jobId;
    this.session.reading.end();
    this.session.generation += 1;
    this.session.enabled = false;
    this.session.viewport.clear();
    this.scheduler.abortActiveBatches();
    this.output.resetUnfinished();
    this.session.operationError = undefined;
    this.session.refreshState("stopped");
    if (oldJob) await this.transport.cancel(oldJob).catch(() => undefined);
  }

  private async restore(): Promise<void> {
    const keep = this.session.viewport.readingPlace(this.session.blocks);
    this.session.endInitialPass("stopped");
    const oldJob = this.session.jobId;
    this.session.reading.end();
    this.session.generation += 1;
    this.session.enabled = false;
    this.session.viewport.clear();
    this.scheduler.abortActiveBatches();
    this.output.removeOutputs();
    keep?.();
    this.session.operationError = undefined;
    this.session.blocks = [];
    this.session.context = undefined;
    this.session.byNode.clear();
    this.session.jobId = undefined;
    this.session.settingsRevision = undefined;
    this.session.state = {
      status: "idle",
      total: 0,
      completed: 0,
      failed: 0,
      message: "已恢复原文。再次翻译时会复用仍有效的本页结果。",
    };
    this.session.publishState();
    if (oldJob) await this.transport.cancel(oldJob).catch(() => undefined);
  }

  private async cancelCurrent(): Promise<void> {
    const oldJob = this.session.jobId;
    this.scheduler.abortActiveBatches();
    if (oldJob && this.session.state.status === "running") {
      await this.transport.cancel(oldJob).catch(() => undefined);
    }
  }

  private invalidateIfPageChanged(): void {
    if (this.session.disposed) return;
    if (!this.session.runUrl || this.session.currentUrl() === this.session.runUrl || this.session.state.status === "idle") return;
    this.session.endInitialPass("stopped");
    const oldJob = this.session.jobId;
    this.session.reading.end();
    this.session.generation += 1;
    this.session.enabled = false;
    this.session.viewport.clear();
    this.scheduler.abortActiveBatches();
    this.output.removeOutputs();
    this.session.blocks = [];
    this.session.context = undefined;
    this.session.byNode.clear();
    this.session.jobId = undefined;
    this.session.settingsRevision = undefined;
    this.session.runUrl = this.session.currentUrl();
    this.session.state = {
      status: "stopped",
      total: 0,
      completed: 0,
      failed: 0,
      message: "页面已变化，请重新点击「翻译此页」。",
    };
    this.session.publishState();
    if (oldJob) void this.transport.cancel(oldJob).catch(() => undefined);
  }
}
