import type { TermDraft } from "../shared/protocol.js";
import { AppError } from "../shared/errors.js";
import { validTermDraft } from "../shared/term-draft.js";

// Only an opaque, single-use ticket crosses the address bar. The text lives
// in this worker until the settings tab requests it, never in extension storage.
const pending = new Map<string, TermDraft>();
const prefix = "options.html#reading-settings?draft=";

export async function editInGlossary(term: TermDraft) {
  if (!validTermDraft(term)) throw new AppError("INVALID_REQUEST","请检查术语。");
  const ticket = crypto.randomUUID();
  pending.set(ticket,{source:term.source,target:term.target});
  try {
    await chrome.tabs.create({url:chrome.runtime.getURL(prefix+ticket)});
    setTimeout(() => pending.delete(ticket), 30_000);
  } catch (error) {
    pending.delete(ticket);
    throw error;
  }
}

export function takeTerm(url: string | undefined, token: string) {
  if (url?.split("#")[0] !== chrome.runtime.getURL("options.html"))
    throw new AppError("INVALID_REQUEST","请在术语表查看。");
  const term = pending.get(token);
  pending.delete(token);
  if (!term) throw new AppError("CANCELLED","术语草稿已失效");
  return term;
}
