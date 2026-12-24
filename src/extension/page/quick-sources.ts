import { sentenceChoice } from "./quick-sentence.js";
import { fieldEdit, type EditFailure } from "./field-edit.js";
import { type ProtectedText } from "../../shared/protected-text.js";
import { MAX_BATCH_CHARACTERS } from "../../shared/protocol.js";
import { collectHostRanges, rangeStillMatches } from "./extract.js";

const restricted = [
  "[data-folio-ui]", "[data-folio]", "[hidden]", "[aria-hidden=true]", "[inert]", "[translate=no]", ".notranslate",
  "script", "style", "input", "textarea", "select", "form", "button", "code", "pre", "kbd", "samp", "math", "[role=math]",
  "[contenteditable]:not([contenteditable=false])", "[role=textbox]",
].join(",");
export interface QuickSource {
  rect(): DOMRect;
  text: string;
  protectedText?: ProtectedText[];
  spot?: {node: Node; start: number};
  valid(): boolean;
  extent?: { expanded: boolean; toggle(): QuickSource | undefined };
  replace?(value: string): EditFailure | undefined;
}

function admitted(text: string) {
  return !!text.trim() && text.length <= MAX_BATCH_CHARACTERS && /\p{L}/u.test(text);
}

export function selectedText(doc: Document, allowExtent = true): QuickSource | undefined {
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const parent = container.nodeType === 1 ? container as Element : container.parentElement;
  if (!parent || parent.closest(restricted) || range.startContainer.parentElement?.closest(restricted)
    || range.endContainer.parentElement?.closest(restricted)) return;
  const text = selection.toString().trim();
  if (!admitted(text)) return;
  if (container.nodeType !== 3 && Array.from(parent.querySelectorAll(restricted)).some(el => range.intersectsNode(el))) return;
  const rect = range.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  // The original page selection can collapse when the reader starts typing
  // in our editor. Keep a live, independent range to detect source changes.
  const saved = range.cloneRange();
  const raw = saved.toString();
  const spot = container.nodeType === 3 ? {node: container, start: saved.startOffset} : undefined;
  const source: QuickSource = { text, spot, rect: () => saved.getBoundingClientRect(), valid: () => parent.isConnected
    && !parent.closest(restricted) && parent.contains(saved.startContainer) && parent.contains(saved.endContainer)
    && saved.toString() === raw };
  const choose = allowExtent && sentenceChoice(saved);
  if (choose) {
    const extent = (expanded: boolean) => ({
      expanded,
      toggle(): QuickSource | undefined {
        if (!source.valid() || !choose(expanded)) return;
        const next = selectedText(doc,false);
        if (next) next.extent = extent(!expanded);
        return next;
      },
    });
    source.extent = extent(false);
  }
  return source;
}

export function pointedText(el: Element | null): QuickSource | undefined {
  if (!el || el.closest(restricted)) return;
  const host = el.closest<HTMLElement>("p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,blockquote,figcaption,div,section");
  if (!host) return;
  const ranges = collectHostRanges([host]);
  const range = ranges.find(r => r.nodes.some(n => n.contains(el))) ?? (ranges.length === 1 ? ranges[0] : undefined);
  if (!range) return;
  const text = range.translationSource ?? range.source;
  if (!admitted(text)) return;
  return { text, spot: {node: host, start: 0}, rect: () => host.getBoundingClientRect(), protectedText: range.protectedText, valid: () => rangeStillMatches(range) };
}

function plainField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el.matches("textarea,input") || el.matches(":disabled, [readonly], [aria-disabled=true], [aria-readonly=true]")) return false;
  if (el.localName === "input" && !["text", "search"].includes((el as HTMLInputElement).type)) return false;
  if (el.closest("[hidden],[inert],[aria-hidden=true],.notranslate,[translate=no],[data-folio-ui]")) return false;
  const fields = ["name","id","placeholder","aria-label","autocomplete"].map(key => el.getAttribute(key) ?? "").join(" ");
  if (/password|passcode|credential|otp|one.time|token|secret|key|pin\b|credit|card|cvc|cvv|cc-|auth|username|email|密码|口令|验证码|信用卡|密钥/iu.test(fields)) return false;
  if (!["","on","off"].includes(el.getAttribute("autocomplete") ?? "") ||
    !["","text","search"].includes(el.getAttribute("inputmode") ?? "")) return false;
  if ((el as HTMLInputElement).form?.querySelector("input[type=password], [autocomplete=one-time-code]")) return false;
  return el.isConnected;
}

/** Explicit keyboard gesture only. Replace only if the exact edit snapshot
 * still exists. This action never submits a form or emits a synthetic key. */
export function fieldText(el: Element | null): QuickSource | undefined {
  if (!el || !plainField(el)) return;
  const edit = fieldEdit(el, () => plainField(el));
  if (!admitted(edit.text)) return;
  return edit;
}
