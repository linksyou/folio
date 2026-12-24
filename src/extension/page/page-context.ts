import { contextFor, type Genre } from "../../shared/translation-context.js";
import type { Chunk, PageBlock } from "./batches.js";

function genreOf(block: PageBlock): Genre {
  const host = block.element.ownerDocument.location?.hostname ?? "";
  if (/(?:^|\.)(?:arxiv\.org|nature\.com|acm\.org|sciencedirect\.com)$/.test(host)
      || block.element.closest(".ltx_document, [itemtype*='ScholarlyArticle']")) return "academic";
  if (/(?:^|\.)(?:github\.com|developer\.mozilla\.org|stackoverflow\.com|docs\.python\.org|rust-lang\.org)$/.test(host)
      || block.element.closest(".markdown-body, [itemtype*='TechArticle']")) return "technical";
  if (block.element.closest("[itemtype*='NewsArticle']")) return "news";
  return "article";
}

/** Keep the source reference local to the story, comment, document or
 * shadow root that actually contains the translated block. */
function scopeOf({ element }: PageBlock) {
  return element.closest("article, [role=article], .comment, [role=listitem]") ?? element.getRootNode();
}

function eligible(block?: PageBlock) {
  if (!block?.key.isConnected || block.status === "skipped" || block.status === "superseded") return;
  return block.range.translationSource ?? block.source;
}

/** A polished wording remains the current wording after restore. Only a
 * change in the source references invalidates the retained translation. */
export function sameReference(a?: PageBlock["sourceContext"], b?: PageBlock["sourceContext"]) {
  return a?.genre === b?.genre && a?.heading === b?.heading &&
    a?.previous?.[0] === b?.previous?.[0] && a?.previous?.[1] === b?.previous?.[1];
}

export class PageContext {
  private index = new WeakMap<PageBlock, number>();
  private titles = new Map<Node, PageBlock>();

  constructor(private blocks: PageBlock[]) {
    blocks.forEach((block, i) => {
      this.index.set(block, i);
      if (block.element.matches("h1, [role=heading][aria-level='1']")) {
        const scope = scopeOf(block);
        if (!this.titles.has(scope)) this.titles.set(scope, block);
      }
    });
  }

  forChunk(first: Chunk, polish = false) {
    const context = this.forBlock(first.block, first.index, polish);
    // Only the first chunk can depend on both preceding paragraphs. Retain
    // its actual source context, not what happens to be on screen at reply time.
    if (!first.index) first.block.sourceContext = context;
    return context;
  }

  forBlock(block: PageBlock, index = 0, polish = false) {
    const genre = genreOf(block);
    const scope = scopeOf(block);
    const title = this.titles.get(scope);
    const local = (entry: PageBlock) => entry !== block && scope === scopeOf(entry);
    const heading = title && local(title) ? eligible(title) : undefined;
    const previous: string[] = [];
    if (index > 0) previous.push(block.chunks[index - 1].text);
    const start = this.index.get(block) ?? 0;
    for (let i = start - 1; i >= 0 && i >= start - 2 && previous.length < 2; i--) {
      const entry = this.blocks[i];
      if (!local(entry)) break;
      const text = eligible(entry);
      if (text && text !== heading) previous.unshift(text);
    }
    return contextFor(genre, heading, previous, polish);
  }
}
