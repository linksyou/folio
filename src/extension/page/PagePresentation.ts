import type { DisplayMode } from "../../shared/languages.js";
import type { PageBlock } from "./batches.js";
import { canHideRange, type RangeReaders } from "./extract.js";

export const GENERATED_ATTRIBUTE = "data-folio";
const HIDDEN_SOURCE_ATTRIBUTE = "data-folio-source-hidden";
export const DISPLAY_STYLE_ATTRIBUTE = "data-folio-display-style";

/** Own the reversible changes for translation-only reading. Original nodes stay in the host page. */
export class PagePresentation {
  private displayMode: DisplayMode = "bilingual";
  private readonly hiddenSources = new Map<PageBlock, { texts: Map<Text, string>; elements: HTMLElement[] }>();
  private readonly hiddenTextOwners = new WeakMap<Text, PageBlock>();
  private readonly acceptedTextEdits = new WeakSet<MutationRecord>();
  private presentationDepth = 0;
  private readonly presentationWrites = new Map<Text, string[]>();

  constructor(
    private readonly document: Document,
    private readonly takeRecords: () => MutationRecord[],
    private readonly handleRecords: (records: MutationRecord[]) => void,
    private readonly isRegistered: (block: PageBlock) => boolean,
  ) { this.ensureDisplayStyle(); }

  hidden(block: PageBlock) { return this.hiddenSources.has(block); }

  setMode(mode: DisplayMode, blocks: PageBlock[]): void {
    if (this.displayMode === mode) return;
    this.displayMode = mode;
    if (mode === "translation-only") this.hideSources(blocks);
    else this.restoreAll();
  }

  restoreAll(): void {
    if (!this.hiddenSources.size) return;
    this.changePresentation(() => {
      for (const block of this.hiddenSources.keys()) this.showSource(block);
    });
  }

  private ensureDisplayStyle(): void {
    if (this.document.querySelector(`[${DISPLAY_STYLE_ATTRIBUTE}]`)) return;
    const style = this.document.createElement("style");
    style.setAttribute(DISPLAY_STYLE_ATTRIBUTE, "");
    style.textContent = `[${HIDDEN_SOURCE_ATTRIBUTE}] { display: none !important; }`;
    (this.document.head ?? this.document.documentElement).append(style);
  }

  /** Keep presentation-only text writes out of discovery, but retain queued host edits. */
  private changePresentation<T>(change: () => T): T {
    if (this.presentationDepth) return change();
    const pending = this.takeRecords();
    this.acceptHostTextEdits(pending);
    this.presentationDepth++;
    try { return change(); }
    finally {
      this.presentationDepth--;
      for (const record of this.takeRecords()) {
        const writes = record.type === "characterData" ? this.presentationWrites.get(record.target as Text) : undefined;
        if (writes?.length && writes[0] === record.oldValue) writes.shift();
        else pending.push(record);
      }
      this.presentationWrites.clear();
      if (pending.length) queueMicrotask(() => this.handleRecords(pending));
    }
  }

  private setPresentationText(node: Text, value: string): void {
    if (node.data === value) return;
    const values = this.presentationWrites.get(node);
    if (values) values.push(node.data);
    else this.presentationWrites.set(node, [node.data]);
    node.data = value;
  }

  acceptHostTextEdits(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type !== "characterData" || this.acceptedTextEdits.has(record)) continue;
      this.acceptedTextEdits.add(record);
      const node = record.target as Text;
      const block = this.hiddenTextOwners.get(node);
      if (!block) continue;
      // Even setting an already-empty Text is an intentional host edit. The
      // observer records distinguish it from our own temporary hiding writes.
      this.hiddenSources.get(block)?.texts.delete(node);
      this.hiddenTextOwners.delete(node);
    }
  }

  showSource(block: PageBlock): void {
    const hidden = this.hiddenSources.get(block);
    if (!hidden) return;
    this.changePresentation(() => {
      this.hiddenSources.delete(block);
      block.output?.removeAttribute("data-folio-single");
      for (const [node, value] of hidden.texts) {
        this.hiddenTextOwners.delete(node);
        // The host may replace hidden text itself. Never overwrite its new value.
        if (node.data === "") this.setPresentationText(node, value);
      }
      for (const element of hidden.elements) element.removeAttribute(HIDDEN_SOURCE_ATTRIBUTE);
    });
  }

  applyDisplayMode(block: PageBlock): void {
    if (this.displayMode === "translation-only" && block.status === "completed" && block.output?.isConnected) {
      if (!this.hiddenSources.has(block)) this.hideSources([block]);
    } else this.showSource(block);
  }

  applyCached(blocks: PageBlock[]) {
    if (this.displayMode === "translation-only") this.hideSources(blocks);
  }

  private hideSources(blocks: PageBlock[]) {
    // Check links, styles and scope together while the originals are visible.
    // Hiding the preceding row between checks would force layout on every row.
    const readers: RangeReaders | undefined = blocks.length > 1 ? new Map() : undefined;
    const ready = blocks.filter(block => this.isRegistered(block) && !this.hiddenSources.has(block)
      && block.status === "completed" && block.output?.isConnected && canHideRange(block.range, block.output, readers));
    if (!ready.length) return;
    this.ensureDisplayStyle();
    this.changePresentation(() => {
      for (const block of ready) {
        const hidden = { texts: new Map<Text, string>(), elements: [] as HTMLElement[] };
        for (const node of block.range.nodes) {
          if (node.nodeType === node.TEXT_NODE) {
            hidden.texts.set(node as Text, node.textContent ?? "");
            this.hiddenTextOwners.set(node as Text, block);
            this.setPresentationText(node as Text, "");
          } else if (node.nodeType === node.ELEMENT_NODE) {
            const element = node as HTMLElement;
            hidden.elements.push(element);
            element.setAttribute(HIDDEN_SOURCE_ATTRIBUTE, "");
          }
        }
        this.hiddenSources.set(block, hidden);
        block.output?.setAttribute("data-folio-single", "");
      }
    });
  }

  withOriginalVisibility<T>(read: () => T, candidates: Iterable<PageBlock> = this.hiddenSources.keys()): T {
    if (!this.hiddenSources.size) return read();
    return this.changePresentation(() => {
      const hidden = [...candidates].filter((block) => this.hiddenSources.has(block));
      for (const block of hidden) this.showSource(block);
      try { return read(); }
      finally { if (this.displayMode === "translation-only") this.hideSources(hidden); }
    });
  }
}
