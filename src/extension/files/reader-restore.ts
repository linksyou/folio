import { yieldToBrowser } from "../render-budget.js";
import { preservesLayout } from "../../shared/protected-text.js";
import { required as el } from "../ui.js";
import type { ReadingPassages } from "./reader-passages.js";
import type { ReadingFile } from "./document.js";
import type { SavedBook } from "./reader-shelf.js";
import type { readerSpot } from "./reader-spot.js";

export function showSavedPage(saved: SavedBook, view: ReadingPassages, spot: ReturnType<typeof readerSpot>) {
  const position = spot.savedPosition(saved.book);
  const index = position?.index ?? 0;
  const preview = index > 2 ? saved.bookmark : saved.preview && { start: 0, file: saved.preview };
  if (!preview) return;
  const {start, file} = preview;
  const localIndex = index - start;
  // A tab can remember a newer location than the shared bookmark.
  if (!file.passages[localIndex]) return;
  const root = el("reading");
  el("opening").hidden = true;
  root.hidden = false;
  root.inert = true;
  root.classList.toggle("with-pdf", matchMedia("(min-width: 921px)").matches && file.passages.some(part => part.page !== undefined));
  view.build(file);
  for (const {index, text, skipped} of saved.rows) {
    if (index < start) continue;
    const i = index - start;
    const part = file.passages[i];
    if (!part) break;
    if (text && part.input && preservesLayout(part.input, text, part.layout)) {
      view.update(i, text, skipped ? "skipped" : "done", saved.book?.target ?? "");
    }
  }
  const row = view.rows[localIndex];
  row.dataset.bookmark = String(index);
  if (position && !position.top) spot.place(position, row);
  performance.mark("folio.reader.preview");
}

/** Restore using the actual parser and check markup before showing a saved result. */
export async function restoreLines(saved: SavedBook, doc: ReadingFile, view: ReadingPassages,
  completed: Map<number,string>, originals: Map<number,string>, signal: AbortSignal) {
  const target = saved.book?.target;
  let at = performance.now();
  for (const item of saved.rows) {
    const { index, text, initial, skipped } = item;
    const part = doc.passages[index];
    if (!part?.input || !text?.trim() || !preservesLayout(part.input, text, part.layout)) continue;
    completed.set(index, text);
    view.update(index, text, skipped ? "skipped" : "done", target ?? "");
    if (initial && preservesLayout(part.input, initial, part.layout)) {
      originals.set(index, initial);
      view.rows[index].toggleAttribute("data-edited", true);
    }
    if (completed.size % 32 === 0 && performance.now() - at > 6) {
      await yieldToBrowser();
      signal.throwIfAborted();
      at = performance.now();
    }
  }
  performance.mark("folio.reader.restored");
}
