import type { PageBlock } from "./batches.js";

type Edge = { element: Element; view: Window; top: number; bottom: number };
type Edges = Map<Element, Edge | undefined>;

function parent(element: Element): Element | undefined {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root.nodeType === 11 ? (root as ShadowRoot).host : undefined;
}

/** A detached frame or an unscrolled column needs no adjustment. Share
 * ancestor checks within this layout read, never across user scrolls. */
function edge(row: HTMLElement, edges: Edges): Edge | undefined {
  const doc = row.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  const path: Element[] = [];
  let scope: Edge | undefined;
  for (let el = parent(row); el; el = parent(el)) {
    if (edges.has(el)) { scope = edges.get(el); break; }
    path.push(el);
    if (el === doc.scrollingElement) {
      if (view.scrollY > 0) scope = { element: el, view, top: 0, bottom: view.innerHeight };
      break;
    }
    if (el.scrollTop <= 0) continue;
    const top = el.getBoundingClientRect().top + el.clientTop;
    const bottom = Math.min(view.innerHeight, top + el.clientHeight);
    if (bottom > 0 && top < view.innerHeight) scope = { element: el, view, top: Math.max(0, top), bottom };
    break;
  }
  for (const el of path) edges.set(el, scope);
  return scope;
}

// The visible top can be below a site's sticky header. Probe only the
// article column, so a toolbar in an unrelated sidebar cannot move the page.
function readableTop(scope: Edge, row: HTMLElement, rect: DOMRect) {
  const doc = row.ownerDocument;
  const x = (Math.max(0, rect.left) + Math.min(scope.view.innerWidth, rect.right)) / 2;
  let top = scope.top;
  for (let el = doc.elementFromPoint?.(x, top + 1); el && el !== scope.element; el = el.parentElement) {
    if (el === row || el.contains(row)) break;
    const position = scope.view.getComputedStyle(el).position;
    if (position !== "fixed" && position !== "sticky") continue;
    const box = el.getBoundingClientRect();
    // Ignore floating panels and full-screen overlays.
    if (box.top <= scope.top + 1 && box.bottom < scope.top + (scope.bottom - scope.top) / 3) {
      top = Math.max(top, box.bottom);
    }
  }
  return top;
}

/** Save the first readable row of every affected scrollport. For a live
 * update, only writes above the reader can displace that row. */
export function holdPosition(rows: Iterable<PageBlock>, changes?: Iterable<PageBlock>) {
  const edges: Edges = new Map();
  const moved = new Set<Edge>();
  const measured = new Set<Edge>();
  const changed = new Set<PageBlock>();
  if (changes) {
    for (const block of changes) {
      changed.add(block);
      const scope = edge(block.element, edges);
      if (!scope || moved.has(scope)) continue;
      const box = block.element.getBoundingClientRect();
      if (box.top >= scope.top + (scope.bottom - scope.top) / 3) continue;
      if (!measured.has(scope)) {
        scope.top = readableTop(scope, block.element, box);
        measured.add(scope);
      }
      if (box.top < scope.top) moved.add(scope);
    }
    if (!moved.size) return;
  }
  const marks = new Map<Edge, { row: HTMLElement; y: number; rank: number }>();
  for (const block of rows) {
    const { element: row, status } = block;
    if (status === "superseded") continue;
    const scope = edge(row, edges);
    if (!scope || (changes && !moved.has(scope))) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0 || rect.top >= scope.bottom || rect.bottom <= scope.top) continue;
    if (!measured.has(scope)) {
      scope.top = readableTop(scope, row, rect);
      measured.add(scope);
      if (rect.bottom <= scope.top) continue;
    }
    // A provisional translation can extend an otherwise offscreen paragraph.
    // When only its last line remains, keep the next passage still as tokens
    // arrive. A longer visible passage (or the only one) stays anchored itself.
    let minimum = 20;
    if (rect.top < scope.top && block.output && changed.has(block)) {
      const leading = parseFloat(scope.view.getComputedStyle(block.output).lineHeight);
      if (leading > 0) minimum = Math.max(minimum, leading * 1.5);
    }
    const readable = rect.top >= scope.top - 1 || rect.bottom - scope.top >= minimum;
    const rank = readable ? 0 : changed.has(block) ? 1 : 2;
    const saved = marks.get(scope);
    if (!saved || rank < saved.rank || (rank === saved.rank && rect.top < saved.y)) {
      marks.set(scope, { row, y: rect.top, rank });
    }
  }
  if (!marks.size) return;
  // Read the residual movement after native scroll anchoring. A browser
  // that already compensated gets no programmatic scroll.
  return () => {
    for (const [{ element, view }, { row, y }] of marks) {
      if (!row.isConnected || !element.isConnected) continue;
      const delta = row.getBoundingClientRect().top - y;
      if (Math.abs(delta) < 1) continue;
      const scroller = element === row.ownerDocument.scrollingElement ? view : element;
      scroller.scrollBy({ top: delta, behavior: "instant" });
    }
  };
}
