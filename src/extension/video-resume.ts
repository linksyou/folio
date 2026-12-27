import { siteStatus } from "./site-rules.js";

/** Only the current public watch URL can be reopened. The page never
 * supplies a destination, a tab id or a new permission. */
export function watchLink(href: string, seconds: number) {
  if (!URL.canParse(href) || !Number.isInteger(seconds) || seconds < 0 || seconds > 604800) return;
  const url = new URL(href);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !["www.youtube.com","youtube.com","m.youtube.com"].includes(url.hostname) ||
      url.pathname !== "/watch" || url.searchParams.getAll("v").length !== 1 ||
      !/^[\w-]{1,64}$/u.test(url.searchParams.get("v")!)) return;
  url.hash = "";
  url.searchParams.delete("start");
  url.searchParams.delete("time_continue");
  url.searchParams.set("t", seconds + "s");
  return url;
}

// Only this tab's current caption port may request a retry. Reissue the
// caption grant once, on the new document only. No stored watch history.
type Resume = { destination: string; from: string; expires: number };
const pending = new Map<number, Resume>();

export function forgetRetry(tabId: number) { pending.delete(tabId); }

export async function retryVideo(sender: chrome.runtime.MessageSender, seconds: number, alive: () => boolean) {
  const id = sender.tab?.id;
  if (id === undefined || !sender.documentId || !sender.url || sender.frameId !== 0 || pending.has(id)) return;
  const original = watchLink(sender.url, seconds);
  if (!original) return;
  const tab = await chrome.tabs.get(id);
  const next = tab.url && watchLink(tab.url, seconds);
  if (!tab.active || !next || next.origin !== original.origin ||
      next.searchParams.get("v") !== original.searchParams.get("v") || (await siteStatus(tab.url)).blocked ||
      !alive() || pending.has(id)) return;
  const entry = { destination:next.href, from:sender.documentId, expires:Date.now() + 30000 };
  pending.set(id, entry);
  const forget = () => { if (pending.get(id) === entry) pending.delete(id); };
  setTimeout(forget, 30000);
  try {
    if (tab.url === next.href) await chrome.tabs.reload(id);
    else await chrome.tabs.update(id, {url:next.href});
  } catch { forget(); }
}

export function resumedDocument(tabId:number, change:chrome.tabs.OnUpdatedInfo, tab:chrome.tabs.Tab) {
  const entry = pending.get(tabId);
  if (!entry) return;
  if (Date.now() >= entry.expires || change.url && change.url !== entry.destination) {
    pending.delete(tabId);
    return;
  }
  if (change.status !== "complete") return;
  pending.delete(tabId);
  if (tab.active && tab.url === entry.destination) return entry.from;
}
