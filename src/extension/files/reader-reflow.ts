import { required } from "../ui.js";
import type { ReadingPassages } from "./reader-passages.js";

interface Anchor {
  node: HTMLElement;
  gap: number;
  fraction: number;
}

/** Window sizing runs after the CSS has already wrapped the old page. Keep a
 * reference to the last visible line or editor, never to a document height. */
export function readerReflow(view: ReadingPassages, inset: () => number) {
  const main = required("reading");
  const column = main.querySelector(".reading-column")!;
  const find = required("find-bar");
  const editor = required<HTMLDialogElement>("editor");
  let width = innerWidth;
  let last: Anchor | undefined;
  let revision = 0;
  let frame = 0;

  function capture(): Anchor | undefined {
    if (main.hidden || !view.rows.length || (scrollY <= 1 && !editor.open)) return;
    const top = inset();
    const visible = (box: DOMRect) => box.bottom > top && box.top < innerHeight;
    const active = editor.open ? editor : find.hidden ? null : main.querySelector<HTMLElement>("[data-match]");
    if (active) {
      const box = active.getBoundingClientRect();
      if (visible(box)) return { node: active, gap: box.top - top, fraction: 0 };
    }
    if (scrollY <= 1) return;
    const bounds = column.getBoundingClientRect();
    const row = document.elementFromPoint(bounds.left + bounds.width / 2, top + 1)
      ?.closest<HTMLElement>("#passages section[data-index]") ?? [...view.visible].sort((a,b) => a-b)
        .map(i => view.rows[i]).find(el => el && visible(el.getBoundingClientRect()));
    if (!row) return;
    const box = row.getBoundingClientRect();
    // If the first paragraph runs off the top, retain the relative position
    // inside it. The same paragraph can take five times as many lines on a phone.
    return {node: row, gap: Math.max(0, box.top - top),
      fraction: Math.min(1, Math.max(0, (top - box.top) / Math.max(1, box.height)))};
  }
  function remember() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (width === innerWidth) last = capture();
    });
  }
  function place(anchor?: Anchor) {
    const ticket = ++revision;
    last = anchor;
    if (!anchor) return;
    const {node, gap, fraction} = anchor;
    let position: number | undefined;
    function settle() {
      if (!node.isConnected || revision !== ticket ||
          (position !== undefined && Math.abs(scrollY - position) > 1)) return false;
      const box = node.getBoundingClientRect();
      if (!box.height) return false;
      const top = inset();
      const desired = node === editor ? Math.max(top, Math.min(top + gap, innerHeight - box.height - 14))
        : top + gap - fraction * box.height;
      const delta = box.top - desired;
      if (Math.abs(delta) > .5) window.scrollBy(0, delta);
      position = scrollY;
      return true;
    }
    // Only a lazily rendered group can still change size in the next frame.
    if (settle() && node.closest(".passage-group")) requestAnimationFrame(() => {
      if (settle()) requestAnimationFrame(settle);
    });
  }
  const interrupt = () => { revision++; };
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    window.addEventListener(type, interrupt, {passive: true, capture: true});
  }
  window.addEventListener("scroll", remember, {passive:true});
  editor.addEventListener("focusin", remember);
  editor.addEventListener("close", remember);
  window.addEventListener("resize", () => {
    if (innerWidth === width) return;
    width = innerWidth;
    if (main.hidden || main.inert) return;
    if (last?.node.isConnected && (last.node !== editor || editor.open)) place(last);
    else if (editor.open) place({node:editor,gap:0,fraction:0});
    remember();
  });
  return (change: () => void) => {
    const anchor = width === innerWidth ? capture() : last;
    change();
    place(anchor);
  };
}
