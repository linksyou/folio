import { authorYearList } from "../../shared/citations.js";
import { inlineOrder, validLayout, PROTECTED_TOKEN, type ProtectedText } from "../../shared/protected-text.js";

// A link target only ever comes from a live source node. No attributes, markup,
// credentials or event handlers are sent to the provider or taken from its reply.
interface Link { tag: "a"; href: string; newTab: boolean }
type Wrap = Link | { tag: "strong" | "em" | "sup" | "sub" };
interface Open { kind: "open"; wrap: Wrap }
interface Close { kind: "close" }
interface CitationPart { text: string; link?: Link }
interface Leaf {
  kind: "leaf";
  text: string;
  wrap?: Wrap;
  tag?: "code" | "kbd" | "samp" | "math";
  math?: MathTree;
  citation?: { tag: "sup" | "cite"; parts: CitationPart[] };
}
type Entry = Open | Close | Leaf;
export interface InlinePlan {
  shell: Wrap[];
  markers: Record<string, Entry>;
  identifiers?: true;
}
/** A split spanning multiple chunks cannot be independently balanced. The
 * final DOM renderer still validates the entire passage in that case. */
export function inlineLayout(text: string, plan?: InlinePlan) {
  if (!plan) return;
  const layout = shape(plan, text.match(PROTECTED_TOKEN) ?? []);
  return validLayout(text, layout) ? layout : undefined;
}

function shape(plan: InlinePlan, tokens: string[]) {
  if (plan.identifiers && tokens.length > 1) return "c".repeat(tokens.length);
  return tokens.map(token => {
    const kind = plan.markers[token]?.kind;
    return kind === "open" ? "(" : kind === "close" ? ")" : ".";
  }).join("");
}

interface Reader {
  text(node: Node): string;
  protectedElement(element: Element): boolean;
}

export function linkFrom(el: Element): Link | undefined {
  const raw = el.getAttribute("href")?.trim();
  if (!raw || raw === "#" || el.matches("[onclick],[download],[role=button],[contenteditable],[tabindex]")) return;
  try {
    const url = new URL(raw, el.baseURI);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    return { tag: "a", href: url.href, newTab: el.getAttribute("target") === "_blank" };
  } catch { return; }
}

function wrapper(el: Element): Wrap | undefined {
  switch (el.localName) {
    case "a": return linkFrom(el);
    case "strong": case "b": return { tag: "strong" };
    case "em": case "i": return { tag: "em" };
    case "sub": case "sup": return { tag: el.localName };
  }
}

// MathML's presentation subset only. In particular there is no annotation-xml,
// URL, arbitrary namespace, style, HTML or SVG in the newly created tree.
type MathTree = string | { name: string; children: MathTree[] };
const mathTags = new Set("math mrow mi mn mo mtext mspace mfrac msqrt mroot mmultiscripts msub msup msubsup mover munder munderover mtable mtr mtd mfenced menclose mstyle mpadded".split(" "));
function readMath(node: Node, depth = 0): MathTree | undefined {
  if (depth > 32) return;
  if (node.nodeType === 3) return node.textContent ?? "";
  const name = (node as Element).localName;
  if (name === "semantics") {
    const child = (node as Element).firstElementChild;
    return child ? readMath(child, depth + 1) : undefined;
  }
  if (!mathTags.has(name)) return;
  return { name, children: [...node.childNodes].flatMap(child => readMath(child, depth + 1) ?? []) };
}

function literal(el: Element, text: string): Leaf {
  if (el.matches("code,kbd,samp")) return { kind: "leaf", tag: el.localName as "code" | "kbd" | "samp", text };
  const math = el.matches("math") ? el : el.querySelector("math");
  if (math || el.matches("[role=math]")) return { kind: "leaf", tag: "math", text, math: math && readMath(math) || undefined };
  return { kind: "leaf", text };
}

// Keep the original reference links together. Titles and prose in a
// <cite> still translate normally, as do unmarked author names in links.
function citation(element: Element, text: string, reader: Reader): Leaf | undefined {
  const tag = element.localName;
  if (tag !== "cite" && tag !== "sup" && tag !== "sub" && tag !== "a") return;
  if (!/\d/u.test(text)) return;
  // A numeric exponent or index has no translatable label. Strip a purely
  // typographic span, never a link or a nested interactive element.
  if ((tag === "sup" || tag === "sub") && /^[−+–-]?\d+(?:[.,]\d+)?$/u.test(text)
      && Array.from(element.children).every(child => child.matches("span,i,b,em,strong") && !child.childElementCount)) {
    return {kind:"leaf", wrap:{tag}, text};
  }
  if (tag === "sub") return;
  if (/[^\d\s()[\],.，、–—-]/u.test(text)) {
    const linked = (tag === "cite" && element.querySelector("a[href]")) || element.matches('a[role="doc-biblioref"]');
    const label = text.replace(/^\((.*)\)$/su, "$1").replace(/\s+\(([12]\d{3}[a-z]?)\)$/u, " $1");
    if (!linked || !authorYearList(label, true)) return;
  }
  if (tag === "a") {
    const wrap = linkFrom(element);
    if (wrap && !element.childElementCount) return { kind: "leaf", wrap, text };
    return;
  }
  const parts: CitationPart[] = [];
  for (const child of element.childNodes) {
    const value = reader.text(child);
    if (!value) continue;
    if (child.nodeType === 3) parts.push({ text: value });
    else {
      const anchor = child as Element;
      if (anchor.localName !== "a" || anchor.childElementCount) return;
      const link = linkFrom(anchor);
      if (!link) return;
      parts.push({ text: value, link });
    }
  }
  if (parts.map(part => part.text).join("") !== text) return;
  return { kind: "leaf", text, citation: { tag, parts } };
}

// A sentence can move an API name with its argument. Only independent
// identifiers qualify. Keep the order of equations, operators, citations,
// keyboard sequences, wrapped links and every mixed passage fixed.
function independentIdentifiers(plan: InlinePlan, text: string) {
  const entries = Object.values(plan.markers);
  if (entries.length < 2 || !entries.every(entry =>
    entry.kind === "leaf" && !entry.wrap && entry.tag === "code" &&
    /^[$_\p{ID_Start}][$_\p{ID_Continue}]*(?:\.[$_\p{ID_Start}][$_\p{ID_Continue}]*)*$/u.test(entry.text))) return false;
  const parts = text.split(PROTECTED_TOKEN);
  return parts.length === entries.length + 1 && parts.slice(1, -1).every(part => /\p{Letter}/u.test(part));
}

export function serializeInline(nodes: Node[], source: string, reader: Reader) {
  const plan: InlinePlan = { shell: [], markers: {} };
  const protectedText: ProtectedText[] = [];
  let sequence = 0;
  const marker = (entry: Entry) => {
    let token: string;
    do { token = `⟪FOLIO:${sequence++}⟫`; } while (source.includes(token));
    protectedText.push({ token, text: entry.kind === "leaf" ? entry.text : "" });
    plan.markers[token] = entry;
    return token;
  };
  function visit(node: Node, whole: boolean): string {
    if (node.nodeType !== 1) return reader.text(node);
    const element = node as Element;
    // A line break inside a paragraph is whitespace in the model input, not a
    // structure marker, so both lines translate as one run.
    if (element.localName === "br") return reader.text(element) || " ";
    const text = reader.text(element);
    if (!text) return "";
    if (reader.protectedElement(element)) return marker(literal(element, text));
    const reference = citation(element, text, reader);
    if (reference) return marker(reference);
    const style = text.trim() && wrapper(element);
    // A heading entirely wrapped by a link needs no extra model tokens.
    if (style && whole) plan.shell.push(style);
    // Do not spend two extra markers on a styled literal, e.g. italic
    // math or a link whose entire label consists of one code fragment.
    if (style && !whole) {
      const leaf = [...element.children].find(child => reader.protectedElement(child) && reader.text(child) === text);
      if (leaf) return marker({ ...literal(leaf, text), wrap: style });
    }
    const open = style && !whole ? marker({ kind: "open", wrap: style }) : "";
    const body = [...element.childNodes].map(child => visit(child, whole && element.childNodes.length === 1)).join("");
    return open ? open + body + marker({ kind: "close" }) : body;
  }
  const translationSource = nodes.map(node => visit(node, nodes.length === 1)).join("").replace(/\s+/gu, " ").trim();
  if (protectedText.length > 1 && independentIdentifiers(plan, translationSource)) plan.identifiers = true;
  return {
    ...(protectedText.length ? { translationSource, protectedText } : {}),
    ...(protectedText.length || plan.shell.length ? { inline: plan } : {}),
  };
}

function createWrap(doc: Document, wrap: Wrap) {
  if (wrap.tag !== "a") return doc.createElement(wrap.tag);
  const link = doc.createElement("a");
  link.href = wrap.href;
  if (wrap.newTab) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  return link;
}

function createMath(doc: Document, tree: MathTree): Node {
  if (typeof tree === "string") return doc.createTextNode(tree);
  const el = doc.createElementNS("http://www.w3.org/1998/Math/MathML", tree.name);
  for (const child of tree.children) el.append(createMath(doc, child));
  return el;
}

function createLeaf(doc: Document, leaf: Leaf) {
  if (leaf.citation) {
    const el = doc.createElement(leaf.citation.tag);
    for (const part of leaf.citation.parts) {
      if (part.link) {
        const link = createWrap(doc, part.link);
        link.textContent = part.text;
        el.append(link);
      } else el.append(part.text);
    }
    return el;
  }
  if (!leaf.tag) return doc.createTextNode(leaf.text);
  if (leaf.math) {
    const math = createMath(doc, leaf.math);
    if (math.textContent?.replace(/\s+/gu, "") === leaf.text.replace(/\s+/gu, "")) return math;
  }
  const el = doc.createElement(leaf.tag === "math" ? "span" : leaf.tag);
  if (leaf.tag === "math") el.setAttribute("role", "math");
  el.textContent = leaf.text;
  return el;
}

/** The original nesting is authoritative. Never attach a link to a different
 * span if a model reorders just one end of a marked pair. */
export function renderInline(doc: Document, plan: InlinePlan, text: string) {
  const fragment = doc.createDocumentFragment();
  const stack: (DocumentFragment | HTMLElement)[] = [fragment];
  const current = () => stack[stack.length - 1];
  const push = (wrap: Wrap) => {
    const el = createWrap(doc, wrap);
    current().append(el);
    stack.push(el);
  };
  for (const wrap of plan.shell) push(wrap);
  const order = Object.keys(plan.markers);
  const actual = (text.match(PROTECTED_TOKEN) ?? []).filter(token => plan.markers[token]);
  if (inlineOrder(order, shape(plan, order), actual) === undefined) return;
  let offset = 0;
  for (const match of text.matchAll(PROTECTED_TOKEN)) {
    const token = match[0];
    const marker = plan.markers[token];
    if (!marker) continue; // Literal, user-authored marker in the source.
    current().append(text.slice(offset, match.index));
    if (marker.kind === "open") push(marker.wrap);
    else if (marker.kind === "close") {
      if (stack.length <= plan.shell.length + 1 || !current().textContent?.trim()) return;
      stack.pop();
    } else {
      if (marker.wrap) push(marker.wrap);
      current().append(createLeaf(doc, marker));
      if (marker.wrap) stack.pop();
    }
    offset = match.index + token.length;
  }
  if (stack.length !== plan.shell.length + 1) return;
  current().append(text.slice(offset));
  return fragment;
}
