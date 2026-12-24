import type { PageBlock } from "./batches.js";

type Edge = { element: Element; view: Window; top: number; bottom: number };
type Mark = { row: HTMLElement; y: number };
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
  if (changes) {
    for (const { element } of changes) {
      const scope = edge(element, edges);
      if (scope && element.getBoundingClientRect().top < scope.top) moved.add(scope);
    }
    if (!moved.size) return;
  }
  const marks = new Map<Edge, Mark>();
  for (const { element: row, status } of rows) {
    if (status === "superseded") continue;
    const scope = edge(row, edges);
    if (!scope || (changes && !moved.has(scope))) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0 || rect.top >= scope.bottom || rect.bottom <= scope.top) continue;
    const saved = marks.get(scope);
    if (!saved || rect.top < saved.y) marks.set(scope, { row, y: rect.top });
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
