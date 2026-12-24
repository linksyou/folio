import { restoreDialogFocus, required as el } from "../ui.js";
import { displayText, FileError, type ReadingFile } from "./document.js";
import { canApply, findTerms, prepareCorrections, remainingTerms, termAt, type Correction, type TermMatches } from "./term-changes.js";

function snippet(file: ReadingFile, matches: TermMatches, cursor: number, value: string) {
  const { line, offset } = termAt(matches, cursor);
  const part = file.passages[line.index];
  const before = displayText(part, line.text.slice(0, offset));
  const after = displayText(part, line.text.slice(offset + matches.query.length));
  const from = document.createElement(value ? "del" : "mark");
  from.textContent = matches.query;
  const sample = el("term-sample");
  sample.replaceChildren(before.length > 32 ? "…" + Array.from(before.slice(-66)).slice(-28).join("") : before, from);
  if (value) {
    const to = document.createElement("ins");
    to.textContent = value;
    sample.append(to);
  }
  sample.append(after.length > 32 ? Array.from(after.slice(0, 66)).slice(0, 28).join("") + "…" : after);
}

export function readerTerms(current: () => ReadingFile | undefined, read: (index: number) => string | undefined,
  apply: (changes: Correction[]) => Promise<void>) {
  const dialog = el<HTMLDialogElement>("terms");
  const open = el<HTMLButtonElement>("term-open");
  const close = el<HTMLButtonElement>("term-close");
  const from = el<HTMLInputElement>("term-from");
  const to = el<HTMLInputElement>("term-to");
  const one = el<HTMLButtonElement>("term-one");
  const all = el<HTMLButtonElement>("term-all");
  const undo = el<HTMLButtonElement>("term-undo");
  const prev = el<HTMLButtonElement>("term-prev");
  const next = el<HTMLButtonElement>("term-next");
  const status = el("term-message");

  let matches: TermMatches | undefined;
  let history: Correction[] = [];
  let cursor = 0;
  let generation = 0;
  let busy = false;
  let finished = false;

  function message(text = "", error = false) {
    status.classList.toggle("problem", error);
    status.textContent = text;
    status.hidden = !text;
  }

  function render() {
    const file = current();
    const count = matches?.total ?? 0;
    const ready = !!count && !!to.value.trim() && to.value !== from.value;
    close.disabled = from.disabled = to.disabled = prev.disabled = next.disabled = undo.disabled = busy;
    one.disabled = busy || (!finished && !ready);
    one.textContent = finished ? "完成" : "替换";
    all.disabled = busy || !ready;
    all.hidden = prev.hidden = next.hidden = count < 2;
    undo.hidden = !history.length;
    el("term-matches").hidden = !count;
    if (file && matches && count) {
      el("term-count").textContent = count === 1 ? "1 处" : `${cursor + 1} / ${count}`;
      snippet(file, matches, cursor, ready ? to.value : "");
    }
  }

  async function scan(feedback = "") {
    const id = ++generation;
    matches = undefined;
    finished = false;
    message();
    render();
    const file = current();
    if (!file || !from.value.trim()) { message(feedback); return; }
    const active = () => dialog.open && id === generation && file === current();
    const result = await findTerms(file, from.value, read, active);
    if (!active() || !result) return;
    matches = result;
    cursor = 0;
    finished = !!feedback && !result.total;
    message(feedback || (matches.total ? "" : "未找到"));
    render();
  }

  async function commit(mode: "one" | "all" | "undo") {
    const file = current();
    if (!file || busy || !dialog.open) return;
    const reversing = mode === "undo";
    if (reversing ? !history.length : !matches?.total || one.disabled) return;
    busy = true;
    const count = mode === "all" ? matches!.total : 1;
    render();
    try {
      const changes = reversing ? history : await prepareCorrections(file, matches!, to.value,
        mode === "one" ? cursor : undefined);
      if (!changes.length || file !== current() || !canApply(changes, read)) {
        history = [];
        throw new FileError("译文已变化，请重新查找");
      }
      await apply(changes);
      history = reversing ? [] : changes.map(({index, before, after}) => ({index, before: after, after: before}));
      if (reversing) await scan("已撤销");
      else {
        matches = mode === "one" ? remainingTerms(matches!, cursor, changes[0]) : undefined;
        finished = !matches?.total;
        if (!finished && cursor >= matches!.total) cursor = 0;
        message(`已替换 ${count} 处`);
      }
    } catch (cause) {
      message(cause instanceof FileError ? cause.message : "暂时无法替换", true);
    } finally {
      busy = false;
      render();
      if (dialog.open) (one.disabled ? from : one).focus({preventScroll: true});
    }
  }

  function move(direction: number) {
    if (busy || !matches?.total) return;
    cursor = (cursor + direction + matches.total) % matches.total;
    message();
    render();
  }
  function show(term = "") {
    if (open.hidden || !current() || document.querySelector("dialog[open]")) return;
    if (!canApply(history, read)) history = [];
    if (term && term !== from.value) {
      from.value = term;
      to.value = "";
    }
    dialog.showModal();
    from.select();
    void scan();
  }

  open.onclick = () => show();
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    generation++;
    matches = undefined;
    el("term-sample").replaceChildren();
    restoreDialogFocus(dialog, document.querySelector<HTMLElement>("#file-menu summary")!);
  };
  dialog.onkeydown = event => {
    if (event.isComposing || event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.target === from && !to.value && !event.shiftKey) to.focus();
    else move(event.shiftKey ? -1 : 1);
  };
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || !event.altKey || !(event.metaKey || event.ctrlKey)
      || event.code !== "KeyF" || open.hidden || !current() || document.querySelector("dialog[open]")) return;
    const selection = window.getSelection();
    const text = selection?.anchorNode?.parentElement?.closest(".result") ? selection.toString().trim() : "";
    event.preventDefault();
    show(text.length <= from.maxLength && !text.includes("\n") ? text : "");
  });
  from.oninput = () => void scan();
  to.oninput = () => {
    if (finished) { void scan(); return; }
    if (matches?.total) message();
    render();
  };
  one.onclick = () => finished ? dialog.close() : void commit("one");
  all.onclick = () => void commit("all");
  undo.onclick = () => void commit("undo");
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  return {
    dialog, get busy() { return busy; },
    reset() {
      generation++;
      matches = undefined;
      from.value = to.value = "";
      history = [];
    },
  };
}
