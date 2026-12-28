import { retryTranslation } from "../translation-retry.js";
import type { TermDraft } from "../../shared/protocol.js";
import { contextFor } from "../../shared/translation-context.js";
import { restoreProtectedText } from "../../shared/protected-text.js";
import { QuickMemory } from "./quick-memory.js";
import { quickCard } from "./quick-card.js";
import { QUICK_PORT, ReadingSession } from "../reading-channel.js";
import { SITE_PREFS, sitePreference } from "../site-preferences.js";
import { fieldText, pointedText, selectedText, type QuickSource } from "./quick-sources.js";

/** Opt-in, per-site. Hover and selection never initiate inference by themselves. */
export class QuickTranslation {
  private memory = new QuickMemory();
  private enabled = false;
  private panel?: ReturnType<typeof quickCard>;
  private get host() { return this.panel?.host; }
  private fit = () => this.panel?.fit();
  private session?: ReadingSession;
  private revision = 0;
  private pointer?: [number,number];
  private shortcut = /Mac/.test(navigator.platform) ? "⌥ T" : "Alt + T";

  constructor(private doc: Document, private onDisplay: (open: boolean) => void,
    private openSettings: (draft?: TermDraft) => Promise<void>) {}

  load() {
    const revision = ++this.revision;
    void chrome.storage.local.get(SITE_PREFS).then(values => {
      if (revision === this.revision) this.configure(values[SITE_PREFS]);
    }).catch(() => {});
  }

  configure(raw: unknown) {
    ++this.revision;
    const enabled = !!sitePreference(raw, this.doc.location.origin).quick;
    if (enabled === this.enabled) return;
    this.dispose();
    if (!enabled) return;
    this.enabled = true;
    this.doc.addEventListener("keydown", this.key, true);
    this.doc.addEventListener("pointerup", this.select, true);
    this.doc.addEventListener("pointermove", this.track, {capture:true,passive:true});
    this.doc.addEventListener("pointerdown", this.outside, true);
    this.doc.addEventListener("scroll", this.outside, true);
    this.doc.defaultView?.addEventListener("resize",this.fit);
  }

  dispose() {
    ++this.revision;
    this.enabled = false;
    this.reset();
    this.doc.removeEventListener("keydown", this.key, true);
    this.doc.removeEventListener("pointerup", this.select, true);
    this.doc.removeEventListener("pointermove", this.track, true);
    this.doc.removeEventListener("pointerdown", this.outside, true);
    this.doc.removeEventListener("scroll", this.outside, true);
    this.doc.defaultView?.removeEventListener("resize",this.fit);
  }

  reset() {
    this.close();
    this.memory.clear();
  }

  close = () => {
    this.session?.close();
    this.session = undefined;
    if (this.panel) this.onDisplay(false);
    this.host?.remove();
    this.panel = undefined;
  };
  private outside = (event: Event) => {
    if (event.type === "scroll" && this.panel?.editing()) return;
    if (this.host && event.target !== this.host) this.close();
  };
  private track = (event: PointerEvent) => {
    if (event.isTrusted && !event.buttons) this.pointer = [event.clientX,event.clientY];
  };
  private key = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.isComposing) return;
    if (this.panel?.editing()) {
      if (event.key === "Escape") {
        this.panel.cancel();
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === "Escape" && this.host) { this.close(); event.preventDefault(); return; }
    if (event.repeat || !event.altKey || event.shiftKey ||
        event.ctrlKey || event.metaKey || event.code !== "KeyT") return;
    const active = this.doc.activeElement;
    // Never fall through to unrelated page text when a restricted editor has focus.
    const source = active?.matches("textarea,input,[contenteditable],[role=textbox]")
      ? fieldText(active) : selectedText(this.doc) ?? (this.pointer && pointedText(this.doc.elementFromPoint(...this.pointer)));
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    this.show(source, true);
  };
  private select = (event: PointerEvent) => {
    if (!event.isTrusted || event.button !== 0 || event.target === this.host) return;
    const source = selectedText(this.doc);
    if (source) this.show(source, false);
  };

  private show(source: QuickSource, start: boolean) {
    this.close();
    const card = quickCard(this.doc,source,{
      shortcut:this.shortcut, dismiss:this.close, openSettings:this.openSettings,
      request:polish => void translate(polish),
      select:next => {
        if (!next) return this.close();
        const keyboard = this.doc.activeElement === this.host;
        this.show(next,false);
        if (keyboard) this.panel?.focus();
      },
    });
    this.panel = card;
    const translate = async (polish: boolean) => {
      if (!source.valid()) return this.close();
      this.session?.close();
      card.begin();
      if (this.panel !== card) return;
      this.onDisplay(true);
      let current: ReadingSession | undefined;
      const active = () => this.host === card.host && current === this.session;
      const protectedText = source.protectedText ?? [];
      try {
        current = this.session = new ReadingSession(QUICK_PORT);
        const prefs = await current.ready;
        if (!active()) return;
        if (!source.valid()) return this.close();
        const {target} = prefs;
        const memo = this.memory.lookup(source, prefs, this.doc.location.href, polish);
        if (memo?.text) return card.done({target, text: memo.text}, false);
        const url = this.doc.location.href;
        const channel = current;
        const valid = () => active() && source.valid() && url === this.doc.location.href;
        const output = await retryTranslation(() => channel.translate([{id:"1",text:source.text}], "visible", items => {
          if (valid()) card.progress({ target, text: restoreProtectedText(items[0].text,protectedText,true) });
        }, undefined, contextFor("article",undefined,[],polish)), valid, channel.signal);
        if (!active()) return;
        if (!valid()) return this.close();
        const text = restoreProtectedText(output[0].text, protectedText);
        memo?.save?.(text);
        card.done({ target, text }, polish);
      } catch (error) {
        if (active()) card.failed(error);
      } finally {
        current?.close();
        if (this.session === current) this.session = undefined;
      }
    };
    if (start) void translate(false);
  }
}
