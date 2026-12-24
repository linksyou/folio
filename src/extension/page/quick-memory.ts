import type { ReadingPreferences } from "../reading-channel.js";
import type { QuickSource } from "./quick-sources.js";

const lifetime = 120_000;
interface Entry { start: number; text: string; translation: string }

/** A short-lived first draft at the same place in the same document.
 * A WeakMap cannot keep the selected node or a detached page alive. We
 * never store fields, edits or non-final responses, even in this map. */
export class QuickMemory {
  private scope = "";
  private entries = new WeakMap<Node, Entry>();
  private count = 0;
  private until = 0;
  private expiry?: ReturnType<typeof setTimeout>;

  clear = () => {
    clearTimeout(this.expiry);
    this.entries = new WeakMap();
    this.scope = "";
    this.count = 0;
    this.until = 0;
  };

  lookup(source: QuickSource, prefs: ReadingPreferences, url: string, polish: boolean) {
    const { quickEpoch, revision, target } = prefs;
    if (!quickEpoch || !revision) { this.clear(); return; }
    const scope = JSON.stringify([quickEpoch, revision, target, url]);
    // A page can resume before a suspended timer fires.
    if (scope !== this.scope || (this.until && Date.now() >= this.until)) {
      this.clear();
      this.scope = scope;
    }

    if (!source.spot) return;
    const { node, start } = source.spot;
    const text = source.text;
    const saved = this.entries.get(node);
    // Asking for another wording or changing the source invalidates the
    // earlier choice. Edits made in the bubble stay inside that bubble.
    if (polish || source.replace || source.protectedText?.length || text.length > 512) {
      this.entries.delete(node);
      return;
    }
    if (saved?.text === text && saved.start === start) return { text: saved.translation };
    this.entries.delete(node);

    if (this.count >= 48) { this.clear(); this.scope = scope; }
    const entries = this.entries;
    return {
      save: (translation: string) => {
        if (entries !== this.entries || !translation.trim() || translation.length > 1024) return;
        if (!this.count) {
          this.until = Date.now() + lifetime;
          this.expiry = setTimeout(this.clear, lifetime);
        }
        this.count++;
        entries.set(node, { start, text, translation });
      },
    };
  }
}
