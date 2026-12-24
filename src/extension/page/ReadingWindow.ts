import { holdPosition } from "./reading-position.js";
import type { PageBlock } from "./batches.js";

type Measure = (block: PageBlock) => Pick<DOMRect, "top" | "bottom"> | undefined;

/**
 * Keep a generous shortlist, never cached coordinates. Dispatch still checks
 * each candidate's live source run. A jump rebuilds the shortlist synchronously
 * and layout shifts can add new candidates between jumps.
 */
export class ReadingWindow {
  private observer?: IntersectionObserver;
  private candidates = new Set<PageBlock>();
  private ordered = new Map<HTMLElement, PageBlock[]>();
  private height = 0;
  private width = 0;
  private originX = 0;
  private originY = 0;
  private all: PageBlock[] = [];
  private pending = new Set<PageBlock>();

  constructor(private readonly document: Document) {}

  get nearby(): Iterable<PageBlock> { return this.observer ? this.candidates : this.all; }
  get backlog(): Iterable<PageBlock> { return this.pending; }

  reset(blocks: PageBlock[], measure: Measure): void {
    this.clear();
    this.all = blocks;
    const pending = blocks.filter(block => block.status === "pending" || block.status === "running");
    this.pending = new Set(pending.sort((a, b) => (a.range.readingPriority ?? 1) - (b.range.readingPriority ?? 1)));
    const view = this.document.defaultView;
    if (blocks.length < 64 || !view?.IntersectionObserver) return;
    this.height = view.innerHeight || 800;
    const observer = new view.IntersectionObserver(entries => {
      if (this.observer !== observer) return;
      // Only widen until the next recenter. A large host may own several
      // disjoint runs, or paint overflow beyond its own bounding rectangle.
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const block of this.ordered.get(entry.target as HTMLElement) ?? []) this.candidates.add(block);
      }
    }, { rootMargin: `${2 * this.height}px 0px` });
    this.observer = observer;
    for (const block of blocks) {
      const group = this.ordered.get(block.element);
      if (group) group.push(block);
      else {
        this.ordered.set(block.element, [block]);
        observer.observe(block.element);
      }
    }
    this.recenter(measure);
  }

  readingPlace(blocks: readonly PageBlock[], changes?: Iterable<PageBlock>) {
    const nearby = blocks === this.all && this.observer && !this.jumped() ? this.candidates : blocks;
    return holdPosition(nearby, changes);
  }

  // The shortlist already covers two screens in both directions. A normal
  // document scroll under one screen still has a full screen of prefetch
  // headroom, even before the browser delivers its next observer callback.
  // Layout changes, nested scrollports and jumps use a fresh range pass.
  jumped(): boolean {
    const view = this.document.defaultView;
    return !!this.observer && !!view && Math.abs(view.scrollY - this.originY) >= this.height;
  }

  coversScroll(): boolean {
    const view = this.document.defaultView;
    return !!this.observer && !!view && view.innerWidth === this.width && view.innerHeight === this.height
      && view.scrollX === this.originX && Math.abs(view.scrollY - this.originY) < this.height;
  }

  recenter(measure: Measure): void {
    if (!this.observer) return;
    const view = this.document.defaultView!;
    const height = view.innerHeight || 800;
    this.width = view.innerWidth;
    this.originX = view.scrollX;
    this.originY = view.scrollY;
    if (height !== this.height) return this.reset(this.all, measure);
    this.candidates.clear();
    for (const block of this.all) {
      if (block.status === "superseded") continue;
      const rect = measure(block);
      if (rect && rect.bottom >= -2 * height && rect.top <= 3 * height) this.candidates.add(block);
    }
  }

  remove(block: PageBlock): void {
    this.pending.delete(block);
    if (block.status === "superseded") this.candidates.delete(block);
  }

  clear(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.ordered.clear();
    this.candidates.clear();
    this.pending.clear();
    this.all = [];
  }
}
