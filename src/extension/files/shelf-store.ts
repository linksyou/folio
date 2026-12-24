import type { BookPreview } from "./book-preview.js";
import type { ReadingFile } from "./document.js";
import type { TargetLanguage } from "../../shared/languages.js";

export interface Position {
  index: number;
  fraction: number;
  gap: number;
  top?: boolean;
}

export interface Book {
  passageCount?: number;
  position?: Position;
  id: string;
  name: string;
  updated: number;
  generation: string;
  size: number;
  target?: TargetLanguage;
  revision?: string;
  polish?: boolean;
  review?: boolean;
}
export interface SavedLine {
  index: number;
  text: string;
  initial?: string;
  skipped?: boolean;
}

const database = "folio-reader";
// Many short cues share the same file id. Store them in small, independent
// pages to avoid thousands of duplicated keys and whole-book rewrites.
const perPage = 64;
interface Page { id: string; index: number; lines: SavedLine[] }
let connection: Promise<IDBDatabase> | undefined;
function open() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("books", {keyPath: "id"});
      db.createObjectStore("originals");
      db.createObjectStore("lines", {keyPath: ["id", "index"]});
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
  });
}

export async function canSaveBooks() {
  try {
    if (chrome.extension.inIncognitoContext || !globalThis.indexedDB) return false;
    return (await chrome.tabs.getCurrent())?.incognito === false;
  } catch { return false; }
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => () => T) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const abort = (cause: unknown) => {
      reject(cause);
      try { tx.abort(); } catch { /* The browser may already be aborting. */ }
    };
    tx.onabort = () => reject(tx.error ?? new Error("文件已在其他窗口更改"));
    tx.onerror = event => {
      if (!event.defaultPrevented) abort((event.target as IDBRequest).error);
    };
    try {
      const result = run(tx);
      tx.oncomplete = () => {
        try { resolve(result()); } catch (cause) { reject(cause); }
      };
    } catch (cause) { abort(cause); }
  });
}

const all = ["books", "lines", "originals"];
// Keep the small moving window beside the original in its own record. Moving
// the bookmark updates its catalog entry without serializing the file again.
const windowKey = (id: string) => [id, "window"];
const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export function books(): Promise<Book[]> {
  return transaction(["books"], "readonly", tx => {
    const query = tx.objectStore("books").getAll();
    return () => query.result.sort((a, b) => b.updated - a.updated);
  });
}

export interface LocalFile { bytes: ArrayBuffer; type: string }
type StoredOriginal = ({ source: File } | LocalFile) & { preview?: ReadingFile };

function originalFile(record: StoredOriginal | undefined, book: Book | undefined) {
  if (!record || !book) return;
  if ("source" in record) return record.source;
  if (!(record.bytes instanceof ArrayBuffer) || record.bytes.byteLength !== book.size) {
    throw new Error("无法读取本机副本");
  }
  return new File([record.bytes], book.name, {type: record.type});
}

export function readBook(id: string, withFile = false) {
  return transaction(withFile ? all : ["books", "lines"], "readonly", tx => {
    const book = tx.objectStore("books").get(id);
    const rows = tx.objectStore("lines").getAll(range(id));
    const bookmark = withFile ? tx.objectStore("originals").get(windowKey(id)) : undefined;
    const file = withFile ? tx.objectStore("originals").get(id) : undefined;
    return () => ({
      book: book.result as Book | undefined,
      rows: (rows.result as Page[]).flatMap(page => page.lines.filter(Boolean)),
      file: originalFile(file?.result, book.result),
      bookmark: bookmark?.result as BookPreview | undefined,
      preview: file?.result?.preview as ReadingFile | undefined,
    });
  });
}

/** Any edit, reset or removal is atomic. A late writer cannot recreate a
 * removed book or mix revisions with a newer reader in another tab. */
export function writeBook(book: Book, rows: SavedLine[], previous?: string, file?: LocalFile, reset = false, preview?: ReadingFile) {
  return transaction(file ? all : ["books", "lines"], "readwrite", tx => {
    const catalog = tx.objectStore("books");
    const entries = tx.objectStore("lines");
    const check = catalog.get(book.id);
    check.onsuccess = () => {
      if (check.result?.generation !== previous) { tx.abort(); return; }
      if (file || reset) entries.delete(range(book.id));
      if (file) {
        const files = tx.objectStore("originals");
        files.delete(windowKey(book.id));
        // Some WebKit stores accept bytes but never finish a File write.
        files.put({ ...file, preview }, book.id);
      }
      catalog.put({ ...book, position: check.result?.position });
      const pages = new Map<number, SavedLine[]>();
      for (const row of rows) {
        const key = Math.floor(row.index / perPage);
        if (!pages.has(key)) pages.set(key, []);
        pages.get(key)!.push(row);
      }
      for (const [index, changes] of pages) {
        const save = (page: Page = {id: book.id, index, lines: []}) => {
          for (const row of changes) page.lines[row.index % perPage] = row;
          entries.put(page);
        };
        if (file || reset) save();
        else {
          const existing = entries.get([book.id, index]);
          existing.onsuccess = () => save(existing.result);
        }
      }
    };
    return () => undefined;
  });
}

/** A late scroll cannot resurrect a deleted original, invalidate a pending
 * text edit or displace a more recent generation in a different tab. */
export function savePosition(book: Book, position: Position, preview?: BookPreview) {
  return transaction(["books", "originals"], "readwrite", tx => {
    const store = tx.objectStore("books");
    const read = store.get(book.id);
    read.onsuccess = () => {
      if (read.result?.generation !== book.generation) return;
      store.put({ ...read.result, position, updated: Date.now() });
      const windows = tx.objectStore("originals");
      if (preview) windows.put(preview, windowKey(book.id));
      else windows.delete(windowKey(book.id));
    };
    return () => undefined;
  });
}

export const shelfEvents = () => new BroadcastChannel("folio.localbooks");

export async function forgetBook(id?: string, sender?: BroadcastChannel) {
  await transaction(all, "readwrite", tx => {
    for (const name of all) {
      const store = tx.objectStore(name);
      if (id === undefined) store.clear();
      else {
        store.delete(name === "lines" ? range(id) : id);
        if (name === "originals") store.delete(windowKey(id));
      }
    }
    return () => undefined;
  });
  const channel = sender ?? shelfEvents();
  channel.postMessage({ removed: id ?? "all" });
  if (!sender) channel.close();
}

/** The filename is not part of this key. A rename retains progress, while
 * different bytes or a different parser must not reuse positional indices. */
export async function bookId(file: File, bytes?: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes ?? await file.arrayBuffer());
  const format = file.name.split(".").at(-1)?.toLowerCase();
  return "1:" + format + ":" + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}
