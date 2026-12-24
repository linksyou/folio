import { contextFor, intactContext, type Genre } from "../../shared/translation-context.js";
import type { Passage, ReadingFile } from "./document.js";

/** Select a fixed register locally. Neither filenames nor book metadata are
 * included in the model input. An unclassified file remains ordinary prose. */
export function bookGenre(book: Document): Genre | undefined {
  const subjects = book.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "subject");
  for (const item of subjects) {
    const subject = item.textContent?.slice(0, 256) ?? "";
    if (/(?:^|--|;)\s*(?:fiction|novels?|poetry|short stories|drama|小说|诗歌)\s*(?:--|;|$)/iu.test(subject)) return "literature";
  }
}

function register(file: ReadingFile): Genre {
  if (file.format === "vtt" || file.format === "srt") return "dialogue";
  if (file.archive?.genre) return file.archive.genre;
  const opening = file.passages.slice(0, 32);
  if (opening.some(p => !p.cell && /^(?:abstract\b|摘\p{Zs}*要)(?:\s*[:.：—–-]|\s|$)/iu.test(p.input)
    && (p.heading || !!file.pdf || p.input.length > 120))) return "academic";
  if (file.format === "md" && opening.some(p => p.math)) return "academic";
  if (file.format === "md" && opening.some(p => p.code)) return "technical";
  return "article";
}

function chapterStart(file: ReadingFile, part: Passage) {
  return file.archive?.format === "epub" && !!part.label;
}

/** No prose from a different chapter or table cell. This is lazy even
 * when the reader resumes near the end of a long book. */
export function fileContext(file: ReadingFile, polish?: boolean) {
  const genre = register(file);
  const title = genre !== "dialogue" ? file.passages.slice(0, 8).find(p => p.heading && p.input)?.input : undefined;
  return (index: number, priorChunk?: string) => {
    const part = file.passages[index];
    const heading = title === part.input ? undefined : title;
    const previous: string[] = [];
    let hasFormulas = !!part.math;
    if (priorChunk) previous.push(priorChunk);
    else if (!part.heading && !part.cell && !chapterStart(file, part)) {
      for (let i = index - 1; i >= 0 && i >= index - 2; i--) {
        const entry = file.passages[i];
        if (!entry.input || entry.cell) break;
        if (entry.input !== title) {
          previous.unshift(entry.input);
          hasFormulas ||= !!entry.math;
        }
        if (entry.heading || chapterStart(file, entry)) break;
      }
    }
    return contextFor(part.math ? "academic" : genre, heading, hasFormulas ? intactContext(previous) : previous, polish);
  };
}

export function sameSection(file: ReadingFile, before: number, index: number) {
  const part = file.passages[index];
  return index === before + 1 && !part.heading && !chapterStart(file, part)
    && !!part.cell === !!file.passages[before].cell;
}
