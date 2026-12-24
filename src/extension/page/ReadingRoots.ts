import { collectRanges, type SourceRange } from "./extract.js";
import { createReader } from "./source-reader.js";
import { DEFAULT_TRANSLATION_STYLE, translationStyleCss } from "../translation-style.js";

type Root = Document | ShadowRoot;
const observerOptions: MutationObserverInit = {
  childList: true, characterData: true, characterDataOldValue: true, subtree: true,
  attributes: true, attributeOldValue: true,
  attributeFilter: ["hidden", "aria-hidden", "style", "class", "role", "contenteditable", "lang",
    "translate", "display", "href", "target", "tabindex", "onclick", "download", "sandbox", "srcdoc"],
};

function accessibleFrame(el: Element) {
  if (el.localName !== "iframe" || el.matches("[sandbox],[credentialless]")) return;
  try {
    const doc = (el as HTMLIFrameElement).contentDocument;
    if (!doc?.body || !doc.defaultView || doc.defaultView.origin !== el.ownerDocument.defaultView?.origin) return;
    if (doc.location.origin === "null" && !/^about:(?:blank|srcdoc)/.test(doc.location.href)) return;
    return doc;
  } catch { return; }
}

/** Never cross a frame navigation, a removed shadow host or a now-hidden
 * parent surface. A detached frame's old body may still report isConnected. */
export function belongsTo(element: Element, document: Document) {
  if (!element.isConnected) return false;
  let root = element.getRootNode() as Root;
  while (root !== document) {
    const host = "host" in root ? root.host : root.defaultView?.frameElement;
    if (!host?.isConnected || (!("host" in root) && accessibleFrame(host) !== root)) return false;
    const reader = createReader(host.ownerDocument);
    if (host.closest(reader.excluded) || !reader.visible(host) || !reader.translatable(host)) return false;
    root = host.getRootNode() as Root;
  }
  return true;
}

export function frameBounds(element: Element, box?: Pick<DOMRect, "top" | "bottom">) {
  if (!box) return;
  let view = element.ownerDocument.defaultView;
  let { top, bottom } = box;
  while (view?.frameElement) {
    const frame = view.frameElement;
    const parent = frame.ownerDocument.defaultView;
    // A line clipped by its child viewport cannot be on the reader's screen.
    if (bottom < 0 || top > view.innerHeight) return { top: Infinity, bottom: Infinity };
    const rect = frame.getBoundingClientRect();
    const start = rect.top + frame.clientTop;
    top = start + Math.max(0, top);
    bottom = start + Math.min(view.innerHeight, bottom);
    view = parent;
  }
  return { top, bottom };
}

/** Observe the document and visible, readable descendants with one observer.
 * No page-world code, new host permissions, closed trees or cross-origin access. */
export class ReadingRoots {
  private roots = new Set<Root>();
  private observer?: MutationObserver;
  private pending: MutationRecord[] = [];
  private css = translationStyleCss(DEFAULT_TRANSLATION_STYLE);
  private styles = new Map<Root, HTMLStyleElement>();
  private onLoad = (event: Event) => {
    if ((event.target as Element)?.localName === "iframe") this.rediscover();
  };
  private onScroll = () => this.scroll();

  constructor(
    private readonly document: Document,
    private readonly mutations: (records: MutationRecord[]) => void,
    private readonly rediscover: () => void,
    private readonly scroll: () => void,
  ) {
    const Observer = document.defaultView?.MutationObserver;
    if (Observer) this.observer = new Observer(mutations);
    this.watch(new Set([document]));
  }

  collect(selector?: string) {
    const next = new Set<Root>([this.document]);
    const ranges: SourceRange[] = [];
    for (const root of next) {
      ranges.push(...collectRanges(root, selector));
      const reader = createReader(root.ownerDocument ?? root as Document);
      for (const host of root.querySelectorAll("*")) {
        if (!host.shadowRoot && host.localName !== "iframe") continue;
        if (host.closest(reader.excluded) || !reader.visible(host) || !reader.translatable(host)) continue;
        const nested = host.shadowRoot ?? accessibleFrame(host);
        if (nested) next.add(nested);
      }
    }
    this.watch(next);
    return ranges;
  }

  takeRecords() {
    const current = this.observer?.takeRecords() ?? [];
    if (!this.pending.length) return current;
    return this.pending.splice(0).concat(current);
  }

  private watch(next: Set<Root>) {
    if (next.size === this.roots.size && [...next].every(root => this.roots.has(root))) return;
    const records = this.takeRecords();
    this.observer?.disconnect();
    for (const old of this.roots) if (!next.has(old)) {
      old.removeEventListener("load", this.onLoad, true);
      old.removeEventListener("scroll", this.onScroll, true);
      this.styles.get(old)?.remove();
      this.styles.delete(old);
    }
    for (const root of next) {
      if (!this.roots.has(root)) {
        root.addEventListener("load", this.onLoad, true);
        if (root !== this.document) root.addEventListener("scroll", this.onScroll, true);
      }
      this.observer?.observe(root, observerOptions);
    }
    this.roots = next;
    this.style(this.css);
    // Discovery may have temporarily revealed the original source. Keep all
    // records available to PagePresentation's synchronous write filter before
    // delivering any leftovers, including across an iframe document switch.
    if (records.length && next.size) {
      this.pending.push(...records);
      queueMicrotask(() => {
        if (this.pending.length) this.mutations(this.pending.splice(0));
      });
    }
  }

  style(css: string) {
    this.css = css;
    for (const root of this.roots) {
      if (root === this.document) continue;
      let style = this.styles.get(root);
      if (!style?.isConnected) {
        style = this.document.createElement("style");
        style.setAttribute("data-folio-style", "");
        const parent = "head" in root ? root.head ?? root.documentElement : root;
        parent.append(style);
        this.styles.set(root, style);
      }
      const rules = css + "\n[data-folio-source-hidden]{display:none!important}";
      if (style.textContent !== rules) style.textContent = rules;
    }
  }

  dispose() { this.watch(new Set()); }
}
