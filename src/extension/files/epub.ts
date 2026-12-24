import { FileError, type ReadingFile } from "./document.js";
import { addLine, replaceRuns, type Run, type Versions } from "./native-line.js";

const block = /^(?:article|aside|blockquote|br|div|dl|dt|dd|figcaption|figure|h[1-6]|li|ol|p|section|td|th|ul)$/u;
const inline = /^(?:a|b|em|i|strong|mark|sup|sub|small|s|u|ruby|span)$/u;
const skip = /^(?:script|style|nav|svg|iframe|template|audio|video|object|noscript)$/u;
const literal = /^(?:pre|code|kbd|samp|math)$/u;

/** Work in XML only. No scripts, network, HTML parser or remote resources.
 * Original identifiers and structural anchors stay on the source elements. */
export function appendChapter(file: ReadingFile, doc: Document, number: number, versions?: Versions) {
  const body = doc.getElementsByTagNameNS("*", "body")[0];
  if (!body) throw new FileError("电子书章节缺少正文。");
  const create = (tag: string) => doc.createElementNS(body.namespaceURI, tag);
  const first = file.passages.length;
  let runs: Run[] = [];
  // Write after collecting the whole document, never walk an inserted translation.
  const writes: (() => void)[] = [];

  function flush(parent: Element) {
    const line = runs;
    runs = [];
    if (!line.length) return;
    addLine(file, {
      runs: line, cell: !!parent.closest('td, th'), heading: /^h[1-6]$/u.test(parent.localName),
      label: first === file.passages.length ? `第 ${number} 章` : undefined,
      write(output, bilingual) {
        writes.push(() => {
          if (!bilingual) {
            replaceRuns(output, (text, node, before) => {
              while (node.parentNode && node.parentNode !== parent) node = node.parentNode;
              parent.insertBefore(doc.createTextNode(text), before ? node : node.nextSibling);
            });
            return;
          }
          let last = line.at(-1)!.nodes.at(-1)!;
          while (last.parentNode && last.parentNode !== parent) last = last.parentNode;
          if (!last.parentNode) throw new FileError("无法定位章节内容。");
          const extra = create("span");
          for (const {run, text} of output) {
            if (!text) continue;
            let copy: Node = doc.createTextNode(text);
            if (run?.literal) {
              copy = run.nodes[0].cloneNode(true);
              for (const el of [copy as Element, ...(copy as Element).querySelectorAll("[id]")]) el.removeAttribute("id");
            } else if (run?.style) {
              let el: Element | null = run.style;
              while (el && el !== parent) {
                if (inline.test(el.localName)) {
                  const wrap = el.cloneNode(false) as Element;
                  wrap.removeAttribute("id");
                  wrap.removeAttribute("name");
                  wrap.append(copy);
                  copy = wrap;
                }
                el = el.parentElement;
              }
            }
            extra.append(copy);
          }
          const at = last.nextSibling;
          parent.insertBefore(create("br"), at);
          parent.insertBefore(extra, at);
        });
      },
    }, versions);
  }
  function visit(node: Node, parent: Element, depth: number) {
    if (depth > 128) throw new FileError("电子书的章节结构过深。");
    if (node.nodeType === 3 || node.nodeType === 4) {
      const owner = node.parentElement;
      const style = owner && owner !== parent && inline.test(owner.localName) ? owner : undefined;
      runs.push({ text: (node.textContent ?? "").replace(/\s+/gu, " "), nodes: [node], style });
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (skip.test(tag) || element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") return;
    if (literal.test(tag)) {
      if (tag === "pre") flush(parent);
      runs.push({text: element.textContent ?? "", nodes: [node], literal: true});
      if (tag === "pre") flush(parent);
      return;
    }
    const boundary = block.test(tag);
    if (boundary) flush(parent);
    for (const child of element.childNodes) visit(child, boundary ? element : parent, depth + 1);
    if (boundary) flush(element);
  }
  visit(body, body, 0);
  flush(body);
  for (const write of writes) write();
}
