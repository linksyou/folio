import type { ReadingPassages } from "./reader-passages.js";
import { required as el } from "../ui.js";

const modes = ["source-only", "bilingual", "translation-only"] as const;
type Mode = typeof modes[number];
type Arrange = (change: () => void) => void;

/** These are local views of one document. A change never opens a reading session,
 * replaces a passage or carries proofreading mode over to another document. */
export function readerDisplay(view: ReadingPassages, pin: Arrange, refresh: () => void, hidePdf: () => void) {
  const main = el("reading");
  const tabs = el("read-modes");
  const buttons = modes.map(id => el<HTMLButtonElement>(id));
  const compact = el<HTMLSelectElement>("compact-mode");
  const columns = el<HTMLButtonElement>("columns");
  const wide = matchMedia("(min-width: 921px)");
  const edit = el<HTMLTextAreaElement>("edit-text");
  let mode: Mode = "bilingual";
  let split = false;
  let peeking = false;
  const current = () => peeking ? "source-only" : mode;

  function reset() {
    mode = "bilingual";
    peeking = split = false;
  }

  function render(translated: boolean, captions: boolean) {
    const active = current();
    const canSplit = wide.matches && !captions && translated;
    const divided = canSplit && split && active === "bilingual" && !main.classList.contains("with-pdf");
    main.classList.toggle("columns", divided);
    main.classList.toggle("only-source", active === "source-only");
    main.classList.toggle("only-translation", active === "translation-only");
    columns.hidden = !canSplit;
    columns.setAttribute("aria-pressed", String(divided));
    columns.setAttribute("aria-label", columns.title = divided ? "改为上下排列" : "左右对照");
    tabs.hidden = compact.hidden = !translated;
    if (compact.value !== active) compact.value = active;
    if (tabs.dataset.mode === active) return;
    tabs.dataset.mode = active;
    tabs.style.setProperty("--choice", String(modes.indexOf(active)));
    for (const button of buttons) button.setAttribute("aria-pressed", String(active === button.id));
  }

  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  // Only animate the visible text in a deliberate layout change. The caret,
  // sticky toolbar and scroll anchor are already at their final position.
  function switchLayout(change: () => void) {
    const before = main.classList.contains("columns");
    pin(change);
    if (!motion.matches || before === main.classList.contains("columns")) return;
    for (const index of view.visible) {
      const output = view.outputs[index];
      if (!output || view.rows[index].contains(edit)) continue;
      for (const player of output.getAnimations()) {
        if (player.id === "folio-layout") player.cancel();
      }
      output.animate([
        { opacity: .76, transform: `translateX(${before ? 7 : -7}px)` },
        { opacity: 1, transform: "none" },
      ], { id:"folio-layout", duration: 168, easing: "cubic-bezier(.21,.72,.25,1)" });
    }
  }

  function choose(next: Mode) {
    if (mode === next && !peeking) return;
    switchLayout(() => {
      peeking = false;
      mode = next;
      refresh();
    });
  }

  for (const [i, button] of buttons.entries()) {
    button.onclick = () => choose(modes[i]);
    button.onkeydown = event => {
      if (event.isComposing || event.metaKey || event.altKey || event.ctrlKey) return;
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      const index = (i + step + modes.length) % modes.length;
      buttons[index].focus({preventScroll: true});
      choose(modes[index]);
    };
  }
  compact.onchange = () => choose(modes[compact.selectedIndex]);
  // Keep an active caret when the user clicks the layout switch. Keyboard
  // navigation still moves focus to the switch until the user leaves it.
  columns.onmousedown = event => {
    if (event.button === 0 && document.activeElement === edit) event.preventDefault();
  };
  columns.onclick = () => switchLayout(() => {
    split = !main.classList.contains("columns");
    peeking = false;
    mode = "bilingual";
    if (split) hidePdf();
    refresh();
  });
  wide.addEventListener("change", () => pin(refresh));

  function peek(next: boolean) {
    if (next === peeking) return;
    pin(() => { peeking = next; refresh(); });
  }
  document.addEventListener("keydown", event => {
    if (tabs.hidden || event.defaultPrevented || event.isComposing || event.repeat ||
        event.altKey || event.metaKey || event.ctrlKey || event.key.toLowerCase() !== "o" ||
        (event.target as Element).closest?.("input, textarea, select, [contenteditable]") ||
        document.querySelector("dialog[open], :popover-open, details[open]")) return;
    if (mode !== "source-only") peek(true);
  });
  document.addEventListener("keyup", event => { if (event.key.toLowerCase() === "o") peek(false); });
  window.addEventListener("blur", () => peek(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) peek(false); });

  return {
    render, reset,
    showPdf() {
      split = false;
      main.classList.remove("columns");
      columns.setAttribute("aria-pressed", "false");
      columns.setAttribute("aria-label", columns.title = "左右对照");
    },
    // Holding O is a temporary peek. It must not change a pending download.
    get bilingual() { return mode !== "translation-only"; },
    get sourceOnly() { return current() === "source-only"; },
  };
}
