import { bookPreview } from "./book-preview.js";
import type { ReadingFile } from "./document.js";
import { savePosition, type Book, type Position } from "./shelf-store.js";
import type { ReadingPassages } from "./reader-passages.js";

const key = "folio.position";

/** Store a paragraph and its relative offset, never a scroll height. A different
 * window, font or language view will wrap the surrounding paragraphs differently. */
export function readerSpot(view: ReadingPassages, inset: () => number, current: () => Book | undefined,
  documentForPreview: () => ReadingFile | undefined, positionChanged: () => void) {
  history.scrollRestoration = "manual";
  let restoring = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  function position(): Position | undefined {
    if (scrollY <= 1) return {index:0, fraction:0, gap:0, top:true};
    const start = inset();
    // Prefer the rendered element. IntersectionObserver can be one frame late
    // after a long jump, and non-translatable rows may be figures.
    const column = document.querySelector(".reading-column")!.getBoundingClientRect();
    const row = document.elementFromPoint(column.left + column.width * .5, start + 1)
      ?.closest<HTMLElement>("#passages section[data-index]") ??
      [...view.visible].sort((a,b) => a-b).map(i => view.rows[i]).find(row => {
        const rect = row?.getBoundingClientRect();
        return rect && rect.bottom > start && rect.top < innerHeight;
      });
    if (!row) return;
    const {top, height} = row.getBoundingClientRect();
    const index = Number(row.dataset.index);
    return {index, fraction:Math.min(1,Math.max(0,(start-top)/Math.max(1,height))), gap:Math.max(0,top-start)};
  }
  function remember() {
    clearTimeout(timer);
    timer = undefined;
    const book = current();
    if (!book || restoring) return;
    const spot = position();
    if (!spot) return;
    const json = JSON.stringify({ id:book.id, spot });
    if (last === json) return;
    last = json;
    try { sessionStorage.setItem(key, json); } catch { /* Optional same-tab fallback. */ }
    const preview = spot.index > 2 ? bookPreview(documentForPreview(), spot.index) : undefined;
    // A full disk may still have room for just the position.
    void savePosition(book, spot, preview).then(positionChanged, () => {
      if (preview && last === json) void savePosition(book, spot).then(positionChanged, () => {});
    });
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    restoring = false;
    revision++;
    last = "";
    try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
  }
  function savedPosition(book?: Book): Position | undefined {
    let spot = book?.position;
    try {
      const local = JSON.parse(sessionStorage.getItem(key) ?? "null");
      if (book && local?.id === book.id) spot = local.spot;
    } catch { /* A cleared or invalid hint never prevents opening the book. */ }
    return spot;
  }
  function place(spot: Position, row: HTMLElement, rect = row.getBoundingClientRect()) {
    window.scrollBy(0, rect.top - inset() + spot.fraction * rect.height - spot.gap);
  }
  function resume(book?: Book) {
    const spot = savedPosition(book);
    reset();
    const row = spot && view.rows[spot.index];
    if (!spot || !row || spot.top) { window.scrollTo(0,0); return; }
    const token = revision;
    restoring = true;
    let alignedAt: number | undefined;
    function align() {
      if (!restoring || revision !== token || !spot || !row?.isConnected) return;
      const rect = row.getBoundingClientRect();
      // A browser find or an in-document jump may scroll without a wheel
      // or key event. Anchor corrections keep the old paragraph on screen.
      if (alignedAt !== undefined && Math.abs(scrollY - alignedAt) > 1 &&
          (rect.bottom <= inset() || rect.top >= innerHeight)) {
        restoring = false;
        scheduleSave();
        return;
      }
      place(spot, row, rect);
      alignedAt = scrollY;
    }
    align();
    // content-visibility adjusts nearby group heights after the initial jump.
    requestAnimationFrame(() => {
      align();
      requestAnimationFrame(() => {
        align();
        if (revision === token) restoring = false;
      });
    });
  }
  for (const type of ["wheel","touchstart","pointerdown","keydown"]) {
    window.addEventListener(type, () => { restoring = false; }, {passive:true});
  }
  function scheduleSave() {
    if (!current() || restoring) return;
    clearTimeout(timer);
    timer = setTimeout(remember, 220);
  }
  window.addEventListener("scroll", scheduleSave, {passive:true});
  document.addEventListener("visibilitychange", () => { if (document.hidden && timer) remember(); });
  window.addEventListener("pagehide", () => { if (timer) remember(); });
  return {resume, remember, reset, savedPosition, place};
}
