import type { TermDraft } from "./protocol.js";

/** A selection may supply exactly one literal term. Reject line breaks,
 * table separators and internal placeholders before opening the editor. */
export function termPart(text: unknown): text is string {
  return typeof text === "string" && !!text && text.length <= 80 && text === text.trim()
    && !/[=\p{Cc}\u2028\u2029]|⟪FOLIO:/u.test(text);
}

export function validTermDraft(draft: TermDraft | undefined) {
  return termPart(draft?.source) && termPart(draft?.target);
}
