import { formulas } from "./pdf-figures.js";
import type { Passage, ReadingFile } from "./document.js";
import type { ReadingPassages } from "./reader-passages.js";
import { required as el } from "../ui.js";

function distance(part: Passage, x: number, y: number) {
  return Math.min(...(part.boxes ?? []).map(([a,b,c,d]) =>
    Math.hypot(Math.max(0, a - x, x - c), Math.max(0, b - y, y - d))));
}

/** One visible canvas. A late paint from a previous page never replaces it. */
export function readerPdf(view: ReadingPassages, reveal: (row: HTMLElement) => void, pin: (apply: () => void) => void,
  onShow: () => void) {
  const main = el("reading");
  const pane = el("pdf-pane");
  const scroll = el("pdf-scroll");
  const sheet = el("pdf-paper");
  const toggle = el("original");
  const zoom = el("zoom-page");
  const number = el<HTMLInputElement>("page-number");
  const prev = el<HTMLButtonElement>("prev-page");
  const next = el<HTMLButtonElement>("next-page");
  const wide = matchMedia("(min-width: 921px)");
  let doc: ReadingFile | undefined;
  let release: (() => void) | undefined;
  let task: AbortController | undefined;
  let page = -1, selected = -1;
  let enlarged = false;
  let request = 0;
  let manual = false;
  let showOnWideScreen = true;

  function fit() {
    const size = doc?.pdf?.pages[page];
    if (!size || pane.hidden) return;
    const width = enlarged ? scroll.clientWidth * 1.45 :
      Math.min(scroll.clientWidth - 16, (scroll.clientHeight - 16) * size.width / size.height);
    sheet.style.width = Math.max(1, width) + "px";
    sheet.style.aspectRatio = `${size.width} / ${size.height}`;
  }
  new ResizeObserver(fit).observe(scroll);

  function mark() {
    for (const el of sheet.querySelectorAll("i")) el.remove();
    const part = doc?.passages[selected];
    if (!part || part.page !== page || !sheet.querySelector("canvas")) return;
    for (const [x,y,r,b] of part.boxes ?? []) {
      const overlay = document.createElement("i");
      Object.assign(overlay.style, {left: x * 100 + "%", top: y * 100 + "%",
        width: (r - x) * 100 + "%", height: (b - y) * 100 + "%"});
      sheet.append(overlay);
    }
    const focus = sheet.querySelector("i");
    if (focus && enlarged) {
      scroll.scrollTop = focus.offsetTop - 20;
      scroll.scrollLeft = focus.offsetLeft - 20;
    }
  }

  async function draw(index: number) {
    const pdf = doc?.pdf;
    if (!pdf || pane.hidden || !pdf.pages[index]) return;
    if (index === page) { mark(); return; }
    task?.abort();
    const controller = task = new AbortController();
    page = index;
    if (document.activeElement !== number) number.value = String(page + 1);
    prev.disabled = !page;
    next.disabled = page === pdf.pages.length - 1;
    sheet.setAttribute("aria-busy","true");
    sheet.replaceChildren();
    el("pdf-error").textContent = "";
    fit();
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", `原版第 ${page + 1} 页`);
    try {
      await pdf.draw(index, canvas, 1800, controller.signal);
      if (controller.signal.aborted) return;
      sheet.replaceChildren(canvas);
      mark();
    } catch {
      if (!controller.signal.aborted) el("pdf-error").textContent = "无法显示原页";
    } finally {
      if (controller === task) sheet.removeAttribute("aria-busy");
    }
  }

  function select(index: number, move = false) {
    const part = doc?.passages[index];
    if (!part || part.page === undefined || pane.hidden) return;
    if (selected !== index) view.rows[selected]?.removeAttribute("data-linked");
    selected = index;
    view.rows[index].setAttribute("data-linked", "");
    void draw(part.page);
    if (move) {
      manual = true;
      reveal(view.rows[index]);
    }
  }
  function align() {
    request = 0;
    if (manual || !doc || pane.hidden) return;
    const top = wide.matches ? pane.getBoundingClientRect().top : pane.getBoundingClientRect().bottom;
    // At the start, the second physical page can already be visible in a
    // short document. Keep the cover (even if it is an image-only page).
    if (window.scrollY < 2) {
      if (doc.passages[0].page === 0 && selected !== 0) select(0);
      else if (page !== 0) void draw(0);
      return;
    }
    const line = top + (innerHeight - top) * .26;
    let best = -1, score = Infinity;
    for (const i of view.visible) {
      const rect = view.rows[i].getBoundingClientRect();
      if (rect.bottom <= top || rect.top >= innerHeight) continue;
      const delta = Math.max(0, rect.top-line, line-rect.bottom);
      if (delta < score) { score = delta; best = i; }
    }
    if (best >= 0 && best !== selected) select(best);
  }
  function schedule() {
    if (doc && !pane.hidden && !request && !manual) request = requestAnimationFrame(align);
  }
  view.onVisibility(schedule);
  window.addEventListener("scroll", schedule, {passive: true});
  function resume() { manual = false; schedule(); }
  for (const type of ["wheel", "touchstart", "pointerdown"]) {
    window.addEventListener(type, event => {
      if (!pane.contains(event.target as Node)) resume();
    }, {passive: true});
  }
  window.addEventListener("keydown", event => {
    if (["PageDown","PageUp","End","Home","ArrowDown","ArrowUp","Enter"].includes(event.key) && event.target !== number) resume();
  });
  el("passages").addEventListener("click", event => {
    const row = (event.target as Element).closest<HTMLElement>("section[data-index]");
    if (doc && row && !pane.hidden) { manual = true; select(Number(row.dataset.index)); }
  });
  sheet.onclick = event => {
    if (!doc || task?.signal.aborted) return;
    const rect = sheet.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
    let best = -1, score = Infinity;
    for (const [i,part] of doc.passages.entries()) {
      if (part.page !== page) continue;
      const delta = distance(part,x,y);
      if (delta < score) { score = delta; best = i; }
    }
    if (best >= 0) select(best,true);
  };
  function turn(index: number) {
    if (!doc?.pdf) return;
    const target = Math.max(0, Math.min(doc.pdf.pages.length - 1, index));
    manual = true;
    const i = doc.passages.findIndex(part => part.page === target);
    if (i >= 0) select(i,true);
    else void draw(target); // A picture-only page is still readable.
    number.value = String(target + 1);
  }
  prev.onclick = () => turn(page - 1);
  next.onclick = () => turn(page + 1);
  number.onfocus = () => number.select();
  number.onchange = () => turn(/^[0-9]+$/u.test(number.value) ? Number(number.value) - 1 : page);
  number.onkeydown = e => { if (e.key === "Enter") number.blur(); };
  zoom.onclick = () => {
    enlarged = !enlarged;
    zoom.setAttribute("aria-pressed", String(enlarged));
    zoom.setAttribute("aria-label", zoom.title = enlarged ? "适应页面" : "放大原页");
    fit();
    mark();
  };
  function show(visible: boolean, bookmark?: number) {
    toggle.setAttribute("aria-pressed", String(visible));
    main.classList.toggle("with-pdf", visible);
    pane.hidden = !visible;
    if (visible) {
      onShow();
      fit();
      if (bookmark !== undefined && doc?.passages[bookmark]?.page !== undefined) select(bookmark);
      else void draw(page < 0 ? 0 : page);
      resume();
    }
  }
  toggle.onclick = () => pin(() => {
    showOnWideScreen = Boolean(pane.hidden);
    show(showOnWideScreen);
  });
  wide.addEventListener("change", () => {
    if (doc) pin(() => show(wide.matches && showOnWideScreen));
  });
  function close() {
    task?.abort();
    release?.();
    release = undefined;
    doc?.pdf?.close();
    view.rows[selected]?.removeAttribute("data-linked");
    selected = page = -1;
    doc = undefined;
    showOnWideScreen = true;
    sheet.replaceChildren();
    show(false);
    toggle.hidden = true;
  }
  function open(file: ReadingFile, bookmark?: number) {
    if (!file.pdf) return;
    release?.();
    release = formulas(file, view.rows, n => page === n ? sheet.querySelector("canvas") : null);
    if (doc === file) {
      if (selected >= 0) view.rows[selected]?.setAttribute("data-linked","");
      schedule();
      return;
    }
    doc = file;
    enlarged = false;
    zoom.setAttribute("aria-pressed","false");
    zoom.setAttribute("aria-label", zoom.title = "放大原页");
    el("page-total").textContent = "/ " + file.pdf.pages.length;
    toggle.hidden = false;
    show(wide.matches, bookmark);
  }
  function focus(row: HTMLElement) {
    if (!doc || pane.hidden) return;
    manual = true;
    select(Number(row.dataset.index));
  }
  function hide() {
    if (!doc) return;
    // Resizing must not bring the linked PDF back on top of a chosen text comparison.
    showOnWideScreen = false;
    if (!pane.hidden) show(false);
  }
  return { open, close, focus, hide };
}
