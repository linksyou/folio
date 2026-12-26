import { readerReflow } from "./reader-reflow.js";
import { required } from "../ui.js";
import type { ReadingPassages } from "./reader-passages.js";

export function readerNavigation(view: ReadingPassages) {
  const main = required("reading");
  const tools = required("reader-tools");
  const media = required("local-media");
  const compact = matchMedia("(max-width: 920px)");
  const paper = required("pdf-pane");
  const follow = required("follow");
  const find = required("find-bar");
  const editor = required<HTMLDialogElement>("editor");
  const observer = new ResizeObserver(() => {
    document.documentElement.style.setProperty("--tools", tools.offsetHeight + "px");
    document.documentElement.style.setProperty("--media", (paper.hidden ? media.offsetHeight : compact.matches ? paper.offsetHeight : 0) + "px");
  });
  observer.observe(tools);
  observer.observe(media);
  observer.observe(paper);

  // Use the sticky header's actual height, including wrapping and Find.
  function inset() {
    if (getComputedStyle(tools).position !== "sticky") return 14;
    const panel = paper.hidden ? media : paper;
    return tools.offsetHeight + (compact.matches && !panel.hidden && getComputedStyle(panel).position === "sticky" ? panel.offsetHeight : 0) + 14;
  }
  function pin<T>(change: () => T, writing?: number): T {
    // A later passage cannot push any visible row down. Avoid forcing a
    // layout on every token of an offscreen translation.
    if (writing !== undefined && ![...view.visible].some(index => index > writing)) return change();
    if (window.scrollY <= tools.offsetHeight) return change();
    const top = inset();
    let anchor: HTMLElement | undefined;
    let before = 0;
    for (const index of [...view.visible].sort((a, b) => a - b)) {
      const row = view.rows[index];
      const box = row.getBoundingClientRect();
      if (box.bottom <= top || box.top >= innerHeight) continue;
      const changing = index === writing || (writing === undefined && row.dataset.state === "preview");
      if (changing && box.top < top && box.bottom - top < 1.5 * parseFloat(getComputedStyle(row).lineHeight)) continue;
      if (writing !== undefined && index <= writing) break;
      anchor = row;
      before = box.top;
      break;
    }
    const result = change();
    if (anchor?.isConnected) {
      // WebKit truncates fractional scroll offsets, accumulating drift over
      // many lines. Use the nearest pixel, after any native adjustment.
      const delta = Math.round(anchor.getBoundingClientRect().top - before);
      if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    }
    return result;
  }
  const arrange = readerReflow(view, inset);
  function reveal(row: HTMLElement, onlyIfOutside = false, match?: Range) {
    const top = inset();
    // Lay out the group before reading a range inside content-visibility:auto.
    const bounds = row.getBoundingClientRect();
    const box = match && bounds.height > innerHeight - top - 16 ? match.getBoundingClientRect() : bounds;
    if (onlyIfOutside && box.top >= top && box.bottom <= innerHeight - 16) return;
    const space = Math.max(0, innerHeight - top - box.height);
    window.scrollBy(0, box.top - top - space * .33);
  }

  let following = true;
  let active: number[] = [];
  function align() {
    if (!following || !find.hidden || editor.open || !active.length || document.fullscreenElement) return;
    const row = view.rows[active[0]];
    if (row) reveal(row, true);
  }
  function setFollowing(value: boolean) {
    following = value;
    follow.setAttribute("aria-pressed", String(value));
    if (value) align();
  }
  function highlight(ids: number[]) {
    for (const i of active) view.rows[i]?.removeAttribute("aria-current");
    for (const i of ids) view.rows[i]?.setAttribute("aria-current", "true");
    active = ids;
    align();
  }
  follow.onclick = () => setFollowing(!following);
  editor.addEventListener("close", align);
  document.addEventListener("fullscreenchange", align);
  function manualScroll() {
    if (following && !media.hidden && !editor.open) setFollowing(false);
  }
  main.addEventListener("wheel", manualScroll, { passive: true });
  main.addEventListener("touchmove", manualScroll, { passive: true });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.target instanceof HTMLInputElement) return;
    if (["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp"].includes(event.key)) manualScroll();
  });
  function jump(indices: Iterable<number>, last?: number) {
    const ordered = [...indices].sort((a,b) => a - b);
    if (!ordered.length) return;
    const i = ordered.find(i => i > (last ?? -1)) ?? ordered[0];
    manualScroll();
    reveal(view.rows[i]);
    return i;
  }
  return { inset, pin, arrange, reveal, jump, highlight, setFollowing, align };
}
