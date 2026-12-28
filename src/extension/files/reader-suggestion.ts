import { publicError } from "../../shared/errors.js";
import { pageError, settingsAction } from "../../shared/page-feedback.js";
import { restoreProtectedText } from "../../shared/protected-text.js";
import { FILE_PORT, ReadingSession, type ReadingPreferences } from "../reading-channel.js";
import { required as el } from "../ui.js";
import { displayText, editedTranslation, editorTokens, type ReadingFile } from "./document.js";
import { translateFile } from "./translate.js";

export type ReviewProfile = Pick<ReadingPreferences, "target" | "revision">;

/** A suggestion is temporary. Only the editor's normal Save can update
 * the reader, captions, book or download. Never send a handwritten draft. */
export function passageSuggestion(dialog: HTMLDialogElement, input: HTMLTextAreaElement) {
  const action = el<HTMLButtonElement>("refine-edit");
  const panel = el("edit-offer");
  const preview = el("offer-text");
  const adopt = el<HTMLButtonElement>("adopt-edit");
  let pending: ReadingSession | undefined;
  let undo: (() => void) | undefined;

  function label(text: string, description: string) {
    action.textContent = text;
    action.title = description;
    action.setAttribute("aria-label", description);
  }
  function reset() {
    pending?.close();
    pending = undefined;
    undo = undefined;
    adopt.onclick = null;
    adopt.hidden = panel.hidden = true;
    preview.textContent = "";
    panel.removeAttribute("aria-busy");
    action.setAttribute("aria-expanded", "false");
    label("精译", "精译此段，使用模型额度");
  }
  function close() {
    reset();
    action.onclick = null;
    action.hidden = true;
  }
  function show(text: string) {
    preview.textContent = text;
    panel.hidden = false;
    action.setAttribute("aria-expanded", "true");
  }
  function offer(text: string, value: string) {
    if (value === input.value) return show("与当前译文相同");
    show(text);
    adopt.hidden = false;
    adopt.onclick = () => {
      const { value: draft, selectionStart, selectionEnd } = input;
      reset();
      input.value = value;
      el("edit-error").hidden = true;
      input.focus();
      undo = () => {
        input.value = draft;
        input.focus();
        input.setSelectionRange(selectionStart, selectionEnd);
      };
      label("撤销", "撤销采用，恢复之前的草稿");
    };
  }

  async function suggest(file: ReadingFile, index: number, profile: ReviewProfile) {
    const part = file.passages[index];
    let session: ReadingSession;
    try {
      session = pending = new ReadingSession(part.cue ? FILE_PORT + ":subtitle" : FILE_PORT);
    } catch {
      label("收起", "收起精译结果");
      return show("连接已断开");
    }
    const current = () => pending === session && dialog.open;
    label("停止", "停止精译");
    panel.setAttribute("aria-busy", "true");
    try {
      const preferences = await session.ready;
      if (!current()) return;
      preview.lang = profile.target;
      if (!preferences.useContext) return show("本地程序需更新");
      if (profile.revision !== preferences.revision || profile.target !== preferences.target) {
        return show("设置已变，请先更新全文");
      }
      await translateFile(file, session, {
        completed: new Map(), visible: new Set([index]), retrySingles: true, polish: true, only: index, current,
        update(_, text, state) {
          if (!current()) return;
          if (state === "failed") return show("已保留原稿");
          if (state === "preview") return show(displayText(part, text, true));
          if (state !== "done") return show("无需翻译");
          const value = restoreProtectedText(text, editorTokens(part));
          try {
            if (editedTranslation(part, value, text) === text) return offer(displayText(part, text), value);
          } catch { /* Do not offer an ambiguous or uneditable marker sequence. */ }
          show("格式有变，已保留原稿");
        },
      });
    } catch (error) {
      const reason = pageError(publicError(error));
      if (current()) show(settingsAction(reason) ? reason.message : "已保留原稿");
    } finally {
      session.close();
      if (current()) {
        pending = undefined;
        panel.removeAttribute("aria-busy");
        label("收起", "收起精译结果");
        if (preview.scrollHeight > preview.clientHeight) preview.tabIndex = 0;
        else preview.removeAttribute("tabindex");
        if (document.activeElement === action) panel.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function open(file: ReadingFile, index: number, profile?: ReviewProfile) {
    close();
    if (!profile) return;
    action.hidden = false;
    action.onclick = () => {
      if (pending || !panel.hidden || undo) {
        undo?.();
        reset();
      } else void suggest(file, index, profile);
    };
  }
  input.addEventListener("input", () => { if (undo) reset(); });
  window.addEventListener("pagehide", reset);
  return { open, reset, close };
}
