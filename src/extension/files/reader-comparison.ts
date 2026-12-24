import { PROTECTED_TOKEN } from "../../shared/protected-text.js";
import { restoreDialogFocus, required as el } from "../ui.js";
import type { ReadingFile } from "./document.js";
import { mathNode } from "./math-output.js";
import type { ReadingPassages } from "./reader-passages.js";

function keepVisible(button: HTMLButtonElement) {
  const text = button.parentElement!;
  const edge = text.getBoundingClientRect();
  const mark = button.getBoundingClientRect();
  if (mark.top < edge.top || mark.bottom > edge.bottom) {
    text.scrollTop += mark.top - edge.top - (text.clientHeight - mark.height) / 2;
  }
}

/** The comparison is local. Reuse the existing edit action and history so
 * jumping directly to a distant passage behaves like editing it in place. */
export function readerComparison(view: ReadingPassages, completed: Map<number, string>,
  current: () => ReadingFile | undefined, reveal: (row: HTMLElement) => void) {
  const modal = el<HTMLDialogElement>("equation-review");
  const open = el<HTMLButtonElement>("check-math");
  const prev = el<HTMLButtonElement>("math-prev");
  const next = el<HTMLButtonElement>("math-next");
  const source = el("math-source");
  const result = el("math-result");
  let indices: number[] = [];
  let position = 0;
  let last: number | undefined;

  function render() {
    open.hidden = !view.moved.size || !current();
    if (!open.hidden) el("math-total").textContent = `${view.moved.size} 段`;
  }

  function show(at: number) {
    const file = current();
    if (!file) return;
    position = (at + indices.length) % indices.length;
    const index = last = indices[position];
    const part = file.passages[index];
    const translation = completed.get(index)!;
    const tokens = part.readingTokens!;
    const ids = new Map(tokens.map(({token}, i) => [token, i]));
    const pairs = tokens.map((): HTMLButtonElement[] => []);
    const order = translation.match(PROTECTED_TOKEN)!;
    let selected = -1;

    function select(i: number) {
      if (selected >= 0) for (const button of pairs[selected]) button.setAttribute("aria-pressed", "false");
      selected = i;
      for (const button of pairs[i]) {
        button.setAttribute("aria-pressed", "true");
        keepVisible(button);
      }
    }
    function paint(box: HTMLElement, text: string) {
      box.replaceChildren();
      let offset = 0;
      for (const match of text.matchAll(PROTECTED_TOKEN)) {
        const i = ids.get(match[0])!;
        const button = document.createElement("button");
        button.textContent = tokens[i].text;
        button.dir = "ltr";
        button.setAttribute("aria-label", `公式 ${i + 1}，${tokens[i].text}`);
        button.setAttribute("aria-pressed", "false");
        button.onfocus = button.onclick = () => select(i);
        pairs[i].push(button);
        box.append(text.slice(offset, match.index), button);
        offset = match.index + match[0].length;
      }
      box.append(text.slice(offset));
      box.scrollTop = 0;
    }

    paint(source, part.input);
    paint(result, translation);
    prev.hidden = next.hidden = indices.length === 1;
    el("math-count").textContent = `${position + 1} / ${indices.length}`;
    if (!modal.open) modal.showModal();
    select(tokens.findIndex(({token}, i) => order[i] !== token));
    // Only original parser tokens go to the typesetter. Leave the literal
    // expression intact if it can't be typeset or the worker isn't available.
    view.compare({
      formulas: tokens.map(item => item.text),
      paint(markup) {
        for (const [i, raw] of markup.entries()) {
          const math = raw && mathNode(raw);
          if (math) for (const button of pairs[i]) button.replaceChildren(math.cloneNode(true));
        }
        for (const button of pairs[selected]) keepVisible(button);
      },
    });
  }

  open.onclick = () => {
    if (document.querySelector("#editor[open]")) return el("edit-text").focus();
    if (!current() || !view.moved.size || document.querySelector("dialog[open]")) return;
    indices = [...view.moved].sort((a, b) => a - b);
    show(last === undefined ? 0 : Math.max(0, indices.indexOf(last)));
  };
  prev.onclick = () => show(position - 1);
  next.onclick = () => show(position + 1);
  el("math-close").onclick = () => modal.close();
  modal.onkeydown = event => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing || next.hidden) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.target instanceof HTMLElement && event.target.scrollWidth > event.target.clientWidth + 1) return;
    event.preventDefault();
    const button = event.key === "ArrowLeft" ? prev : next;
    button.focus();
    button.click();
  };
  el("math-edit").onclick = () => {
    const index = indices[position];
    modal.close();
    reveal(view.rows[index]);
    view.editButton(index).click();
  };
  modal.onclose = () => {
    if (modal.open) return;
    view.compare();
    source.replaceChildren();
    result.replaceChildren();
    if (!document.querySelector("dialog[open]")) restoreDialogFocus(modal, document.querySelector<HTMLElement>("#file-menu summary")!);
  };
  return { render, dialog: modal, reset() { last = undefined; modal.close(); } };
}
