import type { Passage } from "./document.js";
import { mathPieces, mathNode, type Piece } from "./math-output.js";

interface Request { part: Passage; text: string }
type Paint = (markup: (string | undefined)[]) => void;
interface Comparison { formulas: string[]; paint: Paint }

function arrow(event: KeyboardEvent) {
  if (event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  const box = event.currentTarget as HTMLElement;
  const left = event.key === "ArrowLeft" ? -40 : event.key === "ArrowRight" ? 40 : 0;
  const top = event.key === "ArrowUp" ? -40 : event.key === "ArrowDown" ? 40 : 0;
  if ((!left || box.scrollWidth <= box.clientWidth) && (!top || box.scrollHeight <= box.clientHeight)) return;
  event.preventDefault();
  box.scrollBy(left,top);
}

/** The original text node stays intact for find, copy and editing. A slot
 * exposes it during search, or if any formula cannot be rendered. */
function show(node: HTMLElement, pieces: Piece[], results: (string | undefined)[], sizes: ResizeObserver) {
  const view = document.createElement("span");
  view.part.add("notation");
  let index = 0, displayed = false;
  for (const piece of pieces) {
    if (typeof piece === "string") {
      view.append(piece);
      continue;
    }
    const markup = results[index++];
    const math = markup ? mathNode(markup) : undefined;
    if (!math) {
      view.append(piece.tex);
      continue;
    }
    displayed = true;
    const box = document.createElement("span");
    box.part.add("equation");
    box.append(math);
    view.append(box);
    sizes.observe(box);
  }
  if (!displayed) return;
  const raw = document.createElement("span");
  raw.part.add("literal");
  raw.append(document.createElement("slot"));
  const scope = node.shadowRoot ?? node.attachShadow({mode:"open"});
  scope.replaceChildren(view,raw);
}

/** One worker per active math document, loaded on first use. Queue only
 * nearby paragraphs and discard stale results on edit, stop or file swap. */
export function readerMath() {
  let worker: Worker | undefined;
  let active: Paint | undefined;
  let comparison: Comparison | undefined;
  let disabled = false;
  const pending = new Map<HTMLElement,Request>();
  const near = new Set<HTMLElement>();
  // Give only genuinely overflowing expressions a keyboard stop. Most
  // single symbols fit the line, even if a glyph overhangs a fraction.
  const sizes = new ResizeObserver(entries => {
    for (const {target: box} of entries) {
      if (!box.clientWidth || !box.clientHeight) continue;
      const math = box.firstElementChild!.getBoundingClientRect();
      const large = box.scrollWidth > box.clientWidth + 1 || math.height > box.clientHeight + 1;
      if (large === box.part.contains("scrollable")) continue;
      if (large) {
        box.part.add("scrollable");
        (box as HTMLElement).onkeydown = arrow;
        box.setAttribute("tabindex", "0");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", "可滚动公式");
      } else {
        box.part.remove("scrollable");
        (box as HTMLElement).onkeydown = null;
        for (const name of ["tabindex", "role", "aria-label"]) box.removeAttribute(name);
      }
    }
  });
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      if (entry.isIntersecting && pending.has(node)) near.add(node);
      else near.delete(node);
    }
    run();
  },{rootMargin:"300px"});

  function forget(node: HTMLElement) {
    pending.delete(node);
    near.delete(node);
    observer.unobserve(node);
  }
  function reset() {
    observer.disconnect();
    sizes.disconnect();
    pending.clear();
    near.clear();
    worker?.terminate();
    worker = active = comparison = undefined;
    disabled = false;
  }
  function fail() {
    reset();
    disabled = true;
  }
  function typeset(formulas: string[], block: boolean, paint: Paint) {
    active = paint;
    try {
      worker ??= new Worker(new URL("math-worker.js",location.href), {type:"module"});
      worker.onerror = () => { if (active === paint) fail(); };
      worker.onmessage = ({data}:MessageEvent<(string | undefined)[]>) => {
        if (active !== paint) return;
        active = undefined;
        paint(data);
        run();
      };
      worker.postMessage({formulas,block});
    } catch {
      fail();
    }
  }
  function run() {
    if (active || disabled) return;
    // A comparison uses the same worker. Paging quickly replaces the pending
    // pair and invalidates the previous paint, even if its reply is in flight.
    const pair = comparison;
    if (pair) return typeset(pair.formulas, false, data => {
      if (comparison !== pair) return;
      comparison = undefined;
      pair.paint(data);
    });
    const node = near.values().next().value;
    if (!node) return;
    const job = pending.get(node)!;
    const pieces = mathPieces(job.part,job.text);
    const formulas = pieces.flatMap(piece=>typeof piece === "string" ? [] : [piece.tex]);
    typeset(formulas, job.part.math === "block", data => {
      if (pending.get(node) !== job) return;
      forget(node);
      if (node.isConnected) show(node,pieces,data,sizes);
    });
  }
  function compare(pair?: Comparison) {
    comparison = disabled ? undefined : pair;
    run();
  }
  function update(node: HTMLElement, part: Passage, text?: string) {
    if (!part.math) return;
    if (node.shadowRoot) {
      for (const box of node.shadowRoot.querySelectorAll('[part~="equation"]')) sizes.unobserve(box);
      node.shadowRoot.replaceChildren(document.createElement("slot"));
    }
    if (disabled || text === undefined) return forget(node);
    pending.set(node,{part,text});
    observer.observe(node);
    run();
  }
  return { update, reset, compare };
}
