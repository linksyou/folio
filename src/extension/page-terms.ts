import { compileGlossary } from "../shared/glossary.js";
import type { HostStatus, TextBlock } from "../shared/protocol.js";

/** Keep the most recent matcher in the worker. Neither the route in session
 * storage nor the content script needs the glossary. On restart or with a
 * previous host, fall back to the full settings revision. */
export class PageTerms {
  private active?: {revision:string; model:string; match?: ReturnType<typeof compileGlossary>};

  observe({settingsRevision:revision,cacheRevision:model,settings}: HostStatus) {
    if (!model) { this.active = undefined; return; }
    if (this.active?.revision === revision && this.active.model === model) return;
    this.active = {revision,model,match:settings.glossary ? compileGlossary(settings.glossary) : undefined};
  }

  cacheKey(revision: string, blocks: TextBlock[]) {
    const current = this.active;
    if (!current || current.revision !== revision) return;
    // Grouped requests can expose one passage's terms to its neighbours.
    const terms = current.match?.(blocks.map(b => b.text)) ?? [];
    if (terms.length && blocks.length > 1) return;
    return JSON.stringify([current.model,terms]);
  }
}
