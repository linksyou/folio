import { CacheCatalog } from "./cache-catalog.js";
import { AppError } from "../shared/errors.js";

/** Only hashes, translated text and the owning origin are persisted. */
export interface TranslationCacheEntry {
  key: string;
  origin: string;
  text: string;
  createdAt: number;
  accessedAt: number;
  bytes: number;
}

export interface TranslationCacheStore {
  get(key: string): Promise<TranslationCacheEntry | undefined>;
  getMany?(keys: string[]): Promise<Array<TranslationCacheEntry | undefined>>;
  all(): Promise<TranslationCacheEntry[]>;
  write(entries: TranslationCacheEntry[]): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

/** Useful for deterministic tests and ephemeral contexts; production uses IndexedDB. */
export class MemoryTranslationCacheStore implements TranslationCacheStore {
  private entries = new Map<string, TranslationCacheEntry>();
  async get(key: string) { const entry = this.entries.get(key); return entry && { ...entry }; }
  async all() { return [...this.entries.values()].map((entry) => ({ ...entry })); }
  async write(entries: TranslationCacheEntry[]) { for (const entry of entries) this.entries.set(entry.key, { ...entry }); }
  async delete(keys: string[]) { for (const key of keys) this.entries.delete(key); }
}

class IndexedDbTranslationCacheStore implements TranslationCacheStore {
  private database?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
      const request = indexedDB.open("folio-translations", 1);
      let expired = false;
      const timer = setTimeout(() => { expired = true; reject(new Error("Cache open timed out")); }, 1_000);
      request.onupgradeneeded = () => { request.result.createObjectStore("translations", { keyPath: "key" }); };
      request.onerror = () => { clearTimeout(timer); reject(request.error); };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (expired) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }

  private async transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const database = await this.open();
    return new Promise<T>((resolve, reject) => {
      // This store is a replaceable cache. A disk sync is not needed for each paragraph.
      const transaction = database.transaction("translations", mode, { durability: "relaxed" });
      const timer = setTimeout(() => {
        try { transaction.abort(); } catch { /* Completion may already be queued. */ }
        reject(new Error("Cache transaction timed out"));
      }, 1_000);
      let request: IDBRequest<T>;
      try { request = run(transaction.objectStore("translations")); }
      catch (error) { clearTimeout(timer); transaction.abort(); reject(error); return; }
      transaction.oncomplete = () => { clearTimeout(timer); resolve(request.result); };
      transaction.onerror = transaction.onabort = () => { clearTimeout(timer); reject(transaction.error); };
    });
  }

  get(key: string) { return this.transaction<TranslationCacheEntry | undefined>("readonly", (store) => store.get(key)); }
  async getMany(keys: string[]): Promise<Array<TranslationCacheEntry | undefined>> {
    if (!keys.length) return [];
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("translations", "readonly");
      const requests = keys.map(key => transaction.objectStore("translations").get(key));
      const timer = setTimeout(() => {
        try { transaction.abort(); } catch { /* Already complete. */ }
        reject(new Error("Cache transaction timed out"));
      }, 1_000);
      transaction.oncomplete = () => { clearTimeout(timer); resolve(requests.map(request => request.result)); };
      transaction.onerror = transaction.onabort = () => { clearTimeout(timer); reject(transaction.error); };
    });
  }
  all() { return this.transaction<TranslationCacheEntry[]>("readonly", (store) => store.getAll()); }
  async write(entries: TranslationCacheEntry[]) {
    if (entries.length) await this.transaction("readwrite", (store) => {
      for (const entry of entries.slice(0, -1)) store.put(entry);
      return store.put(entries.at(-1)!);
    });
  }
  async delete(keys: string[]) {
    if (keys.length) await this.transaction("readwrite", (store) => {
      for (const key of keys.slice(0, -1)) store.delete(key);
      return store.delete(keys.at(-1)!);
    });
  }
}

export interface TranslationCacheOptions {
  store?: TranslationCacheStore;
  now?: () => number;
  ttlMs?: number;
  maxBytes?: number;
  maxEntries?: number;
}

export class TranslationCache {
  private readonly store: TranslationCacheStore;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private queue: Promise<unknown> = Promise.resolve();
  private unavailable = false;
  private readonly hot = new Map<string, TranslationCacheEntry>();
  private readonly touches = new Map<string, TranslationCacheEntry>();
  // A single extension worker owns all mutations. Retain only size and LRU
  // metadata after the first scan, never a second copy of the translation text.
  private catalog?: CacheCatalog;

  constructor(options: TranslationCacheOptions = {}) {
    this.store = options.store ?? new IndexedDbTranslationCacheStore();
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 30 * 24 * 60 * 60_000;
    this.maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
    // The byte budget includes at least 64 bytes per item. A second,
    // much lower count cap caused long pages to evict their own next hits.
    this.maxEntries = options.maxEntries ?? Infinity;
  }

  /** Serialization also orders a clear after any write that had already started. */
  private operation<T>(fallback: T, run: () => Promise<T>, required = false): Promise<T> {
    const operation = this.queue.then(async () => {
      if (this.unavailable) {
        if (required) throw new AppError("CACHE_UNAVAILABLE", "本地缓存无法访问，未能确认清除结果，请重新加载扩展后重试。");
        return fallback;
      }
      try { return await run(); }
      catch {
        this.unavailable = true;
        if (required) throw new AppError("CACHE_UNAVAILABLE", "本地缓存无法访问，未能确认清除结果，请重新加载扩展后重试。");
        return fallback;
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  get(key: string): Promise<string | undefined> {
    return this.getMany([key]).then(entries => entries.get(key));
  }

  getMany(keys: string[]): Promise<Map<string, string>> {
    return this.operation(new Map<string, string>(), async () => {
      // Snapshot this batch before LRU promotion can evict a later hot hit.
      const available = new Map(keys.map(key => [key, this.hot.get(key)]));
      const missing = [...available.keys()].filter(key => !available.get(key)
        && (!(this.store instanceof IndexedDbTranslationCacheStore) || !this.catalog || this.catalog.has(key)));
      const loaded = this.store.getMany ? await this.store.getMany(missing) : await Promise.all(missing.map(key => this.store.get(key)));
      missing.forEach((key, index) => available.set(key, loaded[index]));
      const result = new Map<string, string>();
      for (const key of keys) {
        const entry = available.get(key);
        if (!entry) continue;
        if (this.now() - entry.createdAt >= this.ttlMs) { this.hot.delete(key); this.touches.delete(key); continue; }
        const touched = { ...entry, accessedAt: this.now() };
        this.hot.delete(key);
        this.hot.set(key, touched);
        if (this.hot.size > 256) this.hot.delete(this.hot.keys().next().value!);
        this.touches.delete(key);
        this.touches.set(key, touched);
        result.set(key, entry.text);
      }
      // Access bookkeeping is flushed by the next mutation/stats operation.
      // Reads still follow earlier writes/clears, but do not wait for a touch write.
      return result;
    });
  }

  put(entries: Array<{ key: string; origin: string; text: string }>): Promise<void> {
    return this.operation(undefined, async () => {
      const catalog = await this.index();
      await this.flushTouches(catalog);
      const now = this.now();
      const encoder = new TextEncoder();
      const accepted = entries.flatMap((entry) => {
        // Bound individual output independently of the total cache budget.
        if (!entry.text.trim() || entry.text.length > 32_000 || entry.key.length > 128 || entry.origin.length > 2_048) return [];
        const bytes = encoder.encode(entry.key + entry.origin + entry.text).byteLength + 64;
        return bytes <= this.maxBytes ? [{ ...entry, createdAt: now, accessedAt: now, bytes }] : [];
      });
      if (accepted.length) await this.store.write(accepted);
      for (const entry of accepted) {
        this.hot.delete(entry.key);
        catalog.use(entry);
        if (this.store instanceof IndexedDbTranslationCacheStore) {
          this.hot.set(entry.key, entry);
          if (this.hot.size > 256) this.hot.delete(this.hot.keys().next().value!);
        }
      }
      await this.prune(catalog);
    });
  }

  clear(origin?: string): Promise<void> {
    return this.operation(undefined, async () => {
      for (const [key, entry] of this.hot) if (origin === undefined || entry.origin === origin) this.hot.delete(key);
      for (const [key, entry] of this.touches) if (origin === undefined || entry.origin === origin) this.touches.delete(key);
      const entries = await this.store.all();
      const remove = entries.filter(entry => origin === undefined || entry.origin === origin).map(entry => entry.key);
      await this.store.delete(remove);
      this.catalog = new CacheCatalog(entries.filter(entry => origin !== undefined && entry.origin !== origin));
    }, true);
  }

  stats(): Promise<{ entries: number; bytes: number; origins: string[]; available?: boolean }> {
    return this.operation<{ entries: number; bytes: number; origins: string[]; available?: boolean }>({ entries: 0, bytes: 0, origins: [], available: false }, async () => {
      const catalog = await this.index();
      await this.flushTouches(catalog);
      await this.prune(catalog);
      return catalog.stats();
    });
  }

  private async index() {
    return this.catalog ??= new CacheCatalog(await this.store.all());
  }

  private async prune(catalog: CacheCatalog) {
    const discarded = catalog.prune(this.now() - this.ttlMs, this.maxBytes, this.maxEntries);
    if (!discarded.length) return;
    await this.store.delete(discarded);
    for (const key of discarded) this.hot.delete(key);
  }

  private async flushTouches(catalog: CacheCatalog): Promise<void> {
    if (!this.touches.size) return;
    await this.store.write([...this.touches.values()]);
    for (const entry of this.touches.values()) catalog.use(entry);
    this.touches.clear();
  }
}
