import type { CaptionFile, VideoStatus } from "../shared/protocol.js";
import type { SiteStatus } from "./site-rules.js";
import { required, announce, send } from "./ui.js";

type Action = "status" | "start" | "stop" | "transcript" | "source" | "attach" | "detach";
const labels = { transcript:"文稿 · 估时", file:"本地字幕", youtube:"YouTube 字幕", bilibili:"哔哩哔哩字幕",
  native:"原生字幕", live:"实时字幕" };

export function popupVideo(site: () => SiteStatus | undefined, sync: () => void,
  explain: (error: {code:string; message:string}) => string) {
  const toggle = required<HTMLInputElement>("captions");
  const timing = required("video-timing");
  const info = required("video-info");
  const row = required("video-controls");
  const sourceButton = required<HTMLButtonElement>("caption-source");
  const transcript = required<HTMLButtonElement>("use-transcript");
  const attach = required<HTMLButtonElement>("add-caption");
  const input = required<HTMLInputElement>("local-caption");
  let revision = 0, pending = false;
  let last: VideoStatus | undefined;
  let picked: Promise<chrome.tabs.Tab[]> | undefined;
  let warning = "";

  function available() {
    toggle.disabled = pending || site()?.supported === false || !!site()?.blocked;
  }
  function show(message: string) {
    info.hidden = !message;
    announce(info, message);
  }
  async function action(op: Action, file?: CaptionFile) {
    if (op === "status" && (pending || site()?.supported === false)) return;
    const rev = ++revision;
    if (op !== "status") { pending = true; available(); warning = ""; }
    const result = await send<VideoStatus>(op === "attach"
      ? {type:"video.action",action:"attach",file:file!}
      : {type:"video.action",action:op});
    if (rev !== revision) return;
    pending = false;
    available();
    last = result.ok ? result.result : undefined;
    toggle.checked = last?.state === "waiting" || last?.state === "active";
    sync();
    sourceButton.hidden = !toggle.checked || !last?.canChooseSource;
    transcript.hidden = !toggle.checked || !last?.canOpenTranscript;
    attach.hidden = !toggle.checked || !last?.hasVideo;
    const local = last?.track === "file";
    announce(attach, local ? "移除字幕" : "载入字幕");
    attach.title = local ? "改用播放器字幕" : "本地 SRT 或 VTT，随播放翻译";
    if (op === "attach" && last && !local) warning = last.message || "字幕未载入";
    if (!result.ok && op !== "status") warning = explain(result.error);
    const source = last?.track && labels[last.track];
    const name = !last?.message || last.track && last.message === "等待对白" ? source : last.message;
    show(warning || (last?.canOpenTranscript && last.message === "可用视频文稿" ? "" : name ?? ""));
    row.hidden = !toggle.checked && info.hidden;
    const detail = last?.shown && last.firstMs !== undefined
      ? `字幕首条 ${last.firstMs} 毫秒 · 预译 ${last.readyOnTime ?? 0} / ${last.encountered ?? last.shown}` + (last.missed ? ` · 跳过 ${last.missed}` : "") : "";
    timing.hidden = !detail;
    announce(timing,detail);
  }

  toggle.onchange = () => void action(toggle.checked ? "start" : "stop");
  sourceButton.onclick = () => void action("source").then(() => window.close());
  transcript.onclick = () => void action("transcript");
  attach.onclick = () => {
    if (last?.track === "file") return void action("detach");
    // Bind the picker to the tab *before* opening it. Never forward the file
    // to a tab the user switched to while browsing for a subtitle.
    picked = chrome.tabs.query({active:true,currentWindow:true});
    input.click();
  };
  input.onchange = async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file || pending || !toggle.checked) return;
    const format = file.name.split(".").at(-1)?.toLowerCase();
    if (format !== "srt" && format !== "vtt") { show(warning = "仅支持 SRT 和 VTT"); return; }
    if (file.size > 2_000_000) { show(warning = "字幕超过 2 MB"); return; }
    try {
      const [tab] = await (picked ?? chrome.tabs.query({active:true,currentWindow:true}));
      const text = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
      if (!tab?.id || !tab.url || !toggle.checked || new URL(tab.url).origin !== site()?.origin) {
        show(warning = "视频页面已变化"); return;
      }
      await action("attach", {format, text, tabId:tab.id, url:tab.url});
    } catch { show(warning = "请使用 UTF-8 字幕"); }
    finally { picked = undefined; }
  };
  return {toggle,available,status:()=>action("status")};
}
