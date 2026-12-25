import { affectedHosts, changedParagraphs } from "./changed-sources.js";
import { belongsTo, type ReadingRoots } from "./ReadingRoots.js";
import { splitText } from "../../shared/split-text.js";
import { collectHostRanges, sameRange, type RangeReaders, type SourceRange } from "./extract.js";
import type { PageBlock } from "./batches.js";
import { GENERATED_ATTRIBUTE, DISPLAY_STYLE_ATTRIBUTE } from "./PagePresentation.js";
import { isAlreadyTargetLanguage } from "./language.js";
import { PLAYER_SELECTOR } from "./sites.js";
import { PageContext, sameReference } from "./page-context.js";
import type { PageSession } from "./PageSession.js";
import type { PageOutput } from "./PageOutput.js";
import type { PageScheduler } from "./PageScheduler.js";
import { RetainedOutput, type SavedTranslation } from "./RetainedOutput.js";
import { SourceUpdates } from "./SourceUpdates.js";

/** Maintains source identity across framework edits, host replacement and retries. */
export class PageChanges {
  private readonly identities = new WeakMap<Node, { id: string; source: string; revision: number; invalidated?: boolean }>();
  private nextBlockId = 0;
  private dirtyHosts = new Map<HTMLElement, number>();
  private fullDiscovery = false;
  private readonly updates = new SourceUpdates();
  discoveryTask: Promise<void> = Promise.resolve();

  constructor(
    private readonly session: PageSession,
    private readonly output: PageOutput,
    private readonly scheduler: PageScheduler,
    private readonly invalidateIfPageChanged: () => void,
    private readonly roots: ReadingRoots,
  ) {}

  extractBlocks(settingsRevision: string, preserve = false): PageBlock[] {
    const previous = this.session.byNode.size ? new Map(this.session.byNode) : undefined;
    const ranges = this.session.presentation.withOriginalVisibility(() => this.roots.collect(this.session.selector));
    this.session.byNode.clear();
    const cached: SavedTranslation[] = [];
    const blocks = ranges.map((range) => {
      const old = previous?.get(range.nodes[0]);
      if (preserve && old?.status === "completed" && sameRange(old.range, range)) {
        this.session.byNode.set(old.key, old);
        return old;
      }
      const block = this.createBlock(range, settingsRevision, cached);
      // An explicit retry after malformed output should not reproduce the
      // same failing JSON batch. Successful paragraphs keep their output.
      if (preserve && old?.error && ["INVALID_RESPONSE", "INCOMPLETE_RESPONSE", "UNTRANSLATED", "VALUE_CHANGED"].includes(old.error.code)) {
        block.retryAlone = true;
      }
      return block;
    });
    for (const old of previous?.values() ?? []) {
      if (this.session.byNode.get(old.key) !== old) {
        old.output?.remove();
        this.session.presentation.showSource(old);
      }
    }
    this.preparePage(blocks, cached, true);
    return blocks;
  }

  /** A site may reuse a paragraph node even as the story around it changes.
   * Resolve article boundaries before replaying any retained translation. */
  private preparePage(blocks: PageBlock[], cached: SavedTranslation[], initial = false) {
    const context = this.session.context = this.session.useContext ? new PageContext(blocks) : undefined;
    if (!cached.length) return;
    if (initial && cached.length > RetainedOutput.groupSize) {
      this.scheduler.retained = new RetainedOutput(cached, block => this.prepareChunks(block));
      return;
    }
    const replay = cached.filter(({ block, sourceContext }) => {
      if (sameReference(context?.forBlock(block), sourceContext)) return true;
      this.prepareChunks(block);
      return false;
    });
    if (!replay.length) return;
    this.output.replay(blocks, replay);
  }

  private createBlock(range: SourceRange, settingsRevision: string, replay: SavedTranslation[]): PageBlock {
    const { element, source } = range;
    const key = range.nodes[0];
    let identity = this.identities.get(key);
    if (!identity) {
      identity = { id: `block-${++this.nextBlockId}`, source, revision: 1 };
      this.identities.set(key, identity);
    } else if (identity.source !== source || identity.invalidated) {
      identity = { id: identity.id, source, revision: identity.revision + 1 };
      this.identities.set(key, identity);
    }
    const cached = this.session.cache.get(key);
    const block: PageBlock = {
      id: identity.id,
      element,
      range,
      key,
      source,
      languageHint: element.closest("[lang]")?.getAttribute("lang") ?? undefined,
      sourceRevision: identity.revision,
      lastDispatched: 0,
      chunks: [],
      translatedChunks: new Map(),
      partialChunks: new Map(),
      status: "pending",
    };
    this.session.byNode.set(key, block);
    if ((!this.session.forceTranslation || this.session.polish) && isAlreadyTargetLanguage(source, this.session.targetLanguage, block.languageHint)) {
      block.status = "skipped";
      return block;
    }
    if (
      cached &&
      sameRange(cached.range, range) &&
      cached.source === source &&
      cached.url === this.session.runUrl &&
      cached.settingsRevision === settingsRevision
    ) {
      replay.push({ block, text: cached.translation, sourceContext: cached.sourceContext });
    } else this.prepareChunks(block);
    return block;
  }

  private prepareChunks(block: PageBlock) {
    block.chunks = splitText(block.range.translationSource ?? block.source).map((text, index) => ({
      id: `${block.id}${block.sourceRevision > 1 ? `.v${block.sourceRevision}` : ""}.${index + 1}`,
      text,
      block,
      index,
    }));
  }

  invalidateBlock(block: PageBlock): void {
    if (!this.session.isRegistered(block)) return;
    this.retire(block);
    this.session.blocks = this.session.blocks.filter(candidate => candidate !== block);
  }

  // Bulk discovery already replaces the array. Remove a batch of obsolete
  // blocks from the index immediately and compact the array only once.
  private retire(block: PageBlock): void {
    // A retired preview above the reader shrinks the page; hold the paragraph
    // being read while the output is removed.
    const restore = block.output ? this.session.viewport.readingPlace(this.session.blocks, [block]) : undefined;
    block.status = "superseded";
    this.session.viewport.remove(block);
    const identity = this.identities.get(block.key);
    if (identity) this.identities.set(block.key, { ...identity, invalidated: true });
    this.session.byNode.delete(block.key);
    block.partialChunks.clear();
    block.translatedChunks.clear();
    block.output?.remove();
    block.output = undefined;
    restore?.();
    this.session.cache.delete(block.key);
    this.session.presentation.showSource(block);
    this.scheduler.invalidate(block);
  }

  scheduleDiscovery(hosts?: Map<HTMLElement, number>, records?: MutationRecord[]): void {
    if (!this.session.enabled || !this.session.settingsRevision) return;
    if (!hosts) this.fullDiscovery = true;
    else for (const [host, priority] of hosts) this.dirtyHosts.set(host, priority);
    const ready = this.updates.wait(records);
    if (this.session.discoveryScheduled) return;
    this.session.discoveryScheduled = true;
    this.discoveryTask = ready.then(() => {
      this.session.discoveryScheduled = false;
      const dirty = this.fullDiscovery ? undefined : this.dirtyHosts;
      this.dirtyHosts = new Map();
      this.fullDiscovery = false;
      // Reconcile the current generation. A restart during the debounce must
      // not swallow new mutations behind the previous generation's timer.
      if (this.session.enabled && this.session.settingsRevision) {
        this.reconcileBlocks(this.session.settingsRevision, dirty);
      }
    });
  }

  private reconcileBlocks(settingsRevision: string, dirty?: Map<HTMLElement, number>): void {
    this.invalidateIfPageChanged();
    if (!this.session.enabled) return;
    const started = performance.now();
    const targets = dirty;
    const reread = targets ? this.session.presentation.withOriginalVisibility(() => collectHostRanges(targets.keys()),
      this.session.blocks.filter(block => targets.has(block.element))) : undefined;
    // An emptied or newly ineligible root can change fallback scope.
    if (reread && !reread.some(range => range.source.length >= 80)) dirty = undefined;
    let sources: SourceRange[];
    if (dirty && reread) {
      for (const range of reread) range.readingPriority = dirty.get(range.element);
      sources = [...this.session.blocks.filter(block => !dirty.has(block.element)).map(block => block.range), ...reread];
      sources.sort((a, b) => a.nodes[0] === b.nodes[0] ? 0
        : a.nodes[0].compareDocumentPosition(b.nodes[0]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    } else sources = this.session.presentation.withOriginalVisibility(() => this.roots.collect(this.session.selector));
    const keys = new Set(sources.map((range) => range.nodes[0]));
    for (const block of this.session.blocks) {
      if (!keys.has(block.key)) this.retire(block);
    }
    const next: PageBlock[] = [];
    const cached: SavedTranslation[] = [];
    let added = 0;
    for (const range of sources) {
      let block = this.session.byNode.get(range.nodes[0]);
      if (block && (!sameRange(block.range, range) || block.languageHint !== (range.element.closest("[lang]")?.getAttribute("lang") ?? undefined))) {
        this.retire(block);
        block = undefined;
      }
      if (!block) {
        block = this.createBlock(range, settingsRevision, cached);
        added += 1;
      } else if (block.range !== range) {
        // Scope priority may change when an article appears, grows or disappears,
        // even though this source and its original node anchors are unchanged.
        block.range = range;
        this.ensureOutput(block);
      }
      next.push(block);
    }
    this.preparePage(next, cached);
    this.session.blocks = next;
    this.session.resetViewport();
    this.session.timings.mark("extraction.dynamic", { jobId: this.session.jobId }, {
      durationMs: performance.now() - started, candidates: dirty ? reread!.length : sources.length,
      blocks: next.length, added, incremental: !!dirty,
    });
    this.session.beginViewport();
    this.session.refreshState(this.session.runningGeneration === this.session.generation ? "running" : "watching");
    this.scheduler.abortDistantBatches();
    this.scheduler.pump();
  }

  private ensureOutput(block: PageBlock) {
    const node = block.output;
    if (node && block.range.nodes.at(-1)?.nextSibling !== node) {
      this.output.insertOutput(block, block.translation ?? node.textContent ?? "", block.status === "completed" ? "final" : "stream");
    }
  }

  validateExistingBlocks(records: MutationRecord[]): void {
    if (this.session.disposed) return;
    // MathML reads may synchronously neutralize then restore an auxiliary
    // wrapper's visibility. Ignore only net-zero style edits in this delivery;
    // a site edit before/after a read must still invalidate the current range.
    const wrapperStyles = new Map<Element, string | null>();
    for (const record of records) {
      if (record.type !== 'attributes' || record.attributeName !== 'style') continue;
      const target = record.target as Element;
      if (target.matches('.mwe-math-mathml-a11y') && !wrapperStyles.has(target)) wrapperStyles.set(target, record.oldValue);
    }
    records = records.filter(record => record.type !== 'attributes' || record.attributeName !== 'style'
      || !wrapperStyles.has(record.target as Element)
      || wrapperStyles.get(record.target as Element) !== (record.target as Element).getAttribute('style'));
    this.session.presentation.acceptHostTextEdits(records);
    if (this.session.state.status === "idle") return;
    if (this.session.currentUrl() !== this.session.runUrl) {
      this.invalidateIfPageChanged();
      return;
    }
    // Translation text, wrappers and our display stylesheet must not initiate a
    // source discovery pass. Own display markers are outside attributeFilter.
    const generated = (node: Node): boolean => node.nodeType === 1 && (
      (node as Element).hasAttribute(GENERATED_ATTRIBUTE)
      || (node as Element).hasAttribute(DISPLAY_STYLE_ATTRIBUTE)
      || (node as Element).hasAttribute("data-folio-style")
      || (node as Element).hasAttribute("data-folio-ui")
    );
    const sourceRecords = records.filter((record) => {
      const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      if (element?.closest(`[${GENERATED_ATTRIBUTE}], [${DISPLAY_STYLE_ATTRIBUTE}], [data-folio-style], [data-folio-ui]`)) return false;
      if (element?.closest(PLAYER_SELECTOR) && (record.type !== "attributes" || record.attributeName !== "class")) return false;
      // Changes inside known non-content regions cannot introduce article text.
      // Attribute changes are retained because they can change eligibility.
      if (record.type !== "attributes" && element?.closest("nav, footer, aside, [role~='navigation'], [role~='banner'], [role~='contentinfo'], [role~='complementary']")) return false;
      if (record.type !== "childList") return true;
      return [...record.addedNodes, ...record.removedNodes].some((node) => !generated(node));
    });
    if (!sourceRecords.length) return;
    const { document, blocks, byNode } = this.session;
    const dirty = this.session.selector ? undefined : changedParagraphs(sourceRecords, blocks, byNode, document);
    const touched = affectedHosts(sourceRecords);
    const changed: PageBlock[] = [], removed: PageBlock[] = [];
    for (const block of blocks) {
      if (!belongsTo(block.element, document)) removed.push(block);
      else if (touched(block.element)) changed.push(block);
    }
    // Complete source reads before output removals can force new layout.
    const retained: PageBlock[] = [];
    this.session.presentation.withOriginalVisibility(() => {
      const readers: RangeReaders = new Map();
      for (const block of changed) {
        if (!this.session.blockStillMatches(block, readers)) removed.push(block);
        else if (block.output) retained.push(block);
      }
    }, changed);
    for (const block of removed) this.retire(block);
    if (removed.length) this.session.blocks = blocks.filter(block => block.status !== "superseded");
    for (const block of retained) this.ensureOutput(block);
    if (this.session.enabled) this.scheduleDiscovery(dirty, sourceRecords);
    this.session.refreshState(this.session.state.status);
  }
}
