import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type { Nodes } from "mdast";
import { mathLayout, nestedMath } from "./inline-math.js";
import { markdownLayout } from "./markdown-output.js";
import { passage, type Passage, type ReadingFile } from "./document.js";

/** Use source offsets, not rendered HTML. Code blocks, metadata and link destinations stay on device. */
export function markdownFile(raw: string): ReadingFile {
  const preamble = raw.match(/^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/u)?.[0].length ?? 0;
  const ast = fromMarkdown(raw.slice(preamble), {
    extensions: [gfmTable(), math()], mdastExtensions: [gfmTableFromMarkdown(), mathFromMarkdown()],
  });
  const passages: Passage[] = [];
  function collect(node: Nodes) {
    if ((node.type === "code" || node.type === "math") && node.position) {
      const start = preamble + node.position.start.offset!, end = preamble + node.position.end.offset!;
      passages.push({ start, end, source: node.value, input: "", protected: [], code: true,
        ...(node.type === "math" && { math: "block" as const }) });
      return;
    }
    if (node.type !== "heading" && node.type !== "paragraph" && node.type !== "tableCell") {
      if ("children" in node) node.children.forEach(collect);
      return;
    }
    const ranges: [number, number][] = [];
    let links: Map<number, string> | undefined;
    const literals: { start: number; end: number; value: string; math: boolean }[] = [];
    const leaves = (part: Nodes) => {
      if (part.type === "link" && part.position) {
        (links ??= new Map()).set(preamble + part.position.start.offset!, part.url);
      }
      if (part.type === "text" && part.position && !/^(?:https?:\/\/|www\.)\S+$/iu.test(part.value)) {
        ranges.push([preamble + part.position.start.offset!, preamble + part.position.end.offset!]);
      } else if ("children" in part) nestedMath(part.children, raw, preamble).forEach(leaves);
      else if (part.position && part.type !== "html") {
        const value = part.type === "break" ? "\n" : "value" in part ? part.value : "alt" in part ? part.alt : "";
        if (value) literals.push({ start: preamble + part.position.start.offset!,
          end: preamble + part.position.end.offset!, value, math: part.type === "inlineMath" });
      }
    };
    const children = nestedMath(node.children, raw, preamble);
    if (!children.length) return;
    children.forEach(leaves);
    // Include complete inline boundaries. Bilingual links and emphasis must close on both sides.
    const start = preamble + node.children[0].position!.start.offset!;
    const finish = preamble + node.children.at(-1)!.position!.end.offset!;
    const keep: [number, number][] = [];
    let end = start;
    for (const [left, right] of ranges) {
      if (left > end) keep.push([end, left]);
      // Continuation indentation and quote prefixes are structural.
      const text = raw.slice(left, right);
      for (const match of text.matchAll(/\n(?:[ \t]*>[ \t]?)*[ \t]*/gu)) {
        const at = left + match.index;
        keep.push([at, at + match[0].length]);
      }
      end = right;
    }
    if (end < finish) keep.push([end, finish]);
    // The reader displays the link label and literal code. The editor and
    // exporter keep the original delimiters and destination outside the model.
    const formulas: number[] = [];
    let next = 0, tokenIndex = -1;
    const item = passage(raw, start, finish, keep, (a, b) => {
      tokenIndex++;
      const local = raw.slice(a, b);
      if (/^(?:https?:\/\/|www\.|[\w.+-]+@)/iu.test(local)) return local;
      let text = local.startsWith("\n") ? "\n" : "";
      while (next < literals.length && literals[next].end <= b) {
        const piece = literals[next++];
        if (piece.start >= a) text += piece.value;
        if (piece.math && piece.start === a && piece.end === b) formulas.push(tokenIndex);
      }
      return text;
    }, links);
    if (formulas.length) item.math = formulas.map(i => item.protected[i].token);
    item.heading = node.type === "heading";
    if (node.type === "tableCell") item.cell = true;
    const math = node.type === "paragraph" ? mathLayout(item, children, raw, preamble) : undefined;
    const layout = math ?? markdownLayout(item);
    if (layout) item.layout = layout;
    passages.push(item);
  }
  collect(ast);
  return { raw, format: "md", passages };
}
