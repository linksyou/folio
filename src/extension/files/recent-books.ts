import type { Book } from "./shelf-store.js";

interface Actions {
  press: (id: string) => void;
  cancel: () => void;
  open: (id: string) => Promise<void>;
  remove: (id: string, index: number) => Promise<void>;
}

function label(book: Book, read: HTMLButtonElement) {
  const split = book.name.lastIndexOf(".");
  const mark = document.createElement("span");
  mark.className = "book-format";
  mark.setAttribute("aria-hidden", "true");
  const suffix = split > 0 ? book.name.slice(split + 1).toUpperCase() : "";
  mark.textContent = suffix === "MARKDOWN" ? "MD" : suffix;
  const name = document.createElement("bdi");
  name.textContent = split > 0 ? book.name.slice(0, split) : book.name;
  read.setAttribute("aria-label", book.name);
  read.title = book.name;
  read.append(mark, name);
  const position = book.position;
  if (!book.passageCount || !position || position.top || position.index < 1) return;
  const value = Math.min(100, (position.index + position.fraction) * 100 / book.passageCount);
  const unit = suffix === "SRT" || suffix === "VTT" ? "条" : "段";
  const caption = "读到第 " + (position.index + 1) + " " + unit;
  read.title += " · " + caption;
  read.setAttribute("aria-description", caption);
  const progress = document.createElement("span");
  progress.className = "book-spot";
  progress.setAttribute("aria-hidden", "true");
  progress.style.setProperty("--read", value + "%");
  read.append(progress);
}

function button(style: string, text?: string) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = style;
  if (text) b.textContent = text;
  return b;
}

/** Keep one confirmation at a time. All filenames go into text nodes. */
export function recentBooks(items: Book[], actions: Actions, current?: string) {
  let dismiss: (() => void) | undefined;
  return items.map((book, index) => {
    const row = document.createElement("div");
    const read = button("quiet book-open");
    label(book, read);
    if (book.id === current) {
      read.setAttribute("aria-current", "true");
      read.disabled = true;
      const here = document.createElement("span");
      here.className = "reading-here";
      here.textContent = "在读";
      row.append(read, here);
      return row;
    }
    read.onpointerdown = event => {
      if (event.isPrimary && event.button === 0) actions.press(book.id);
    };
    read.onkeydown = event => {
      if (event.key === " " && !event.repeat) actions.press(book.id);
    };
    read.onblur = read.onpointercancel = read.onpointerleave = actions.cancel;
    read.onclick = async () => {
      if (read.hasAttribute("aria-busy")) return;
      dismiss?.();
      read.setAttribute("aria-busy", "true");
      try { await actions.open(book.id); }
      finally { read.removeAttribute("aria-busy"); }
    };

    const remove = button("icon-button book-remove");
    remove.setAttribute("aria-label", "从本机移除 " + book.name);
    remove.title = "移除本机副本和译文";
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16m-11 0V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg>';
    remove.onclick = () => {
      dismiss?.();
      const cancel = button("text-button", "取消");
      const confirm = button("danger-text", "移除副本");
      confirm.title = remove.title;
      confirm.setAttribute("aria-label", "移除 " + book.name + " 的本机副本和译文");
      const events = new AbortController();
      const hide = () => {
        if (dismiss === hide) dismiss = undefined;
        events.abort();
        cancel.remove();
        confirm.remove();
        remove.hidden = read.disabled = false;
      };
      dismiss = hide;
      cancel.onclick = () => { hide(); remove.focus(); };
      confirm.onclick = async () => {
        dismiss = undefined;
        events.abort();
        confirm.disabled = cancel.disabled = true;
        try { await actions.remove(book.id, index); }
        finally { hide(); }
      };
      row.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); cancel.click(); }
      }, {signal: events.signal});
      row.addEventListener("focusout", event => {
        if (event.relatedTarget instanceof Node && !row.contains(event.relatedTarget)) hide();
      }, {signal: events.signal});
      document.addEventListener("pointerdown", event => {
        if (!row.contains(event.target as Node)) hide();
      }, {signal: events.signal});
      remove.hidden = read.disabled = true;
      row.append(cancel, confirm);
      cancel.focus();
    };
    row.append(read, remove);
    return row;
  });
}
