import type { PublicError, TranslationPriority } from "../../shared/protocol.js";
import type { TranslationContext } from "../../shared/translation-context.js";
import type { SourceRange } from "./extract.js";

type BlockStatus = "pending" | "running" | "completed" | "skipped" | "failed" | "superseded";

export interface Chunk {
  id: string;
  text: string;
  block: PageBlock;
  index: number;
  retries?: number;
}

export interface PageBlock {
  id: string;
  element: HTMLElement;
  range: SourceRange;
  key: Node;
  source: string;
  languageHint?: string;
  sourceRevision: number;
  lastDispatched: number;
  chunks: Chunk[];
  translatedChunks: Map<number, string>;
  partialChunks: Map<number, string>;
  status: BlockStatus;
  error?: PublicError;
  retryAlone?: boolean;
  translation?: string;
  sourceContext?: TranslationContext;
  output?: HTMLElement;
}

export interface Batch {
  lookupOnly?: boolean;
  chunks: Chunk[];
  priority: TranslationPriority;
}


const BACKGROUND_SIZE = 5;
const VISIBLE_SIZE = 3;
const PREFETCH_SIZE = 3;

function pendingChunk(block: PageBlock, reserved: ReadonlySet<string>) {
  if (block.status !== "pending" && block.status !== "running") return;
  return block.chunks.find(part => !block.translatedChunks.has(part.index) && !reserved.has(part.id));
}

function pack(candidates: Chunk[], limit: number, priority: TranslationPriority): Batch {
  const maxChars = priority === "background" ? 3_200 : 1_800;
  const short = priority === "visible" ? 600 : 1_100;
  let chars = 0;
  const chunks: Chunk[] = [];
  for (const chunk of candidates) {
    if (chunks.length && chunk.block.element.getRootNode() !== chunks[0].block.element.getRootNode()) break;
    // A retry or a split paragraph must travel alone: its reply decides whether
    // the whole block is retried, and its chunks cannot share one JSON object.
    if (chunk.block.retryAlone || chunk.block.chunks.length > 1) {
      if (!chunks.length) chunks.push(chunk);
      break;
    }
    // A long paragraph heads its own request as the first JSON key, so it still
    // streams, and short passages that follow ride along in the same request
    // instead of each paying for the full prompt. One that arrives later starts
    // the next batch.
    const long = chunk.text.length > short;
    if (long && chunks.length) break;
    if (chars + chunk.text.length > maxChars) break;
    chunks.push(chunk);
    chars += chunk.text.length;
    if (chunks.length === limit) break;
  }
  return { chunks, priority };
}

/** Capture paragraphs under the reader's eyes before removing distant
 * previews can change page height. A sliver at the top edge comes after
 * the first readable paragraph. No coordinates survive the next scroll. */
export function visibleOrder(nearby: Iterable<PageBlock>, reserved: ReadonlySet<string>,
  measure: (block: PageBlock) => Pick<DOMRect, "top" | "bottom"> | undefined, height: number) {
  const order = new Map<PageBlock, number>();
  for (const block of nearby) {
    if (!pendingChunk(block, reserved)) continue;
    const rect = measure(block);
    if (!rect || rect.bottom <= 0 || rect.top >= height) continue;
    // Output arriving just above a jump can push its target a few lines down.
    // Prefer an intact opening there. A tall paragraph already in view stays first.
    const edge = rect.top < -1 && rect.bottom < height / 5;
    order.set(block, edge ? height : Math.max(0, rect.top));
  }
  return order;
}

interface Plan {
  focus?: ReadonlyMap<PageBlock, number>;
  backgroundSlots?: number;
  canPreempt?: boolean;
  nearby: Iterable<PageBlock>;
  backlog: Iterable<PageBlock>;
  reserved: ReadonlySet<string>;
  hidden: boolean;
  firstVisible: boolean;
  rank(block: PageBlock): number | undefined;
}

/** Only rank the active reading window. A spare lane stays free for a jump to another screen. */
export function chooseBatch({ focus, backgroundSlots, canPreempt, nearby, backlog, reserved, hidden, firstVisible, rank }: Plan): Batch | undefined {
  if (hidden && reserved.size) return;
  const visible: Chunk[] = [], next: Chunk[] = [];
  for (const block of nearby) {
    const part = pendingChunk(block, reserved);
    if (!part) continue;
    const tier = rank(block);
    if (tier === 0 || tier === 1 && focus?.has(block)) visible.push(part);
    else if (tier === 1) next.push(part);
  }
  const candidates = visible.length ? visible : next;
  if (candidates.length) {
    const busy = (item: Chunk) => Number(item.block.chunks.some(chunk => reserved.has(chunk.id)));
    candidates.sort((a, b) => (a.block.range.readingPriority ?? 1) - (b.block.range.readingPriority ?? 1)
      || (focus?.get(a.block) ?? Number.MAX_VALUE) - (focus?.get(b.block) ?? Number.MAX_VALUE)
      || busy(a) - busy(b) || a.block.lastDispatched - b.block.lastDispatched);
    const lead = candidates[0];
    const title = visible.length && !reserved.size && !firstVisible &&
      lead.block.element.matches("h1,h2,h3,[role='heading'],.titleline,.js-issue-title");
    // Give a substantive first paragraph its own stream. The second
    // worker takes the heading and remaining short passages together.
    if (title && !lead.block.retryAlone && candidates.length >= 3 && candidates[1].block.element.matches("p")
        && candidates[1].text.length >= 32 && candidates[1].text.length <= 600
        && candidates[1].block.range.readingPriority === lead.block.range.readingPriority) {
      return pack([candidates[1]], 1, "visible");
    }
    const leadOnly = title || (!firstVisible && !reserved.size && visible.length >= 5 && lead.text.length >= 32);
    const limit = leadOnly ? 1 : !firstVisible && reserved.size === 1 ? 4 : VISIBLE_SIZE;
    if (!visible.length) return pack(next, PREFETCH_SIZE, hidden ? "background" : "prefetch");
    return pack(visible, limit, hidden ? "background" : "visible");
  }
  if (!canPreempt && reserved.size && (backgroundSlots ?? 1) <= 1) return;
  // The backlog is already ordered by article priority. Don't measure and sort
  // thousands of distant paragraphs to fill just one bounded provider batch.
  const distant: Chunk[] = [];
  for (const block of backlog) {
    const part = pendingChunk(block, reserved);
    if (!part) continue;
    const tier = rank(block);
    if (tier === undefined) continue;
    if (tier < 2 && !hidden) return pack([part], 1, tier === 0 ? "visible" : "prefetch");
    distant.push(part);
    if (distant.length === BACKGROUND_SIZE) break;
  }
  return distant.length ? pack(distant, BACKGROUND_SIZE, "background") : undefined;
}
