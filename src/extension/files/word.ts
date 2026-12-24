import { FileError, type ReadingFile } from "./document.js";
import { addLine, replaceRuns, type Run, type Segment, type Versions } from "./native-line.js";

/** Keep one Word paragraph (and therefore one list number or table cell)
 * per paragraph. Use a line break for the second language. */
export function readWord(document: Document, versions?: Versions): ReadingFile {
  const file: ReadingFile = { raw: "", format: "txt", passages: [] };
  const root = document.documentElement;
  const ns = root.namespaceURI;
  const word = (tag: string) => document.createElementNS(ns, root.prefix ? root.prefix + ":" + tag : tag);
  const child = (el: Element, tag: string) => Array.from(el.children).find(c => c.namespaceURI === ns && c.localName === tag);
  const excluded = new Set(["del", "moveFrom", "instrText", "pPr", "rPr", "drawing", "object", "pict", "txbxContent"]);
  function runOf(node: Node) {
    let owner = node.parentElement;
    while (owner && owner.localName !== "r") owner = owner.parentElement;
    return owner;
  }
  function copyRun(node: Node, text: string) {
    const run = word("r");
    const owner = runOf(node);
    const properties = owner && child(owner, "rPr");
    if (properties) run.append(properties.cloneNode(true));
    const label = word("t");
    label.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
    label.textContent = text;
    run.append(label);
    return run;
  }

  function translatedRuns(output: Segment[], base: Node) {
    const fragment = document.createDocumentFragment();
    const br = word("r");
    br.append(word("br"));
    fragment.append(br);
    for (const {run, text} of output) {
      if (!text) continue;
      const original = run?.nodes[0] ?? base;
      if (run?.literal) {
        const holder = word("r");
        holder.append(original.cloneNode(true));
        fragment.append(holder);
        continue;
      }
      const copy = copyRun(original, text);
      if (run?.style?.localName === "hyperlink") {
        const link = run.style.cloneNode(false);
        link.appendChild(copy);
        fragment.append(link);
      } else fragment.append(copy);
    }
    return fragment;
  }

  function paragraph(p: Element) {
    const props = child(p, "pPr");
    const style = props && child(props, "pStyle")?.getAttributeNS(ns, "val");
    let cell = false;
    for (let ancestor = p.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.namespaceURI === ns && ancestor.localName === "tc") { cell = true; break; }
    }
    const heading = !!style && /^(?:heading|title|标题)/iu.test(style);
    const lines: {runs: Run[]; stop?: Element}[] = [];
    let runs: Run[] = [];
    function visit(node: Element, link: Element | undefined, depth: number) {
      if (depth > 128) throw new FileError("Word 文档结构过深。");
      if (node.namespaceURI !== ns || excluded.has(node.localName) || (node !== p && node.localName === "p")) return;
      if (node.localName === "r") {
        const properties = child(node, "rPr");
        if (properties && (child(properties, "vanish") || child(properties, "webHidden"))) return;
      }
      switch (node.localName) {
        case "hyperlink": link = node; break;
        case "cr": case "br":
          lines.push({runs, stop: node});
          runs = [];
          return;
        case "tab":
          runs.push({text: "\t", nodes: [node], literal: true});
          return;
        case "t": {
          const r = runOf(node);
          const properties = r && child(r, "rPr");
          const format = properties && Array.from(properties.children).some(el =>
            ["b", "i", "u", "strike", "highlight", "color", "rStyle", "vertAlign"].includes(el.localName));
          runs.push({ text: node.textContent ?? "", nodes: [node], style: link ?? (format ? r! : undefined) });
          return;
        }
      }
      for (const el of node.children) visit(el, link, depth + 1);
    }
    visit(p, undefined, 0);
    lines.push({runs});
    const insertions: {stop?: Element; fragment: DocumentFragment}[] = [];
    for (const [i,line] of lines.entries()) {
      addLine(file, {
        runs: line.runs, heading, cell, separator: i ? "\n" : "\n\n",
        write(output, bilingual) {
          if (!bilingual) {
            replaceRuns(output, (text, node, before) => {
              const label = word("t");
              label.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
              label.textContent = text;
              if (node.parentElement?.localName === "r" && (node as Element).localName === "tab") {
                node.parentElement.insertBefore(label, before ? node : node.nextSibling);
                return;
              }
              while (node.parentNode && node.parentNode !== p) node = node.parentNode;
              const span = word("r");
              span.append(label);
              p.insertBefore(span, before ? node : node.nextSibling);
            });
            for (const run of line.runs) if (!run.literal) {
              for (const node of run.nodes) (node as Element).setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
            }
            return;
          }
          insertions.push({stop: line.stop, fragment: translatedRuns(output, line.runs[0].nodes[0])});
        },
      }, versions);
    }
    // Work backwards so a break in the same run still has its original parent.
    for (const {stop, fragment} of insertions.reverse()) {
      const run = stop && runOf(stop);
      if (stop && run && stop.parentElement === run && run.parentNode === p) {
        const tail = run.cloneNode(false);
        const properties = child(run, "rPr");
        if (properties) tail.appendChild(properties.cloneNode(true));
        while (stop.nextSibling) tail.appendChild(stop.nextSibling);
        tail.insertBefore(stop, properties ? tail.firstChild!.nextSibling : tail.firstChild);
        run.after(fragment, tail);
      } else p.append(fragment);
    }
  }

  function traverse(node: Element, depth: number) {
    if (depth > 128) throw new FileError("Word 文档结构过深。");
    if (node.namespaceURI !== ns || excluded.has(node.localName)) return;
    if (node.localName === "p") { paragraph(node); return; }
    for (const el of node.children) traverse(el, depth + 1);
  }
  traverse(root, 0);
  if (!file.raw) throw new FileError("这份 Word 文档没有可读取的正文。");
  return file;
}
