import { sentenceEnds } from "../../shared/sentence.js";

interface Span { start: number; end: number }

/** Offer only a whole, bounded sentence around this selection. Do not look
 * through the next DOM node for a missing beginning or end. */
export function containingSentence(value: string, start: number, end: number): Span | undefined {
  if (start < 0 || start >= end || end > value.length || end - start > 96 || value.length > 4096) return;
  const raw = value.slice(start,end);
  start += raw.length - raw.trimStart().length;
  end -= raw.length - raw.trimEnd().length;
  if (start >= end) return;

  let previous = 0;
  for (const stop of sentenceEnds(value)) {
    if (stop <= start) { previous = stop; continue; }
    if (end > stop) return;
    const chunk = value.slice(previous,stop);
    const from = stop - chunk.trimStart().length;
    if (from > start || stop - from > 512 || from === start && stop === end) return;
    if (/[\n\r\u2028\u2029]/u.test(value.slice(from,stop))) return;
    return {start:from,end:stop};
  }
}

/** The button changes the browser selection only. A separate deliberate
 * translation gesture is required before any selected text can leave. */
export function sentenceChoice(range: Range) {
  const node = range.startContainer;
  if (node.nodeType !== 3 || node !== range.endContainer || node.previousSibling || node.nextSibling) return;
  if (!node.parentElement?.matches("p,li,div,blockquote,td,dd,figcaption,article,section,h1,h2,h3,h4,h5,h6")) return;
  const text = node.nodeValue!;
  const original = {start:range.startOffset,end:range.endOffset};
  const sentence = containingSentence(text,original.start,original.end);
  if (!sentence) return;
  const selection = node.ownerDocument!.getSelection();
  if (!selection) return;
  const backwards = selection.anchorOffset > selection.focusOffset;
  return (expanded: boolean) => {
    if (!node.isConnected || text !== node.nodeValue || selection.rangeCount !== 1) return false;
    const live = selection.getRangeAt(0);
    const current = expanded ? sentence : original;
    if (live.startContainer !== node || live.endContainer !== node ||
      live.startOffset !== current.start || live.endOffset !== current.end) return false;
    const {start,end} = expanded ? original : sentence;
    selection.setBaseAndExtent(node,backwards ? end : start,node,backwards ? start : end);
    return true;
  };
}
