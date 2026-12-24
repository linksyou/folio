import { required as el } from "../ui.js";
import { downloadFile } from "./download.js";
import { FileError } from "./document.js";

type Export = Omit<Parameters<typeof downloadFile>[0], "signal" | "progress">;

export function readerExport(save: HTMLButtonElement, onError: (message: string) => void) {
  const cancel = el("cancel-export");
  const actions = el("file-actions");
  let writing: AbortController | undefined;
  const abort = () => writing?.abort();
  cancel.onclick = abort;
  function progress(page: number, n: number) {
    cancel.textContent = `${page} / ${n}  ×`;
    cancel.hidden = false;
    actions.inert = true;
    actions.classList.add("exporting");
  }

  async function write(data: Export) {
    if (writing) return false;
    const controller = writing = new AbortController();
    save.disabled = true;
    save.setAttribute("aria-busy", "true");
    try {
      // Freeze partial translations so later edits cannot change the export.
      await downloadFile({...data, translations:new Map(data.translations), progress, signal:controller.signal});
      return true;
    } catch (e) {
      if (!controller.signal.aborted) onError(e instanceof FileError ? e.message : "下载失败，请重试。");
      return false;
    } finally {
      cancel.hidden = true;
      actions.inert = false;
      actions.classList.remove("exporting");
      save.disabled = false;
      save.removeAttribute("aria-busy");
      writing = undefined;
    }
  }
  return {get busy() { return !!writing; }, write, abort};
}
