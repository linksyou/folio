import { PROTECTED_TOKEN } from "../../shared/protected-text.js";
import type { Passage } from "./document.js";

/** Only the original Markdown can supply a destination. No base URL, file
 * access, credentials, raw HTML or model-written destinations. */
function linkLabel(href?: string) {
  if (href && /^https?:\/\/[^\s\\\u0000-\u001f\u007f]+$/iu.test(href) && URL.canParse(href)) {
    const url = new URL(href);
    if (!url.username && !url.password) {
      const link = document.createElement("a");
      link.href = link.title = url.href;
      link.rel = "noopener noreferrer";
      link.target = "_blank";
      return link;
    }
  }
  return document.createElement("span");
}

/** Assemble runs from the file's local markers after validation. While a
 * paragraph is still streaming, render text only. Math has its own view. */
function markdownRuns(part: Passage, masked: string) {
  const literals = part.readingTokens;
  if (!literals?.length || part.math || !masked) return;
  const result = document.createDocumentFragment();
  let parent: HTMLElement | DocumentFragment = result;
  let cursor = 0, index = 0;
  for (const token of masked.matchAll(PROTECTED_TOKEN)) {
    const stored = part.protected[index];
    if (stored?.token !== token[0]) return;
    if (token.index > cursor) parent.append(masked.slice(cursor, token.index));
    const kind = part.layout?.[index];
    const {text: value, href} = literals[index++];
    if (kind === "(") {
      const child = stored.text === "[" ? linkLabel(href) : document.createElement(stored.text.length === 2 ? "strong" : "em");
      parent.append(child);
      parent = child;
    } else if (kind === ")") {
      if (!(parent instanceof HTMLElement)) return;
      parent = parent.parentNode as HTMLElement | DocumentFragment;
    } else if (value && stored.text.startsWith("`") && stored.text.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = value;
      parent.append(code);
    } else if (value) parent.append(value);
    cursor = token.index + token[0].length;
  }
  if (parent !== result || index !== literals.length) return;
  if (cursor < masked.length) result.append(masked.slice(cursor));
  return result;
}

export function showLine(node: HTMLElement, part: Passage, text: string, masked?: string) {
  const runs = masked && markdownRuns(part, masked);
  if (runs && runs.textContent === text) node.replaceChildren(runs);
  else if (node.textContent !== text) node.textContent = text;
}
