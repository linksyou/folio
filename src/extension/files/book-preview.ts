import type { Passage, ReadingFile } from "./document.js";

export interface BookPreview { start: number; file: ReadingFile }

/** Keep just enough parsed source to reopen a long book at the right line.
 * No original bytes, drawing functions, media or copies of edited lines. */
export function bookPreview(doc: ReadingFile | undefined, index = 0): BookPreview | undefined {
  if (!doc || (!doc.pdf && doc.passages.length <= 160) || !doc.passages[index]) return;
  const passages: Passage[] = [];
  let remaining = 32_768;
  // Start at the selected passage, so a very long previous code block
  // cannot keep a short paragraph from being shown.
  for (let i = index; i < doc.passages.length && i < index + 40; i++) {
    const part = doc.passages[i];
    if (remaining < part.source.length) break;
    remaining -= part.source.length;
    passages.push(part);
  }
  if (!passages.length) return;
  let start = index;
  while (start > 0 && start > index - 3) {
    const part = doc.passages[start - 1];
    if (remaining < part.source.length) break;
    remaining -= part.source.length;
    passages.unshift(part);
    start--;
  }
  return { start, file: { format: doc.format, passages, raw: "" } };
}
