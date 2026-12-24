import { LANGUAGES, type TargetLanguage } from "../../shared/languages.js";
import { announce, required as el } from "../ui.js";
import type { ReadingFile } from "./document.js";

interface Status {
  file: ReadingFile;
  total: number;
  completed: number;
  revising?: number;
  failed: number;
  edited: number;
  target?: TargetLanguage;
  firstMs?: number;
  busy: boolean;
  opening: boolean;
  attempted: boolean;
  bilingual: boolean;
  playing: boolean;
  review: boolean;
}

export function readerToolbar() {
  const menu = el<HTMLDetailsElement>("file-menu");
  const main = el("reading");
  const progress = el<HTMLProgressElement>("completion");
  const start = el<HTMLButtonElement>("translate");
  const save = el<HTMLButtonElement>("download");
  const settings = () => void chrome.runtime.openOptionsPage();
  el("reader-options").onclick = el("file-settings").onclick = settings;
  document.addEventListener("pointerdown", event => {
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });
  document.addEventListener("focusin", event => {
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });
  menu.addEventListener("click", event => {
    if ((event.target as Element).closest("button")) menu.open = false;
  });
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open) return;
    menu.open = false;
    menu.querySelector("summary")!.focus();
    event.preventDefault();
  });

  function open(name: string) {
    el("filename").textContent = el("filename").title = name;
    el("document-name").textContent = name;
    el("reading-title").textContent = name;
    document.title = name + " · Folio";
    menu.open = false;
    el("reader-options").hidden = true;
    el("file-actions").hidden = menu.hidden = el("change-file").hidden = main.hidden = false;
  }

  function render(s: Status) {
    const revising = s.revising !== undefined;
    const done = !revising && s.total > 0 && s.completed === s.total;
    const translated = s.revising ?? s.completed;
    const captions = s.file.format === "srt" || s.file.format === "vtt";
    const unit = captions ? "条" : "段";
    const position = el("file-progress");
    const amount = (revising ? "重译 " : "") + (s.attempted ? translated + " / " : "") + s.total + " " + unit;
    announce(position, amount);
    position.title = s.firstMs === undefined ? "" : `首${unit} ${s.firstMs} 毫秒`;
    el("target").textContent = s.target ? LANGUAGES[s.target].label : "本机预览";
    const live = el("live-progress");
    live.hidden = done || !!s.failed;
    announce(live, s.attempted ? amount : el("target").textContent ?? "");
    const failure = el("next-failed");
    failure.hidden = !s.failed;
    if (s.failed) {
      el("failed-count").textContent = `${s.failed} ${unit}`;
      failure.setAttribute("aria-label", failure.title = `${s.failed} ${unit}未译，查看下一处`);
    }
    el("term-open").hidden = s.opening || s.busy || !s.completed;
    el("edits").hidden = !s.edited;
    el("edits").textContent = `已改 ${s.edited} ${unit}`;
    start.hidden = done;
    start.disabled = s.opening;
    start.textContent = s.busy ? "停止" : s.failed ? "重试" : s.attempted ? "继续" : "翻译";
    save.hidden = !done;
    el("download-partial").hidden = revising || done || !s.completed;
    el("download-text").hidden = revising || (!s.file.archive && !s.file.pdf) || !s.completed;
    const format = s.file.pdf ? "可打印 HTML" : s.file.archive?.format.toUpperCase() ?? s.file.format.toUpperCase();
    save.title = (s.bilingual ? "下载双语版" : "下载译文") + " · " + format;
    save.setAttribute("aria-label", save.title);
    el("polish-file").hidden = !done || !s.review || s.busy;
    progress.hidden = done || !s.attempted;
    progress.max = s.total;
    progress.value = translated;
    el("pair").hidden = !captions || s.playing;
    el("file-note").textContent = s.file.note || "";
    el("local-media").hidden = !s.playing;
    main.classList.toggle("with-video", s.playing);
  }
  return { render, open, start, save };
}
