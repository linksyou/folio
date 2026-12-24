import { RenderBudget } from "../render-budget.js";
import type { Correction } from "./term-changes.js";
import { restoreProtectedText } from "../../shared/protected-text.js";
import { editedTranslation, editorTokens, FileError, readingSource, type ReadingFile } from "./document.js";
import { passageSuggestion, type ReviewProfile } from "./reader-suggestion.js";
import type { ReadingPassages } from "./reader-passages.js";
import { restoreDialogFocus, required as element } from "../ui.js";

export function readerEditor(view: ReadingPassages, completed: Map<number, string>,
  current: () => ReadingFile | undefined, profile: () => ReviewProfile | undefined,
  changed: (changes: Correction[]) => void, pin: (action: () => void) => void) {
  const dialog = element<HTMLDialogElement>("editor");
  const form = element<HTMLFormElement>("editor-form");
  const input = element<HTMLTextAreaElement>("edit-text");
  const error = element("edit-error");
  const source = element("edit-source");
  const undo = element("undo-edit");
  const suggestion = passageSuggestion(dialog, input);
  let trigger: HTMLButtonElement | undefined;
  let initialText = "";
  const dirty = () => dialog.open && input.value !== initialText;
  const originals = new Map<number, string>();

  // A manual correction and a whole-document replacement have one history.
  // Commit the model in one turn, yielding only while repainting large batches.
  async function apply(changes: Correction[]) {
    for (const {index, before, after} of changes) {
      const initial = originals.get(index) ?? before;
      if (after === initial) originals.delete(index);
      else originals.set(index, initial);
      completed.set(index, after);
    }
    const budget = new RenderBudget();
    let cursor = 0;
    while (cursor < changes.length) {
      let pause: Promise<void> | undefined;
      pin(() => {
        while (cursor < changes.length) {
          const {index, after} = changes[cursor++];
          view.rows[index].toggleAttribute("data-edited", originals.has(index));
          view.update(index, after, "done", view.outputs[index]!.lang);
          pause = budget.checkpoint();
          if (pause) break;
        }
      });
      if (pause) await pause;
    }
    changed(changes);
  }

  element("passages").addEventListener("click", event => {
    const action = (event.target as Element).closest<HTMLButtonElement>(".edit-action");
    const file = current();
    if (!action || !file) return;
    if (dialog.open) {
      input.focus();
      return;
    }
    trigger = action;
    const index = Number(action.parentElement!.dataset.index);
    const part = file.passages[index];
    const previous = completed.get(index)!;
    const initial = originals.get(index) ?? previous;
    error.hidden = true;
    source.textContent = readingSource(part);
    input.value = initialText = restoreProtectedText(previous, editorTokens(part));
    element("edit-note").textContent = part.protected.some(p => !p.text) ? "‹ › 内保留原格式" : part.protected.length ? "保留标记和代码" : "";
    suggestion.open(file, index, profile());
    undo.hidden = previous === initial;
    undo.onclick = () => {
      suggestion.reset();
      input.value = restoreProtectedText(initial, editorTokens(part));
      error.hidden = true;
      input.focus();
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (file !== current()) return;
      try {
        const reverted = previous !== initial && input.value === restoreProtectedText(initial, editorTokens(part));
        const next = editedTranslation(part, input.value, reverted ? initial : previous);
        if (previous === next) { dialog.close(); return; }
        void apply([{ index, before: previous, after: next }]);
        dialog.close();
      } catch (cause) {
        error.textContent = cause instanceof FileError ? cause.message : "暂时无法保存修改。";
        error.hidden = false;
        input.focus();
      }
    };
    // Keep the translation's place in the text flow, including the active cue.
    view.rows[index].append(dialog);
    dialog.show();
    input.rows = Math.max(2, Math.min(9, Math.ceil(input.value.length / 28)));
    input.focus({ preventScroll: true });
    dialog.scrollIntoView({ block: "nearest" });
    input.setSelectionRange(input.value.length, input.value.length);
  });
  element("cancel-edit").onclick = () => dialog.close();
  dialog.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    suggestion.close();
    document.body.append(dialog);
    restoreDialogFocus(dialog, trigger);
    trigger = undefined;
    initialText = "";
    form.reset();
    source.textContent = "";
    form.onsubmit = undo.onclick = null;
  };
  return { dialog, originals, dirty, apply };
}
