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

/** Save the first readable row of every affected scrollport. For a live
 * update, only writes above the reader can displace that row. */
export function holdPosition(rows: Iterable<PageBlock>, changes?: Iterable<PageBlock>) {
  const edges: Edges = new Map();
  const moved = new Set<Edge>();
  const changed = new Set<PageBlock>();
  if (changes) {
    for (const block of changes) {
      changed.add(block);
      const scope = edge(block.element, edges);
      if (scope && block.element.getBoundingClientRect().top < scope.top) moved.add(scope);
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
    // Anchor to the paragraph the reader is looking at: a row whose top is in
    // the viewport, or one that still shows about a line above the fold. A
    // small sliver left over from scrolling does not count, so a growing
    // paragraph above it cannot push the paragraph being read down. A changed
    // sliver is still preferred over an unchanged one.
    const visible = rect.bottom - scope.top;
    const inViewport = rect.top >= scope.top - 1 || visible >= 20;
    const rank = inViewport ? 0 : changed.has(block) ? 1 : 2;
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
