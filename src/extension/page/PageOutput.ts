import { normalize } from "./source-reader.js";
import { renderInline } from "./inline.js";
import type { Translation, PublicError } from "../../shared/protocol.js";
import { pageError } from "../../shared/page-feedback.js";
import { chunkSeparator } from "../../shared/split-text.js";
import { preservesProtectedText, restoreProtectedText } from "../../shared/protected-text.js";
import type { PageBlock, Batch, Chunk } from "./batches.js";
import { GENERATED_ATTRIBUTE } from "./PagePresentation.js";
import type { PageSession } from "./PageSession.js";

/** Validate live source nodes before each write. Only a complete, valid batch
 * may promote streamed chunks into reusable translations. */
export class PageOutput {
  constructor(
    private readonly session: PageSession,
    private readonly sourceChanged: (block: PageBlock) => void,
  ) {}

  acceptProgress(values: ReadonlyMap<Chunk, string>): void {
    const affected = new Set<PageBlock>();
    for (const [chunk, text] of values) {
      if (!this.session.isRegistered(chunk.block) || chunk.block.status === "failed" || chunk.block.status === "completed") continue;
      if (!preservesProtectedText(chunk.text, text, true)) continue;
      if (chunk.block.partialChunks.get(chunk.index) === text) continue;
      chunk.block.partialChunks.set(chunk.index, text);
      affected.add(chunk.block);
    }
    this.validateAffected(affected);
    const restore = this.session.viewport.readingPlace(this.session.blocks, affected);
    for (const block of affected) this.renderPreview(block);
    restore?.();
  }

  // Read all source styles before inserting output. Interleaving reads and
  // writes forces the browser to recalculate layout once per paragraph.
  private validateAffected(affected: Set<PageBlock>): void {
    for (const block of affected) {
      if (this.session.blockStillMatches(block)) continue;
      affected.delete(block);
      this.sourceChanged(block);
    }
  }

  private renderPreview(block: PageBlock): void {
    const parts: string[] = [];
    for (const chunk of block.chunks) {
      const completed = block.translatedChunks.get(chunk.index);
      if (completed !== undefined) {
        parts.push(completed);
        continue;
      }
      const partial = block.partialChunks.get(chunk.index);
      if (partial) parts.push(partial);
      break; // Later chunks must never appear ahead of an unfinished prefix.
    }
    const text = restoreProtectedText(parts.join(chunkSeparator(this.session.targetLanguage)).trim(), block.range.protectedText ?? [], true);
    // Do not flash a second copy of a short name while the stream is
    // still an unchanged prefix of the original.
    if (!text || (block.source.length <= 48 && block.source.startsWith(text))) return;
    // A revised stream that is shorter than what is already on screen would
    // pull every following paragraph upwards and then back down when it grows
    // again. Keep the longer provisional text; the final reply replaces it
    // with a held position.
    const shown = normalize(block.output?.textContent ?? "");
    if (shown.length > text.length) return;
    this.insertOutput(block, text, "stream");
  }

  acceptBatch(batch: Batch, translations: Translation[], settingsRevision: string): void {
    const expected = new Map(batch.chunks.map((chunk) => [chunk.id, chunk]));
    if (
      translations.length !== expected.size ||
      new Set(translations.map((item) => item.id)).size !== translations.length ||
      translations.some(
        (item) => !expected.has(item.id) || typeof item.text !== "string" || item.text.trim().length === 0
          || !preservesProtectedText(expected.get(item.id)!.text, item.text),
      )
    ) {
      this.failBatch(batch);
      return;
    }

    const affected = new Set<PageBlock>();
    for (const translation of translations) {
      const chunk = expected.get(translation.id);
      if (!chunk || !this.session.isRegistered(chunk.block) || chunk.block.status === "failed") continue;
      chunk.block.translatedChunks.set(chunk.index, translation.text.trim());
      chunk.block.partialChunks.delete(chunk.index);
      affected.add(chunk.block);
    }

    this.validateAffected(affected);
    const restore = this.session.viewport.readingPlace(this.session.blocks, affected);
    for (const block of affected) {
      if (block.translatedChunks.size !== block.chunks.length) {
        this.renderPreview(block);
        continue;
      }
      const translated = block.chunks
        .map((chunk) => block.translatedChunks.get(chunk.index) ?? "")
        .join(chunkSeparator(this.session.targetLanguage))
        .trim();
      const translation = translated;
      const rich = block.range.inline && renderInline(block.element.ownerDocument, block.range.inline, translation);
      if (!translation || (block.range.inline && !rich)) {
        this.discardBlock(block);
        continue;
      }
      block.translation = translation;
      block.status = "completed";
      this.session.viewport.remove(block);
      this.session.cache.set(block.key, {
        range: block.range,
        source: block.source,
        url: this.session.runUrl,
        settingsRevision,
        translation,
        sourceContext: block.sourceContext,
      });
      this.insertOutput(block, translation, "final", rich);
    }
    restore?.();
    this.session.refreshState("running");
  }

  failBatch(batch: Batch, error: PublicError = pageError({ code: "INVALID_RESPONSE" })): void {
    const blocks = [...new Set(batch.chunks.map((chunk) => chunk.block))];
    const restore = this.session.viewport.readingPlace(this.session.blocks, blocks.filter(block => block.output));
    for (const block of blocks) {
      if (this.session.isRegistered(block) && block.status !== "completed") {
        this.discardBlock(block);
        block.error = pageError(error);
      }
    }
    restore?.();
    this.session.refreshState(this.session.state.status === "paused" ? "paused" : "running");
  }

  resetUnfinished(): void {
    const previews = this.session.blocks.filter(block => block.output && block.status !== "completed");
    const restore = this.session.viewport.readingPlace(this.session.blocks, previews);
    for (const block of this.session.blocks) {
      if (block.status === "pending" || block.status === "running") {
        this.discardBlock(block);
        block.status = "pending";
        block.error = undefined;
      }
    }
    restore?.();
  }

  private discardBlock(block: PageBlock): void {
    block.status = "failed";
    this.session.viewport.remove(block);
    block.partialChunks.clear();
    block.translatedChunks.clear();
    block.output?.remove();
    block.output = undefined;
    // A stopped replay has not attempted a new translation.
    if (block.chunks.length) this.session.cache.delete(block.key);
    this.session.presentation.showSource(block);
  }

  /** Read styles and click geometry only after the full group has been
   * written. One callback per insertion is retained for observers. */
  replay(blocks: PageBlock[], entries: { block: PageBlock; text: string }[]) {
    const restore = this.session.viewport.readingPlace(blocks);
    for (const { block, text } of entries) {
      block.translation = text;
      block.status = "completed";
      this.session.viewport.remove(block);
      this.insertOutput(block, text, "cache");
    }
    this.session.presentation.applyCached(entries.map(item => item.block));
    restore?.();
    for (const { block } of entries) {
      if (block.output) this.expose(block, block.output, true);
    }
  }

  insertOutput(block: PageBlock, translation: string, mode: "stream" | "final" | "cache", rich?: DocumentFragment): void {
    const pending = mode === "stream";
    this.session.initialLayout = undefined;
    const output = block.output ?? block.element.ownerDocument.createElement("span");
    if (!block.output) {
      output.setAttribute(GENERATED_ATTRIBUTE, "translation");
      output.className = "folio-translation";
      output.lang = this.session.targetLanguage;
      output.dir = "auto";
    }
    if (!pending && block.range.inline) {
      const tree = rich ?? renderInline(block.element.ownerDocument, block.range.inline, translation);
      if (!tree) return;
      output.replaceChildren(tree);
    } else {
      const child = output.firstChild;
      if (child?.nodeType === 3 && child === output.lastChild) {
        // Keep the same text node between tokens. Replacing a child can
        // invalidate structural selectors and every CSS counter after it.
        if (child.nodeValue !== translation) child.nodeValue = translation;
      } else output.textContent = translation;
    }
    if (!pending && normalize(output.textContent ?? "") === block.source) {
      this.session.presentation.showSource(block);
      output.remove();
      block.output = undefined;
      block.status = "skipped";
      return;
    }
    if (pending && !output.hasAttribute("aria-busy")) output.setAttribute("aria-busy", "true");
    if (!pending) output.removeAttribute("aria-busy");
    // The anchor belongs to this continuous source range, not to its outer card
    // or list item. Keeping output inside the source host preserves flex/grid items.
    const last = block.range.nodes[block.range.nodes.length - 1];
    if (last.parentNode !== block.element) return;
    if (last.nextSibling !== output) block.element.insertBefore(output, last.nextSibling);
    block.output = output;
    if (mode === "cache") return;
    this.session.presentation.applyDisplayMode(block);
    this.expose(block, output, false);
  }

  private expose(block: PageBlock, output: HTMLElement, cached: boolean) {
    this.session.reading.rendered(block);
    this.session.onOutput?.(output, this.session.jobId);
    this.session.recordOutput(block, cached);
  }

  removeOutputs(): void {
    this.session.presentation.restoreAll();
    for (const output of this.session.document.querySelectorAll(`[${GENERATED_ATTRIBUTE}]`)) output.remove();
    for (const block of this.session.blocks) {
      block.output?.remove();
      block.output = undefined;
    }
  }
}
