import type { TranslationCacheEntry } from "./translation-cache.js";

type Entry = Omit<TranslationCacheEntry, "text">;

/** Oldest access first. A write normally replaces just one metadata row.
 * Never retain a second copy of translated text in this index. */
export class CacheCatalog {
  private readonly items = new Map<string, Entry>();
  private bytes = 0;
  private oldest = Infinity;

  constructor(entries: TranslationCacheEntry[]) {
    for (const entry of entries.sort((a,b) => a.accessedAt - b.accessedAt || a.createdAt - b.createdAt)) {
      this.use(entry);
    }
  }

  has(key: string) { return this.items.has(key); }

  use({key, origin, createdAt, accessedAt, bytes}: TranslationCacheEntry) {
    this.remove(key);
    this.items.set(key, {key, origin, createdAt, accessedAt, bytes});
    this.bytes += bytes;
    this.oldest = Math.min(this.oldest, createdAt);
  }

  private remove(key: string) {
    const old = this.items.get(key);
    if (!old) return;
    this.items.delete(key);
    this.bytes -= old.bytes;
  }

  prune(cutoff: number, maxBytes: number, maxEntries: number) {
    const removed: string[] = [];
    // Reads promote entries, but never extend their lifetime. Only scan
    // when a creation time could have crossed the expiry threshold.
    if (this.oldest <= cutoff) {
      this.oldest = Infinity;
      for (const {key,createdAt} of this.items.values()) {
        if (createdAt <= cutoff) {
          this.remove(key);
          removed.push(key);
        } else this.oldest = Math.min(this.oldest, createdAt);
      }
    }
    for (const key of this.items.keys()) {
      if (this.bytes <= maxBytes && this.items.size <= maxEntries) break;
      this.remove(key);
      removed.push(key);
    }
    return removed;
  }

  stats() {
    const origins = new Set<string>();
    for (const item of this.items.values()) origins.add(item.origin);
    return { entries: this.items.size, bytes: this.bytes, origins: [...origins].sort() };
  }
}
