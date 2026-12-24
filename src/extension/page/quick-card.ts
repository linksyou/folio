import { readingTheme } from "../theme.js";
import type { TermDraft } from "../../shared/protocol.js";
import { termPart } from "../../shared/term-draft.js";
import { publicError } from "../../shared/errors.js";
import { pageError, settingsAction } from "../../shared/page-feedback.js";
import { LANGUAGES, type TargetLanguage } from "../../shared/languages.js";
import type { QuickSource } from "./quick-sources.js";

const css = readingTheme("section") + `
:host{all:initial;color-scheme:light dark;position:fixed;z-index:2147483646;max-width:calc(100vw - 20px);display:block;direction:ltr}
*{box-sizing:border-box}section{font:400 14px/1.65 var(--text);color:var(--ink);letter-spacing:normal;background:var(--paper);
border:1px solid #85999750;box-shadow:0 4px 18px #14282518,0 1px 3px #14282512;border-radius:16px}
section.open{width:100%;padding:10px 12px;border-radius:15px}
div{display:flex;align-items:center;gap:2px;flex-wrap:wrap}span{font-size:12px;color:var(--muted);margin-inline-end:auto;line-height:1.4}
button{appearance:none;background:transparent;color:var(--accent);font:500 13px/1 system-ui;
border:none;min-width:30px;height:30px;cursor:pointer;padding:0 7px;border-radius:8px}
button:hover{background:var(--tint)}button:focus-visible{outline:2px solid var(--accent)}
button.close{font:400 20px/1 system-ui;color:var(--muted)}
section:not(.open){display:flex;align-items:center}section:not(.open)>button{border-radius:50%}
section:not(.open)>button:first-child{color:var(--on-action);background:var(--action);border-radius:50%;font:600 14px/1 system-ui}
p,textarea{display:block;margin:5px 3px 4px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:min(42vh,280px,var(--room));overflow:auto;overscroll-behavior:contain;user-select:text;cursor:text;
font:400 16px/1.7 "Songti SC",Georgia,serif}textarea{appearance:none;field-sizing:content;resize:none;min-height:1lh;width:calc(100% - 6px);padding:0;
background:var(--paper);color:inherit;border:0;outline:1px solid var(--accent);outline-offset:3px;border-radius:3px}
button svg{width:16px;height:16px;display:block;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round}
button.primary{color:var(--on-action);background:var(--action)}
p:empty:before{content:'…';color:var(--muted)}
@supports (max-height:round(down,100px,1lh)){p,textarea{max-height:round(down,min(42vh,280px,var(--room)),1lh)}}
@media(prefers-reduced-motion:no-preference){button{transition:background-color .14s ease}}
`;

/** Choose the side once. A growing stream must not jump from below the
 * source to above it, or force a synchronous layout on every token. */
function place(host: HTMLElement, rect: DOMRect, expanded: boolean, adjustable = false) {
  const view = host.ownerDocument.defaultView!;
  const width = Math.min(expanded ? 330 : adjustable ? 62 : 32, Math.max(0,view.innerWidth - 20));
  const below = view.innerHeight - rect.bottom - 18;
  const above = rect.top - 18;
  const up = below < (expanded ? 343 : 32) && above > below;
  const space = up ? above : below;
  const height = Math.max(expanded ? 96 : 32, space);
  const side = up ? "bottom" : "top";
  host.style.width = width + "px";
  host.style.left = Math.round(Math.min(view.innerWidth - width - 10, Math.max(10,rect.right - width))) + "px";
  host.style.removeProperty(up ? "top" : "bottom");
  host.style[side] = Math.max(10, Math.round(view.innerHeight - height - 10)) + "px";
  host.style.setProperty("--room", Math.max(28,height - 64) + "px");
}

type Draft = {text: string; target: TargetLanguage; edit?: string};
const wording = (draft: Draft) => draft.edit ?? draft.text;

function icon(doc: Document, shape: string) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg","svg");
  const path = doc.createElementNS(svg.namespaceURI,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  path.setAttribute("d",shape);
  svg.append(path);
  return svg;
}

/** Only the first explicit request for a second wording calls the model.
 * Copy, replace and comparison always use the currently displayed draft. */
export function quickCard(doc: Document, source: QuickSource, options: {
  shortcut: string;
  dismiss(): void;
  select(next?: QuickSource): void;
  request(polish: boolean): void;
  openSettings(draft?: TermDraft): Promise<void>;
}) {
  const {shortcut, dismiss, request, openSettings} = options;
  const host = doc.createElement("div");
  host.dataset.folioUi = "selection";
  const style = doc.createElement("style");
  style.textContent = css;
  const box = doc.createElement("section");
  const root = host.attachShadow({mode:"closed"});
  root.append(style,box);
  doc.documentElement.append(host);

  function button(label: string, name: string, action: (b: HTMLButtonElement) => void) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = name;
    b.setAttribute("aria-label", name);
    b.addEventListener("mousedown", event => event.preventDefault());
    b.addEventListener("click", e => { if (e.isTrusted) action(b); });
    return b;
  }
  const bar = doc.createElement("div");
  const label = doc.createElement("span");
  const close = button("×","关闭",dismiss);
  close.className = "close";
  const extent = source.extent;
  const resize = extent && button("",extent.expanded ? "恢复选区" : "选中整句",() => options.select(extent.toggle()));
  if (resize) resize.append(icon(doc,extent.expanded
    ? "M2 12h7m-4-4 4 4-4 4m17-4h-7m4-4-4 4 4 4"
    : "M3 12h18M8 7l-5 5 5 5m8-10 5 5-5 5"));
  const result = doc.createElement("p");
  result.dir = "auto";
  result.setAttribute("role","status");
  let cancelEdit: (() => void) | undefined;
  let first: Draft | undefined;
  let second: Draft | undefined;
  function fit() {
    const rect = source.rect();
    if (!cancelEdit && (rect.bottom < 0 || rect.top > doc.defaultView!.innerHeight)) return dismiss();
    place(host,rect,box.classList.contains("open"),!!source.extent);
  }
  function begin() {
    const refocus = doc.activeElement === host;
    box.className = "open";
    label.textContent = first ? "精译中" : "Folio";
    bar.replaceChildren(label,close);
    result.textContent = first ? wording(first) : "";
    result.setAttribute("aria-busy","true");
    box.replaceChildren(bar,result);
    if (refocus) close.focus({preventScroll:true});
    fit();
  }
  async function copy(b: HTMLButtonElement, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = "已复制";
    } catch {
      // The user can also select inside the result on non-secure pages.
      if (b.isConnected) b.textContent = "手动复制";
    }
  }
  function progress({text,target}: Draft) {
    label.textContent = LANGUAGES[target].label;
    result.textContent = text;
    result.lang = target;
  }
  function edit(draft: Draft, retry: boolean) {
    const input = doc.createElement("textarea");
    input.value = wording(draft);
    input.setAttribute("aria-label","修改译文");
    input.spellcheck = false;
    input.autocomplete = "off";
    input.dir = "auto";
    input.lang = draft.target;
    const cancel = () => present(draft,retry);
    const save = () => {
      if (!input.value.trim()) return;
      draft.edit = input.value === draft.text ? undefined : input.value;
      cancel();
    };
    cancelEdit = cancel;
    const done = button("完成","完成修改",save);
    done.className = "primary";
    label.textContent = LANGUAGES[draft.target].label;
    bar.replaceChildren(label,button("取消","取消修改",cancel),done);
    const sourceText = source.text.trim();
    if (termPart(sourceText)) {
      const term = button("术语 ↗","在术语表中打开", b => {
        const target = input.value.trim();
        if (!termPart(target)) return;
        b.disabled = true;
        void openSettings({source:sourceText,target}).catch(() => {
          label.textContent = "打开失败";
        }).finally(() => { b.disabled = !termPart(input.value.trim()); });
      });
      term.disabled = !termPart(input.value.trim());
      input.addEventListener("input", () => { term.disabled = !termPart(input.value.trim()); });
      label.after(term);
    }
    if (draft.edit) label.after(button("还原","还原模型译文",() => {
      input.value = draft.text;
      input.dispatchEvent(new Event("input"));
      input.focus({preventScroll:true});
    }));
    result.replaceWith(input);
    input.oninput = () => { done.disabled = !input.value.trim(); };
    input.onkeydown = event => {
      event.stopPropagation();
      if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        save();
      }
    };
    input.focus({preventScroll:true});
  }
  function present(draft: Draft, retry = false) {
    const refocus = !!cancelEdit || doc.activeElement === host;
    if (cancelEdit) box.replaceChildren(bar,result);
    cancelEdit = undefined;
    const text = wording(draft);
    progress({ text, target:draft.target });
    result.removeAttribute("aria-busy");
    bar.replaceChildren(label,close);
    // An ambiguous word often only becomes apparent after reading it.
    // Don't discard a correction or a comparison when changing the range.
    if (resize && !draft.edit && !second && !retry) close.before(resize);
    if (retry) {
      label.textContent = "精译未完成";
      close.before(button("重试","重新精译",()=>request(true)));
    } else if (!second) {
      close.before(button("精译","重新精译",()=>request(true)));
    } else if (first && (wording(first) !== wording(second) || first.target !== second.target || first.edit || second.edit)) {
      const showFirst = draft === second;
      const other = showFirst ? first : second;
      const name = showFirst ? "初译" : "精译";
      close.before(button(name,"查看" + name,()=>present(other)));
    }
    const editButton = button("","修改译文",()=>edit(draft,retry));
    editButton.append(icon(doc,"m16 4 4 4M4 20l4.6-1L21 6.6 17.4 3 5 15.4 4 20Z"));
    close.before(editButton,button("复制","复制译文",b => void copy(b,text)));
    const replace = source.replace;
    if (replace) close.before(button("替换","替换原文",() => {
      const failure = replace(text);
      if (failure) label.textContent = failure;
      else dismiss();
    }));
    if (refocus) editButton.focus({preventScroll:true});
  }
  function done(draft: Draft, polish: boolean) {
    if (polish) second = draft;
    else first = draft;
    present(draft);
  }
  function failed(error: unknown) {
    if (first) return present(first,true);
    label.textContent = "Folio";
    const reason = pageError(publicError(error));
    result.textContent = reason.message;
    const action = settingsAction(reason);
    if (action) close.before(button(action,action,() => {
      void openSettings().catch(() => { label.textContent = "请刷新页面"; });
    }));
    result.removeAttribute("aria-busy");
    close.before(button("重试","重新翻译",()=>request(false)));
  }
  box.append(button("译", "翻译选文　"+shortcut, () => request(false)));
  if (resize) box.append(resize);
  place(host,source.rect(),false,!!resize);
  const focus = () => box.querySelector("button")?.focus({preventScroll:true});
  return {host, focus, begin, progress, done, failed, fit, editing: () => !!cancelEdit, cancel: () => cancelEdit?.()};
}
