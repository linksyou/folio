import { LANGUAGES, type TargetLanguage } from "../shared/languages.js";
import { pageError } from "../shared/page-feedback.js";
import { publicError } from "../shared/errors.js";
import { readDisplayMode } from "./display-settings.js";
import { displayText, editedTranslation, exportFile, FileError, readingSource, type ReadingFile } from "./files/document.js";
import { restoreProtectedText } from "../shared/protected-text.js";
import { LocalPlayer } from "./files/local-player.js";
import { openFile } from "./files/open.js";
import { translateFile } from "./files/translate.js";
import { FILE_PORT, ReadingSession } from "./reading-channel.js";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pick = el<HTMLInputElement>("file");
const media = el<HTMLInputElement>("media-file");
const main = el("reading");
const article = el("passages");
const progress = el<HTMLProgressElement>("completion");
const start = el<HTMLButtonElement>("translate");
const save = el<HTMLButtonElement>("download");
const errorBox = el("file-error");
const warning = el<HTMLDialogElement>("replace");
const editor = el<HTMLDialogElement>("editor");
const editAction = el<HTMLTemplateElement>("edit-action");
const drafts = new Map<number, string>();
const video = document.querySelector("video")!;
let activeCues: number[] = [];
const player = new LocalPlayer(video, ids => {
  for (const i of activeCues) rows[i]?.removeAttribute("aria-current");
  for (const i of ids) rows[i]?.setAttribute("aria-current", "true");
  activeCues = ids;
});
let file: ReadingFile | undefined;
let name = "";
let opening: AbortController | undefined;
let current: ReadingSession | undefined;
let revision: string | undefined;
let target: TargetLanguage | undefined;
let count = 0;
let attempted = false;
let bilingual = true;
let firstMs: number | undefined;
const completed = new Map<number, string>();
const visible = new Set<number>();
const failed = new Set<number>();
const rows: HTMLElement[] = [];
const outputs: HTMLElement[] = [];
const observe = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const i = Number((entry.target as HTMLElement).dataset.index);
    if (rows[i] !== entry.target) continue;
    if (entry.isIntersecting) visible.add(i);
    else visible.delete(i);
  }
});

function error(message = "") {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

let renderFrame = 0;
function scheduleRender() {
  if (!renderFrame) renderFrame = requestAnimationFrame(render);
}

function render() {
  if (renderFrame) cancelAnimationFrame(renderFrame);
  renderFrame = 0;
  if (!file) return;
  const done = count > 0 && completed.size === count;
  const busy = !!current;
  const isSubtitles = file.format === "srt" || file.format === "vtt";
  const details = [`${completed.size} / ${count}${isSubtitles ? " 条" : " 段"}`];
  if (failed.size) details.push(`${failed.size} 段失败`);
  if (firstMs !== undefined) details.push(`首段 ${firstMs} 毫秒`);
  el("target").textContent = target ? `译为${LANGUAGES[target].label}` : "本机预览";
  el("file-progress").textContent = details.join(" · ");
  el("bilingual").setAttribute("aria-pressed", String(bilingual));
  el("bilingual").textContent = bilingual ? "双语" : "仅译文";
  el("bilingual").setAttribute("aria-label", bilingual ? "切换为仅译文" : "切换为双语");
  main.classList.toggle("only-translation", !bilingual);
  start.hidden = done;
  start.disabled = !!opening;
  start.textContent = busy ? "停止翻译" : failed.size ? "重试未完成" : attempted ? "继续翻译" : "开始翻译";
  save.hidden = !done;
  save.textContent = bilingual ? "下载双语版" : "下载译文";
  progress.hidden = done || !attempted;
  progress.max = count;
  progress.value = completed.size;
  el("pair").hidden = !isSubtitles || player.attached;
  el("file-note").hidden = attempted && !file.note;
  el("file-note").textContent = [file.note, attempted ? "" : "开始后仅发送可译文字，关闭页面前请下载。"].filter(Boolean).join(" ");
  el("local-media").hidden = !player.attached;
  main.classList.toggle("with-video", player.attached);
}

function buildRows(doc: ReadingFile) {
  observe.disconnect();
  drafts.clear();
  rows.length = outputs.length = 0;
  visible.clear();
  const fragment = document.createDocumentFragment();
  let group: DocumentFragment | HTMLDivElement = fragment;
  for (const [i, part] of doc.passages.entries()) {
    // A few offscreen groups are cheaper to lay out than thousands of
    // individual containment boundaries. Keep all text accessible to Find.
    if (doc.passages.length > 160 && i % 32 === 0) {
      group = document.createElement("div");
      group.className = "passage-group";
      group.style.containIntrinsicBlockSize = `auto ${Math.min(32, doc.passages.length - i) * 92}px`;
      fragment.append(group);
    }
    const row = document.createElement("section");
    row.className = part.cue ? "cue" : part.heading ? "heading" : part.code ? "code" : "passage";
    row.dataset.index = String(i);
    if (part.label) {
      const label = document.createElement(part.cue ? "button" : "small");
      label.className = "location";
      label.textContent = part.label;
      if (label instanceof HTMLButtonElement && part.cue) {
        label.disabled = true;
        label.addEventListener("click", () => player.seek(i));
      }
      row.append(label);
    }
    const source = document.createElement(part.heading ? "h2" : "p");
    source.className = "source";
    source.textContent = readingSource(part);
    const output = document.createElement("p");
    output.className = "result";
    row.append(source, output);
    group.append(row);
    rows.push(row);
    outputs.push(output);
    if (part.input) observe.observe(row);
  }
  article.replaceChildren(fragment);
}

function addEditAction(index: number) {
  const button = editAction.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
  button.setAttribute("aria-label", `修改第 ${index + 1} 段译文`);
  rows[index].append(button);
}

article.addEventListener("click", event => {
  const action = (event.target as Element).closest<HTMLButtonElement>(".edit-action");
  if (!action || !file || opening) return;
  const index = Number(action.parentElement!.dataset.index);
  const part = file.passages[index];
  const previous = completed.get(index)!;
  const initial = drafts.get(index) ?? previous;
  const input = el<HTMLTextAreaElement>("edit-text");
  const error = el("edit-error");
  error.hidden = true;
  el("edit-source").textContent = readingSource(part);
  input.value = restoreProtectedText(previous, part.protected);
  el("edit-note").textContent = (part.protected.length ? "请保留原有标记和代码。" : "")
    + "仅修改本页译文，下载时包含修改。";
  el("undo-edit").hidden = previous === initial;
  el("undo-edit").onclick = () => {
    input.value = restoreProtectedText(initial, part.protected);
    error.hidden = true;
    input.focus();
  };
  el<HTMLFormElement>("editor-form").onsubmit = event => {
    event.preventDefault();
    try {
      const next = editedTranslation(part, input.value);
      if (next === initial) drafts.delete(index);
      else drafts.set(index, initial);
      completed.set(index, next);
      rows[index].toggleAttribute("data-edited", next !== initial);
      outputs[index].textContent = displayText(part, next);
      if (part.cue) player.update(index, part, next, bilingual);
      editor.close();
    } catch (e) {
      error.textContent = e instanceof FileError ? e.message : "暂时无法保存修改。";
      error.hidden = false;
      input.focus();
    }
  };
  editor.showModal();
  input.setSelectionRange(input.value.length, input.value.length);
});
el("cancel-edit").onclick = () => editor.close();
editor.onclose = () => {
  if (editor.open) return;
  el<HTMLFormElement>("editor-form").reset();
  el("edit-source").textContent = "";
  el<HTMLFormElement>("editor-form").onsubmit = null;
  el("undo-edit").onclick = null;
};

function stop() {
  const old = current;
  current = undefined;
  old?.close();
  for (const row of article.querySelectorAll<HTMLElement>('[data-state="preview"]')) {
    outputs[Number(row.dataset.index)].textContent = "";
    delete row.dataset.state;
  }
  render();
}

function updatePlayer() {
  if (!file) return;
  for (const [i, part] of file.passages.entries()) {
    if (!part.cue) continue;
    rows[i].querySelector("button")!.disabled = !player.attached;
    player.update(i, part, completed.get(i), bilingual);
  }
  render();
}

async function confirmReplacement(settingsChanged = false) {
  if (warning.open) return false;
  el("replace-title").textContent = settingsChanged ? "按新设置重新翻译？" : "换一份文件？";
  el("replace-note").textContent = settingsChanged
    ? "语言、术语或模型有变化。重新翻译会替换已有译文。"
    : "当前翻译会停止。尚未下载的译文会丢失。";
  el("confirm").textContent = settingsChanged ? "重新翻译" : "换文件";
  // Resolve on the gesture. A queued "close" from a previous dialog must not
  // resolve a second request when a user immediately picks another file.
  return new Promise<boolean>(resolve => {
    warning.oncancel = () => resolve(false);
    warning.querySelector("form")!.onsubmit = event => {
      event.preventDefault();
      const replace = (event.submitter as HTMLButtonElement)?.value === "replace";
      warning.close();
      resolve(replace);
    };
    warning.showModal();
  });
}

async function load(next: File) {
  if (warning.open || editor.open) return;
  if ((current || completed.size) && !await confirmReplacement()) return;
  stop();
  opening?.abort();
  const controller = opening = new AbortController();
  error();
  el("welcome").hidden = true;
  el("opening").hidden = false;
  el("opening").textContent = "正在读取文件…";
  render();
  try {
    const result = await openFile(next, controller.signal, (page, total) => {
      if (opening === controller) el("opening").textContent = `读取 PDF · ${page} / ${total} 页`;
    });
    if (opening !== controller) return;
    player.reset();
    file = result;
    count = result.passages.filter(part => part.input).length;
    name = next.name;
    completed.clear();
    failed.clear();
    attempted = false;
    revision = undefined;
    firstMs = undefined;
    el("filename").textContent = name;
    el("filename").hidden = el("change-file").hidden = main.hidden = false;
    buildRows(result);
    window.scrollTo(0, 0);
  } catch (e) {
    if (opening !== controller) return;
    error(e instanceof FileError ? e.message : "文件读取失败，请换一份文件再试。");
  } finally {
    if (opening === controller) {
      opening = undefined;
      el("opening").hidden = true;
      el("welcome").hidden = !!file;
      render();
    }
  }
}

async function translate() {
  if (!file || opening || current || count === completed.size) return;
  const doc = file;
  const began = performance.now();
  const subtitle = doc.format === "srt" || doc.format === "vtt";
  const session = current = new ReadingSession(subtitle ? FILE_PORT + ":subtitle" : FILE_PORT);
  error();
  render();
  try {
    const preferences = await session.ready;
    if (current !== session) return;
    if (revision && revision !== preferences.revision && completed.size) {
      if (!await confirmReplacement(true) || current !== session) return;
      completed.clear();
      failed.clear();
      firstMs = undefined;
      buildRows(doc);
      updatePlayer();
    }
    target = preferences.target;
    revision = preferences.revision;
    attempted = true;
    const retrySingles = failed.size > 0;
    failed.clear();
    render();
    await translateFile(doc, session, { completed, visible, retrySingles, current: () => current === session,
      update(i, text, state, reason) {
        if (current !== session) return;
        const part = doc.passages[i];
        rows[i].dataset.state = state;
        const value = state === "failed" ? reason?.message : state === "skipped" ? "" : displayText(part, text, state === "preview");
        const output = outputs[i];
        output.textContent = value ?? "";
        output.lang = state === "failed" ? "zh-CN" : target ?? "";
        if (state === "failed") failed.add(i);
        if (value && (state === "done" || state === "preview")) firstMs ??= Math.round(performance.now() - began);
        if (state === "done") {
          addEditAction(i);
          if (part.cue) player.update(i, part, text, bilingual);
        }
        if (state === "done" || state === "failed") scheduleRender();
      },
    });;
    if (current === session && failed.size) error("部分内容未译出。重试只会处理未完成的段落。");
  } catch (e) {
    if (current === session) error(pageError(publicError(e)).message + "。请检查连接后继续。");
  } finally {
    if (current === session) stop();
  }
}

function download() {
  if (!file || completed.size !== count) return;
  try {
    const data = exportFile(file, completed, bilingual);
    const blob = new Blob([data], { type: file.format === "vtt" ? "text/vtt;charset=utf-8" : "text/plain;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${name.replace(/\.[^.]+$/u, "")}.${bilingual ? "双语" : target ?? "译文"}.${file.format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  } catch (e) { error(e instanceof FileError ? e.message : "下载失败，请重试。"); }
}

for (const id of ["choose", "change-file"]) el(id).onclick = () => pick.click();
pick.onchange = () => { const f = pick.files?.[0]; pick.value = ""; if (f) void load(f); };
el("reader-options").onclick = () => void chrome.runtime.openOptionsPage();
el("bilingual").onclick = () => { bilingual = !bilingual; updatePlayer(); };
start.onclick = () => current ? stop() : void translate();
save.onclick = download;
el("pair").onclick = () => media.click();
media.onchange = () => {
  const clip = media.files?.[0];
  media.value = "";
  if (!clip || !file) return;
  error();
  player.open(clip, file.passages);
  updatePlayer();
};
el("remove-media").onclick = () => { player.reset(); error(); updatePlayer(); };
video.onerror = () => {
  if (!player.attached) return;
  player.reset();
  updatePlayer();
  error("浏览器无法播放这个视频，请检查视频格式。字幕仍可单独翻译。");
};
document.addEventListener("dragover", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", event => { if (!event.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", event => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const f = event.dataTransfer?.files[0];
  if (f) void load(f);
});
window.addEventListener("pagehide", () => { stop(); player.reset(); opening?.abort(); });
void readDisplayMode().then(mode => { if (!file) bilingual = mode !== "translation-only"; }).catch(() => {});
void chrome.runtime.sendMessage({ type: "reader.status" }).then(reply => {
  if (reply?.ok && !current && !attempted) { target = reply.result.target; render(); }
}).catch(() => {});
