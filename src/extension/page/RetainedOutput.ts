import { yieldToBrowser } from "../render-budget.js";
import type { PageBlock } from "./batches.js";
import type { PageOutput } from "./PageOutput.js";
import type { PageSession } from "./PageSession.js";
import { sameReference } from "./page-context.js";

export type SavedTranslation = { block: PageBlock; text: string; sourceContext?: PageBlock["sourceContext"] };

/** Restore the reader's window before mounting the rest of a long page.
 * Between groups the document, active job and reading position can change. */
export class RetainedOutput {
  static readonly groupSize = 384;

  constructor(private entries: SavedTranslation[], private request: (block: PageBlock) => void) {}

  async render(session: PageSession, output: PageOutput, generation: number, jobId: string) {
    const remaining = new Map(this.entries.map(entry => [entry.block, entry]));
    const queue = remaining.keys();
    let width = RetainedOutput.groupSize;
    while (session.enabled && session.isCurrent(generation, jobId) && remaining.size) {
      const start = performance.now();
      const selected: SavedTranslation[] = [];
      let available = width;
      const take = (block: PageBlock) => {
        const item = remaining.get(block);
        if (!item) return;
        remaining.delete(block);
        available--;
        // Mutation delivery retires edited ranges before the next task.
        // The range itself can also be unchanged but in a different story.
        if (!session.isRegistered(block)) return;
        if (sameReference(session.context?.forBlock(block), item.sourceContext)) selected.push(item);
        else this.request(block);
      };
      for (const block of session.viewport.nearby) {
        take(block);
        if (!available) break;
      }
      if (!selected.length) {
        while (remaining.size && available) take(queue.next().value!);
      }
      if (selected.length) {
        output.replay(session.blocks, selected);
        session.recordReplay();
      }
      session.refreshState("running");
      if (!remaining.size) break;
      if (performance.now() - start > 14) width = Math.max(64, Math.floor(width / 2));
      await yieldToBrowser();
    }
  }
}
