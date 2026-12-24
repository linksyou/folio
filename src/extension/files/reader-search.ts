import { required as node } from "../ui.js";
import type { ReadingPassages } from "./reader-passages.js";
import { MatchIndex, type MatchRow } from "./match-index.js";

/** Both counting and highlighting operate on the same visible string.
 * Advance through text nodes once, including matches that cross a link. */
function* matchRanges(node: HTMLElement, pattern: RegExp) {
  const walker = node.children.length ? document.createTreeWalker(node, NodeFilter.SHOW_TEXT) : undefined;
  let leaf = (walker ? walker.nextNode() : node.firstChild) as Text | null;
  let offset = 0;
  function seek(character: number) {
    while (leaf && character >= offset + leaf.length) {
      offset += leaf.length;
      leaf = walker ? walker.nextNode() as Text | null : null;
    }
    return leaf;
  }
  for (const hit of node.textContent!.matchAll(pattern)) {
    const start = seek(hit.index);
    if (!start) return;
    const range = new Range();
    range.setStart(start, hit.index - offset);
    const after = hit.index + hit[0].length;
    const last = seek(after - 1);
    if (!last) return;
    range.setEnd(last, after - offset);
    yield range;
  }
}

/** Count every occurrence without creating a Range for every word of a book.
 * Render highlights for the visible text and the selected match only. */
export function readerSearch(view: ReadingPassages, reveal: (row: HTMLElement, match?: Range) => void) {
  const open = node("find-open");
  const bar = node("find-bar");
  const input = node<HTMLInputElement>("find-text");
  const count = node("find-count");
  const prev = node<HTMLButtonElement>("find-prev");
  const next = node<HTMLButtonElement>("find-next");
  const main = node("reading");
  let matches: MatchIndex | undefined;
  const pending = new Set<number>();
  let current: MatchRow | undefined;
  let position = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pattern: RegExp | undefined;

  function texts(i: number) {
    const result = !main.classList.contains("only-source") && view.rows[i].dataset.state === "done" ? view.outputs[i] : undefined;
    const source = result && main.classList.contains("only-translation") ? undefined : view.sources[i];
    return [source, result];
  }

  function paint() {
    if (!pattern || !current || !matches || !CSS.highlights || typeof Highlight === "undefined") return;
    let active: Range | undefined;
    const selected = new Highlight();
    const others = new Highlight();
    const near = view.rows.length <= 160 ? view.rows.keys() : new Set([...view.visible, current.index]);
    for (const i of near) {
      const row = matches.row(i);
      if (!row) continue;
      let order = row.start;
      for (const el of texts(i)) {
        if (!el?.firstChild) continue;
        for (const range of matchRanges(el, pattern)) {
          if (order++ === position) {
            active = range;
            selected.add(range);
          } else others.add(range);
        }
      }
    }
    CSS.highlights.set("matches", others);
    CSS.highlights.set("found", selected);
    return active;
  }
  view.onVisibility(() => { if (view.rows.length > 160) paint(); });

  function reset() {
    if (current) view.rows[current.index]?.removeAttribute("data-match");
    current = undefined;
    CSS.highlights?.delete("found");
    CSS.highlights?.delete("matches");
  }
  function select(index: number, jump: boolean) {
    reset();
    position = index;
    const total = matches?.total ?? 0;
    prev.disabled = next.disabled = !total;
    const message = !pattern ? "" : total ? (index + 1) + " / " + total : "无匹配";
    if (count.textContent !== message) count.textContent = message;
    current = matches?.locate(index);
    if (!current) return;
    const element = view.rows[current.index];
    element.setAttribute("data-match", "");
    const range = paint();
    if (jump) reveal(element, range);
  }
  function retain() {
    const row = current && matches?.row(current.index);
    const offset = current ? position - current.start : 0;
    select(row ? row.start + Math.min(offset, row.count - 1) : 0, false);
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.size || !matches) return;
    matches.update(pending);
    pending.clear();
    retain();
  }
  function scan(jump = false) {
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
    if (bar.hidden) return;
    const query = input.value.trim();
    const term = query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu") : undefined;
    pattern = term;
    matches = term && new MatchIndex(view.rows.length, i => {
      const [source, result] = texts(i);
      return (source?.textContent?.match(term)?.length ?? 0) + (result?.textContent?.match(term)?.length ?? 0);
    });
    if (jump) select(0, true);
    else retain();
  }
  function step(delta: number) {
    if (timer) flush();
    const total = matches?.total ?? 0;
    if (total) select((position + total + delta) % total, true);
  }
  function toggle(show: boolean, focus = true) {
    view.searching(show);
    bar.hidden = !show;
    open.setAttribute("aria-expanded", String(show));
    if (!show) {
      clearTimeout(timer);
      timer = pattern = undefined;
      matches = undefined;
      pending.clear();
      input.value = count.textContent = "";
      reset();
      if (focus) open.focus({ preventScroll: true });
    } else {
      const menu = node<HTMLDetailsElement>("file-menu");
      menu.open = false;
      scan();
      input.focus({ preventScroll: true });
    }
  }
  open.onclick = () => toggle(!!bar.hidden);
  node("find-close").onclick = () => toggle(false);
  input.oninput = event => { if (!(event as InputEvent).isComposing) scan(true); };
  input.addEventListener("compositionend", () => scan(true));
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  document.addEventListener("keydown", event => {
    if (main.hidden || event.defaultPrevented || event.isComposing || event.altKey ||
        document.querySelector("dialog[open], :popover-open")) return;
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() !== "f" || event.shiftKey) return;
      event.preventDefault();
      toggle(true);
      input.select();
      return;
    }
    const field = (event.target as Element).closest?.("input, textarea, select, [contenteditable]");
    if (event.key === "/" && (!field || field.closest("dialog:not([open])"))) toggle(true);
    else if (event.key === "Escape" && !bar.hidden) toggle(false);
    else if (event.key === "Enter" && event.target === input) step(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
  });
  return {
    close: () => toggle(false, false),
    refresh: () => scan(),
    changed(index: number) {
      if (!matches) return;
      pending.add(index);
      timer ??= setTimeout(flush, 120);
    },
  };
}
