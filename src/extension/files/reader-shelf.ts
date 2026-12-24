import { recentBooks } from "./recent-books.js";
import { bookPreview } from "./book-preview.js";
import type { ReadingFile } from "./document.js";
import { required as el } from "../ui.js";
import { shelfEvents, bookId, books, canSaveBooks, forgetBook, readBook, writeBook, type Book, type LocalFile, type SavedLine } from "./shelf-store.js";

type Snapshot = Awaited<ReturnType<typeof readBook>>;
type State = Pick<Book, "revision" | "target" | "polish" | "review">;
interface Reader {
  open: (file: File, source?: Snapshot) => Promise<void>;
  state: () => State;
  document: () => ReadingFile | undefined;
  rows: (indices?: Set<number>) => SavedLine[];
  error: (message: string) => void;
  forgetPosition: () => void;
}

const active = "folio.activeBook";

/** A book is saved only on explicit opt-in. Opening a local preview never
 * saves it. No playback file, access token or model URL enters the store. */
export function readerShelf(reader: Reader) {
  const keep = el<HTMLInputElement>("keep-book");
  const choice = el("keep-choice");
  const note = el("keep-note");
  const hint = note.textContent;
  function notice(message?: string) {
    if (message && !el<HTMLDetailsElement>("file-menu").open) return reader.error(message);
    note.textContent = message ?? hint;
    note.classList.toggle("problem", !!message);
  }
  const available = canSaveBooks();
  let book: Book | undefined;
  let source: File | undefined;
  let pending = Promise.resolve();
  let writing = 0;
  let toggling = false;
  let changes = new Set<number>();

  function detached(clear = true) {
    if (clear) reader.forgetPosition();
    keep.checked = false;
    book = undefined;
    changes.clear();
    sessionStorage.removeItem(active);
  }
  function enqueue(rows: SavedLine[], file?: LocalFile, reset = false) {
    if (!book) return;
    const previous = file ? undefined : book.generation;
    const draft = book = { ...book, ...reader.state(), updated: Date.now(), generation: crypto.randomUUID() };
    writing++;
    keep.toggleAttribute("data-saving", true);
    pending = pending.then(async () => {
      try {
        await writeBook(draft, rows, previous, file, reset, file && bookPreview(reader.document())?.file);
        if (book?.id === draft.id) sessionStorage.setItem(active, draft.id);
        if (file) {
          shortcut.hidden = false;
          channel?.postMessage({added: draft.id});
        }
      } catch {
        if (draft.id === book?.id) {
          detached();
          if (file) notice("保存失败，请重试");
          else reader.error("进度未保存，请先下载译文。");
        }
      } finally { keep.toggleAttribute("data-saving", --writing !== 0); }
    });
  }
  function flush() {
    if (!book || !changes.size) return;
    const batch = changes;
    changes = new Set();
    enqueue(reader.rows(batch));
  }
  function changed(i: number) {
    if (!book) return;
    if (!changes.size) queueMicrotask(flush);
    changes.add(i);
  }
  function replace() {
    if (!book) return;
    changes.clear();
    enqueue(reader.rows(), undefined, true);
  }

  async function toggle() {
    if (toggling || !source) return;
    keep.disabled = toggling = true;
    notice();
    try {
      if (keep.checked) {
        const bytes = await source.arrayBuffer();
        const id = await bookId(source, bytes);
        // Make a durable copy of the explicitly selected file, independent
        // of any temporary drag/drop handle or later changes to the file.
        const copy = {bytes, type: source.type};
        book = { id, name: source.name, size: source.size, passageCount: reader.document()?.passages.length, updated: 0, generation: "" };
        enqueue(reader.rows(), copy);
        await pending;
      } else if (book) {
        const id = book.id;
        await pending;
        await forgetBook(id, channel);
        // A failed delete must still show that a local copy exists.
        detached();
        refresh();
      }
    } catch {
      keep.checked = !!book;
      notice(book ? "移除失败，副本仍在本机" : "保存失败，请重试");
    } finally { keep.disabled = toggling = false; }
  }
  keep.onchange = () => void toggle();

  async function match(file: File) {
    if (!await available) return;
    try {
      if (!(await books()).length) return;
      const saved = await readBook(await bookId(file));
      if (saved.book) return saved;
    } catch { reader.error("暂时无法读取本机进度。"); }
  }
  function attach(file: File, saved?: Snapshot) {
    detached(false);
    notice();
    source = file;
    book = saved?.book;
    if (book) {
      keep.checked = true;
      sessionStorage.setItem(active, book.id);
    }
    void available.then(ok => { choice.hidden = !ok; });
  }
  // A newer selection supersedes an earlier disk read, including when the
  // reader is still on its welcome screen. Starting a local read on mouse
  // down overlaps the gesture. Never publish a preview until the click.
  let selecting: {id: string; saved?: Snapshot} | undefined;
  let pressed: {id: string; data: Promise<Snapshot | undefined>} | undefined;
  const shortcut = el("shelf-open");
  const switcher = el<HTMLDialogElement>("shelf");
  const summary = el("file-menu").querySelector("summary")!;
  let listing = 0;
  let channel: BroadcastChannel | undefined;
  let release: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(release);
    release = pressed = undefined;
  }
  function cancelOpen(id?: string) {
    if (!id || pressed?.id === id) cancel();
    if (!id || selecting?.id === id) selecting = undefined;
  }
  const read = (id: string) => {
    performance.mark("folio.reader.read");
    return readBook(id, true);
  };
  function press(id: string) {
    cancel();
    pressed = {id, data: read(id).catch(() => undefined)};
    // If a long press or a drag wins, let go of this copy.
    release = setTimeout(cancel, 600);
  }
  async function reopen(id: string) {
    const request: {id: string; saved?: Snapshot} = {id};
    selecting = request;
    const data = pressed?.id === id ? pressed.data : undefined;
    cancel();
    try {
      const saved = await (data ?? read(id));
      if (selecting !== request) return;
      if (!saved || (saved.book && !saved.file)) throw Error("Cannot read local book");
      performance.mark("folio.reader.loaded");
      if (saved.book && saved.file) {
        request.saved = saved;
        return await reader.open(saved.file, saved);
      }
      if (!source) sessionStorage.removeItem(active);
      await list();
    } catch {
      if (selecting === request) reader.error("请重新选择原文件。");
    } finally { if (selecting === request) selecting = undefined; }
  }
  async function remove(id: string, index: number) {
    cancelOpen(id);
    const recent = el(switcher.open ? "shelf-list" : "recent-list");
    try {
      // Use our existing channel so the same tab does not rebuild twice
      // and steal focus from the next row after a keyboard removal.
      await forgetBook(id, channel);
      await list();
      const buttons = recent.querySelectorAll<HTMLButtonElement>(".book-open:enabled");
      const target = buttons[index] ?? buttons[buttons.length - 1];
      if (target) target.focus();
      else if (switcher.open) el("shelf-close").focus();
      else (source ? summary : el("choose")).focus();
    } catch {
      if (switcher.open) closeShelf();
      reader.error("移除失败，请重试。");
    }
  }
  function closeShelf() {
    switcher.close();
    summary.focus({preventScroll: true});
  }
  function select(id: string) {
    // Take ownership of the pending read before closing the dialog blurs
    // the selected button. A blur without a click just cancels the press.
    const opening = reopen(id);
    if (switcher.open) closeShelf();
    return opening;
  }
  async function list() {
    const revision = ++listing;
    const items = await books();
    if (listing !== revision) return;
    shortcut.hidden = !items.length;
    if (!source) el("recent-books").hidden = !items.length;
    else if (!switcher.open) return;
    else if (!items.length) { closeShelf(); return; }
    const recent = el(source ? "shelf-list" : "recent-list");
    recent.replaceChildren(...recentBooks(items, {press, cancel, open: select, remove}, book?.id));
  }
  const refresh = () => void list().catch(() => {
    if (switcher.open) closeShelf();
    reader.error("暂时无法读取本机进度。");
  });
  shortcut.onclick = () => {
    switcher.showModal();
    refresh();
  };
  el("shelf-close").onclick = closeShelf;
  switcher.oncancel = event => { event.preventDefault(); closeShelf(); };
  switcher.onclose = () => {
    if (!switcher.open) el("shelf-list").replaceChildren();
  };
  async function initialize() {
    const id = sessionStorage.getItem(active);
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    const resume = id && nav?.type === "reload";
    // Avoid flashing the empty state over a local reading session.
    if (resume) el("welcome").hidden = true;
    try {
      if (!await available) return;
      const events = channel = shelfEvents();
      events.onmessage = ({data}) => {
        // Never reorder a list under a reading finger or keyboard focus.
        if (data?.moved && (source || selecting || pressed ||
            el("recent-list").matches(":focus-within, :hover"))) return;
        if (data?.removed) {
          if (data.removed === "all" || data.removed === selecting?.id) {
            if (selecting?.saved) selecting.saved.book = undefined;
            cancelOpen();
          } else if (pressed?.id === data.removed) cancel();
          if (book && (data.removed === "all" || data.removed === book.id)) detached();
        }
        refresh();
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !source && !selecting) refresh();
      });
      window.addEventListener("pagehide", event => {
        if (!event.persisted) { events.close(); channel = undefined; }
      });
      if (resume) {
        await reopen(id);
        if (source) shortcut.hidden = false;
      } else await list();
    } catch { choice.hidden = true; }
    finally { if (resume && !source) el("welcome").hidden = false; }
  }
  return {
    changed, replace, initialize, attach, match, available, cancelOpen,
    positionChanged() { channel?.postMessage({moved: true}); },
    get open() { return switcher.open; },
    get book() { return book; },
    get saved() { return !!book && !writing && !toggling && !changes.size; },
    get saving() { return writing !== 0 || toggling || changes.size !== 0; },
    get busy() { return toggling; },
  };
}

export type SavedBook = Snapshot;
