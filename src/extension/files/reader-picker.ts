import { required as el } from "../ui.js";

interface ReaderPicker {
  load(file: File, clip?: File): Promise<void>;
  pair(clip: File): void;
  format(): string | undefined;
  blocked(): boolean;
  busy(): boolean;
  saved(): boolean;
  error(message?: string): void;
}

const subtitle = (file: File) => /\.(srt|vtt)$/iu.test(file.name);
const video = (file: File) => !subtitle(file) && (file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|ogv|mkv|avi)$/iu.test(file.name));

export function readerPicker({ load, pair, format, blocked, busy, saved, error }: ReaderPicker) {
  const pick = el<HTMLInputElement>("file");
  const media = el<HTMLInputElement>("media-file");
  const warning = el<HTMLDialogElement>("replace");
  const accept = pick.accept;
  const formats = el("formats").textContent;
  let pending: File | undefined;

  // A movie is a local playback companion. Keep the File in this tab only,
  // and create its object URL after the corresponding subtitles have opened.
  function chooseClip(clip?: File) {
    pending = clip;
    pick.accept = clip ? ".srt,.vtt" : accept;
    el("welcome-title").textContent = clip ? "视频字幕" : "翻译文件";
    el("formats").textContent = clip ? "请配对 SRT 或 VTT 字幕，视频不会自动转写" : formats;
    const name = el("clip-name");
    name.textContent = name.title = clip?.name ?? "";
    el("chosen-clip").hidden = !clip;
    el("sample").hidden = !!clip;
    el("choose-label").textContent = clip ? "选择字幕" : "选择文件";
    el("welcome").classList.toggle("with-clip", !!clip);
  }

  function open(files: File[]) {
    if (!files.length || warning.open || blocked()) return;
    const clip = files.find(video);
    if (files.length === 1 && clip) {
      if (!el("opening").hidden) return;
      error();
      const active = format();
      if (!active) chooseClip(clip);
      else if (active === "srt" || active === "vtt") pair(clip);
      else error("请同时选择视频和字幕");
      return;
    }
    if (files.length === 1) {
      if (pending && !subtitle(files[0])) return error("请选择 SRT 或 VTT 字幕");
      void load(files[0], pending);
      return;
    }
    const track = files.find(file => file !== clip && subtitle(file));
    if (files.length === 2 && track && clip) void load(track, clip);
    else error("请选择一份文件，或一个视频和一份字幕");
  }

  el("forget-clip").onclick = () => {
    chooseClip();
    error();
    el("choose").focus();
  };
  el("pair").onclick = () => media.click();
  media.onchange = () => {
    const clip = media.files?.[0];
    media.value = "";
    if (clip && el("opening").hidden && !blocked() && !warning.open) pair(clip);
  };
  for (const id of ["choose", "change-file"]) el(id).onclick = () => pick.click();
  pick.onchange = () => {
    const files = Array.from(pick.files ?? []);
    pick.value = "";
    open(files);
  };
  el("sample").onclick = () => void load(new File([
    "# A morning on the lake\n\nBefore sunrise, the lake was the colour of a pencil line.\n\n",
    "We sat on the wooden pier, listening to the water. On the far shore, someone opened a window.\n\n",
    "By the time the light reached us, the first ferry was already halfway across.",
  ], "Folio · The Lake.md", { type: "text/markdown" }));
  const overlay = document.querySelector(".drop-overlay")!;
  overlay.prepend(document.querySelector(".leaves")!.cloneNode(true));
  function endDrag() { document.body.classList.remove("dragging"); }
  document.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!warning.open && !blocked()) document.body.classList.add("dragging");
  });
  document.addEventListener("dragleave", event => { if (!event.relatedTarget) endDrag(); });
  document.addEventListener("dragend", endDrag);
  window.addEventListener("blur", endDrag);
  document.addEventListener("drop", event => {
    endDrag();
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    open(Array.from(event.dataTransfer.files));
  });

  async function confirm(settingsChanged = false, refine = false, edits: "keep" | "replace" | "none" = "none") {
    if (warning.open) return false;
    let note = "请先下载要保留的译文。";
    if (busy()) note = saved() ? "将停止翻译，进度保留在本机。" : "将停止翻译，未保存的译文会丢失。";
    if (settingsChanged) {
      note = "将重新请求模型，完成后替换译文。";
      if (edits === "keep") note = "保留手动校对。其余段落将重新请求模型。";
      if (edits === "replace") note = "更换语言会替换手动校对，请先下载原稿。";
    }
    el("replace-title").textContent = refine ? "重新精译全文？" : settingsChanged ? "按新设置重新翻译？" : "换一份文件？";
    el("replace-note").textContent = note;
    el("confirm").textContent = refine ? "精译" : settingsChanged ? "重新翻译" : "换文件";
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
  return { confirm, clear() { if (pending) chooseClip(); }, get warning() { return warning.open; } };
}
