import { serializeInline, linkFrom, type InlinePlan } from "./inline.js";
import type { ProtectedText } from "../../shared/protected-text.js";
import { adjacentOriginal, createReader, normalize, type Reader,
  GENERATED_SELECTOR, NON_CONTENT_SELECTOR, PROTECTED_SELECTOR, SEMANTIC_SELECTOR } from "./source-reader.js";

const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6, [role~='heading']";
const MAIN_SELECTOR = "main, [role~='main']";
const CONTENT_ROOT_SELECTOR = `${MAIN_SELECTOR}, article`;
const INTERACTIVE_SELECTOR = "a, button, input, textarea, select, [tabindex], [contenteditable], [role~='button']";
// Prioritize only a substantial, dominant article. This never changes extraction
// scope: summaries, controls and other eligible ranges remain in document order.
const FOCUSED_ARTICLE_MIN_CHARACTERS = 400;
const FOCUSED_ARTICLE_CONTENT_RATIO = 4;

/** A contiguous run of original siblings, with generated translations ignored. */
export interface SourceRange {
  element: HTMLElement;
  nodes: Node[];
  source: string;
  /** Masked model input; protected values remain in this page's memory. */
  translationSource?: string;
  protectedText?: ProtectedText[];
  inline?: InlinePlan;
  before: Node | null;
  after: Node | null;
  /** A scheduling hint within the same viewport tier; lower values read first. */
  readingPriority?: number;
}

/**
 * Inline descendants remain original nodes. A nested block, break or omitted
 * sibling closes the current run, so text on opposite sides never shares an anchor.
 */
function directRanges(element: HTMLElement, reader: Reader): SourceRange[] {
  const ranges: SourceRange[] = [];
  // Most prose has one Text child. Reuse eligibility checks but skip the
  // inline-tree walk and serialization (including on retries with output).
  const first = element.firstChild;
  if (first && first.nodeType === first.TEXT_NODE && !adjacentOriginal(first, "nextSibling")) {
    const source = normalize(first.textContent ?? "");
    const nodes = [first];
    if (source && eligible(element, nodes, source, reader, true)) {
      ranges.push({ element, nodes, source, before: null, after: null });
    }
    return ranges;
  }
  let nodes: Node[] = [];
  const flush = () => {
    if (!nodes.length) return;
    while (nodes.length && !reader.inlineMath(nodes[0]) && !normalize(reader.text(nodes[0]))) nodes.shift();
    while (nodes.length && !reader.inlineMath(nodes[nodes.length - 1]) && !normalize(reader.text(nodes[nodes.length - 1]))) nodes.pop();
    const source = normalize(nodes.map((node) => reader.text(node)).join(""));
    if (source && eligible(element, nodes, source, reader)) {
      ranges.push({ element, nodes, source, ...serializeInline(nodes, source, reader),
        before: adjacentOriginal(nodes[0], "previousSibling"),
        after: adjacentOriginal(nodes[nodes.length - 1], "nextSibling"),
      });
    }
    nodes = [];
  };
  for (const child of element.childNodes) {
    if (child.nodeType === child.ELEMENT_NODE) {
      const inline = child as Element;
      if (inline.matches(GENERATED_SELECTOR)) continue;
      if (inline.matches(reader.omitted) || (!reader.inlineMath(inline) && !reader.visible(inline))
        || reader.boundary(inline) || reader.containsBoundary(inline)) {
        flush();
        continue;
      }
    } else if (child.nodeType !== child.TEXT_NODE && child.nodeType !== child.COMMENT_NODE) {
      flush();
      continue;
    }
    nodes.push(child);
  }
  flush();
  return ranges;
}

function eligible(element: HTMLElement, nodes: Node[], source: string, reader: Reader, plain = false): boolean {
  if (!reader.translatable(element) || element.matches(PROTECTED_SELECTOR)) return false;
  // Inline code stays attached to surrounding prose, but code-only ranges and
  // numeric/UI punctuation alone are not translation candidates.
  const prose = plain ? source : normalize(nodes.map((node) => reader.text(node, true)).join(""));
  if (!/\p{L}/u.test(prose)) return false;
  // Exclude identifiers alone, not the surrounding prose of a useful paragraph.
  if (/^(?:https?:\/\/|www\.)\S+$/iu.test(prose)
    || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(prose)) return false;
  // A reference page can use a code symbol as a plain title.
  // The first inline example identifies the symbol without a dictionary.
  if (element.matches("h1") && /^[\p{L}_$][\p{L}\p{N}_$.]*(?:\(\))?$/u.test(prose)) {
    const main = element.closest("article,main,[role=main]");
    const identifier = main?.querySelector("p code:not([data-folio] code), p kbd:not([data-folio] kbd)");
    if (identifier?.textContent?.trim() === prose) return false;
  }
  const links: Element[] = [];
  for (const node of nodes) {
    if (node.nodeType !== node.ELEMENT_NODE) continue;
    const child = node as Element;
    if (child.matches("a")) links.push(child);
    links.push(...child.querySelectorAll("a"));
  }
  const title = reader.layout?.titles && element.closest(reader.layout.titles);
  const heading = title || !!element.closest(HEADING_SELECTOR);
  const linkTexts = links.map((link) => normalize(reader.text(link))).filter(Boolean);
  const linkedText = element.closest("a") ? source : linkTexts.join("");
  const linkDensity = linkedText.replace(/\s+/g, "").length / source.replace(/\s+/g, "").length;
  // Apply the same menu check to p/li and generic blocks. A single linked title
  // is still useful article text, unlike a row of visible, nonempty navigation links.
  if (linkDensity >= 0.8 && !(heading && linkTexts.length <= 1)) return false;
  if (title || reader.layout && element.matches(reader.layout.roots)) return true;

  const letters = prose.match(/\p{L}/gu) ?? [];
  const words = prose.match(/\p{L}+/gu) ?? [];
  const inContent = !!element.closest(CONTENT_ROOT_SELECTOR);
  const bodyFallback = !reader.hasContentRoot();
  const interactive = !!element.closest(INTERACTIVE_SELECTOR);
  if (element.matches(SEMANTIC_SELECTOR)) {
    // Inside main/article a semantic element is a paragraph. Elsewhere (body
    // fallback, page headers) only substantial prose or a title counts; a bare
    // list item or table cell there is usually a menu entry or a label.
    return inContent || bodyFallback
      || (letters.length >= 4 && (element.matches(HEADING_SELECTOR) || reader.headingStyle(element)))
      || (prose.length >= 24 && letters.length >= 12);
  }
  // A styled inline wrapper may own a short run inside a semantic paragraph.
  if (element.parentElement?.closest(SEMANTIC_SELECTOR) || element.matches("figcaption, caption")) {
    return !interactive && letters.length >= 4;
  }
  if (!reader.boundary(element) || interactive) return false;
  if (prose.length >= 24 && letters.length >= 12) return true;

  const shortPhrase = letters.length >= 4 && (words.length >= 2 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(prose));
  // Short generic labels need an explicit content/title signal. This avoids
  // turning every unmarked toolbar label into a paragraph.
  return (letters.length >= 4 && reader.headingStyle(element))
    || (shortPhrase && inContent);
}

export function sameRange(left: SourceRange, right: SourceRange): boolean {
  return left.element === right.element && left.source === right.source
    && left.translationSource === right.translationSource
    && (left.inline === right.inline || JSON.stringify(left.inline) === JSON.stringify(right.inline))
    && (left.protectedText === right.protectedText || JSON.stringify(left.protectedText) === JSON.stringify(right.protectedText))
    && left.before === right.before && left.after === right.after
    && left.nodes.length === right.nodes.length
    && left.nodes.every((node, index) => node === right.nodes[index]);
}

/** Style reads may be shared only within a single, synchronous read phase. */
export type RangeReaders = Map<Document, Reader>;

/** Re-read this host only; node identity matters even when replacement text is identical. */
export function rangeStillMatches(range: SourceRange, readers?: RangeReaders): boolean {
  const { element } = range;
  if (!element.isConnected) return false;
  if (range.nodes.some((node) => node.parentNode !== element)) return false;
  // Reject a changed single text run before asking for computed styles.
  // Never accept on text alone: wrapping, visibility and links still matter.
  if (range.nodes.length === 1 && !range.translationSource) {
    let leaf = range.nodes[0];
    while (leaf.firstChild && leaf.firstChild === leaf.lastChild) leaf = leaf.firstChild;
    if (leaf.nodeType === 3 && normalize(leaf.textContent ?? "") !== range.source) return false;
  }
  const doc = element.ownerDocument;
  let reader = readers?.get(doc);
  if (!reader) {
    reader = createReader(doc);
    readers?.set(doc, reader);
  }
  return !element.closest(reader.excluded) && reader.visible(element) && directRanges(element, reader).some((current) => sameRange(range, current));
}

/** Re-read only known hosts after text edits; structural/scope edits use collectRanges. */
export function collectHostRanges(elements: Iterable<HTMLElement>): SourceRange[] {
  const hosts = [...elements];
  if (!hosts.length) return [];
  const reader = createReader(hosts[0].ownerDocument);
  return hosts.flatMap(element => element.isConnected && !element.closest(reader.excluded)
    && reader.visible(element) ? directRanges(element, reader) : []);
}

/** Only hide a complete safe run; independent blocks and interactive content stay visible. */
export function canHideRange(range: SourceRange, translation?: HTMLElement, readers?: RangeReaders): boolean {
  if (!rangeStillMatches(range, readers) || range.element.tagName === "LI"
    || range.element.closest(INTERACTIVE_SELECTOR)) return false;
  const selected = new Set(range.nodes);
  if (Array.from(range.element.childNodes).some((node) => {
    if (selected.has(node) || node.nodeType === node.COMMENT_NODE) return false;
    if (node.nodeType === node.TEXT_NODE) return !!normalize(node.textContent ?? "");
    return node.nodeType === node.ELEMENT_NODE && !(node as Element).matches(GENERATED_SELECTOR);
  })) return false;
  // The original remains available unless the translated subtree contains
  // an equivalent, usable native link for every interactive source node.
  const links = [...(translation?.querySelectorAll("a") ?? [])];
  for (const node of range.nodes) {
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    const controls = [...el.querySelectorAll(INTERACTIVE_SELECTOR)];
    if (el.matches(INTERACTIVE_SELECTOR)) controls.unshift(el);
    for (const control of controls) {
      if (control.localName !== "a") return false;
      const expected = linkFrom(control);
      const actual = links.shift();
      if (!expected || !actual?.textContent?.trim() || actual.href !== expected.href) return false;
    }
  }
  return links.length === 0;
}

function outermost(elements: HTMLElement[]): HTMLElement[] {
  const selected = new Set(elements);
  return elements.filter((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (selected.has(parent)) return false;
    }
    return true;
  });
}

/** Accept one explicit heading immediately before main/article, excluding site navigation. */
function precedingHeadings(root: HTMLElement, reader?: Reader): HTMLElement[] {
  let previous = root.previousElementSibling as HTMLElement | null;
  while (previous && reader && (!reader.visible(previous)
    || (previous.childElementCount === 0 && !normalize(previous.textContent ?? "")))) {
    previous = previous.previousElementSibling as HTMLElement | null;
  }
  if (!previous || previous.matches(`${NON_CONTENT_SELECTOR}, ${CONTENT_ROOT_SELECTOR}`)) return [];
  if (previous.matches(HEADING_SELECTOR)) return [previous];
  if (previous.querySelector("nav, [role~='navigation'], [role~='banner'], main, article")) return [];
  const headings = outermost(Array.from(previous.querySelectorAll<HTMLElement>(HEADING_SELECTOR)));
  if (headings.length !== 1) return [];
  const heading = headings[0];
  if (previous.tagName === "HEADER" && heading.querySelector("a")) return [];
  return [heading];
}

function articleHeadings(article: HTMLElement, main: HTMLElement, reader: Reader, ranges: SourceRange[]): HTMLElement[] {
  const headings: HTMLElement[] = [];
  let current = article;
  while (current !== main) {
    headings.push(...precedingHeadings(current, reader));
    const parent = current.parentElement;
    if (!parent || parent === main) break;
    // A neutral wrapper must not separate an article from its adjacent title.
    const siblings = Array.from(parent.children).filter((child) => child.contains(article)
      || ranges.some((range) => child.contains(range.element)));
    if (siblings.length !== 1 || ranges.some((range) => range.element === parent)) break;
    current = parent;
  }
  return headings;
}

/**
 * Some document viewers wrap an article in main together with file/navigation
 * headings. Give a dominant article an earlier turn within the same viewport,
 * without guessing whether its other text is a summary, metadata or discussion.
 */
function assignReadingPriorities(ranges: SourceRange[], roots: HTMLElement[], reader: Reader): void {
  for (const range of ranges) range.readingPriority = 1;
  for (const main of roots.filter((root) => root.matches(MAIN_SELECTOR))) {
    const articles = outermost(Array.from(main.querySelectorAll<HTMLElement>("article"))
      .filter((article) => reader.visible(article) && !article.closest(NON_CONTENT_SELECTOR)));
    if (articles.length !== 1) continue;
    const article = articles[0];
    const inside = ranges.filter((range) => article.contains(range.element));
    const outside = ranges.filter((range) => main.contains(range.element) && !article.contains(range.element));
    const articleCharacters = inside.reduce((sum, range) => sum + range.source.length, 0);
    const outsideCharacters = outside.reduce((sum, range) => sum + range.source.length, 0);
    if (articleCharacters < FOCUSED_ARTICLE_MIN_CHARACTERS
      || articleCharacters < outsideCharacters * FOCUSED_ARTICLE_CONTENT_RATIO) continue;
    const titles = articleHeadings(article, main, reader, ranges);
    for (const range of [...inside, ...outside]) {
      if (article.contains(range.element) || titles.some((title) => title.contains(range.element))) {
        range.readingPriority = 0;
      }
    }
  }
}

/** Return independent original node runs in document order, without changing the page. */
export function collectRanges(document: Document | ShadowRoot, selector?: string): SourceRange[] {
  const rootDocument = document.ownerDocument ?? document as Document;
  if (!rootDocument.body) return [];
  const reader = createReader(rootDocument);
  const mains = Array.from(document.querySelectorAll<HTMLElement>(MAIN_SELECTOR))
    .filter((element) => reader.visible(element) && !element.closest(NON_CONTENT_SELECTOR));
  const collect = (roots: HTMLElement[]): SourceRange[] => {
    const allowedHeaders = new Set(roots.map((root) => root.closest("header")));
    const ranges: SourceRange[] = [];
    const visit = (element: HTMLElement, root = false): void => {
      // Parent eligibility is known on descent. Only selected roots can
      // have unvisited ancestors (for example an article inside a dialog).
      if ((root ? element.closest(reader.excluded) : element.matches(reader.excluded)) || !reader.visible(element)) return;
      if (element.tagName === "HEADER" && !element.closest(CONTENT_ROOT_SELECTOR) && !allowedHeaders.has(element)) return;
      ranges.push(...directRanges(element, reader));
      for (const child of element.children) {
        // Atomic inline nodes were already included in their parent's range.
        if (reader.boundary(child) || reader.containsBoundary(child)) visit(child as HTMLElement);
      }
    };
    for (const root of roots) visit(root, true);
    return ranges;
  };
  if (selector) {
    try { return collect(outermost([...document.querySelectorAll<HTMLElement>(selector)])); }
    catch { return []; }
  }
  const landmarks = reader.layout ? outermost(Array.from(document.querySelectorAll<HTMLElement>(reader.layout.roots))
    .filter(root => reader.visible(root) && !root.closest(reader.excluded))) : [];
  let roots = landmarks.length ? landmarks : outermost(mains);
  let ranges = collect(roots);
  if (!ranges.length && landmarks.length) {
    roots = outermost(mains);
    ranges = collect(roots);
  }
  // A declared main/article is a scope hint, not proof that it contains text.
  // Check its own candidates before adjacent titles can mask an empty root.
  if (!ranges.length || (roots !== landmarks && ranges.every(range => range.source.length < 24))) {
    const articles = outermost(Array.from(document.querySelectorAll<HTMLElement>("article"))
      .filter((element) => reader.visible(element) && !element.closest(NON_CONTENT_SELECTOR)));
    const articleRanges = collect(articles);
    if (!ranges.length || articleRanges.some(range => range.source.length >= 80)) {
      roots = articles;
      ranges = articleRanges;
    }
  }
  if (!ranges.length) {
    roots = "body" in document ? [document.body] : Array.from(document.children) as HTMLElement[];
    ranges = collect(roots);
  }
  const externalTitles = outermost(roots === landmarks ? [] : roots.flatMap((root) => precedingHeadings(root, reader)))
    .filter((title) => !roots.some((root) => root.contains(title)));
  ranges.push(...collect(externalTitles));
  assignReadingPriorities(ranges, roots, reader);
  return ranges.sort((left, right) => {
    const first = left.nodes[0];
    const second = right.nodes[0];
    if (first === second) return 0;
    return first.compareDocumentPosition(second) & first.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
}
