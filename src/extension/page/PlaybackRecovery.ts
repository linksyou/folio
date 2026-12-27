import type { CaptionTimeline, Cue } from "./caption-timeline.js";

export function clock(seconds: number) {
  const n = Math.floor(seconds);
  const pad = (x: number) => String(x).padStart(2, "0");
  return (n >= 3600 ? Math.floor(n / 3600) + ":" + pad(Math.floor(n / 60) % 60) : Math.floor(n / 60))
    + ":" + pad(n % 60);
}

const css = `
  :host {all:initial;position:fixed!important;transform:translate(-50%,-100%);
    box-sizing:border-box;z-index:2147483646;pointer-events:none;
    font:500 14px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:white}
  section {display:flex;flex-direction:column;margin:auto;width:fit-content;box-sizing:border-box;
    background:#18191df5;border:1px solid #ffffff35;border-radius:12px;max-height:inherit;
    max-width:100%;box-shadow:0 4px 24px #0002;pointer-events:auto}
  div {display:flex;flex-wrap:wrap;justify-content:center;gap:4px;padding:6px;align-items:center}
  article {text-align:center;padding:12px 16px 4px;overflow:auto;overscroll-behavior:contain;
    font-size:clamp(14px,1.35vw,18px);overflow-wrap:anywhere}
  p {margin:0;font-weight:400;color:#cccdd2}
  strong {display:block;margin-top:4px;font-weight:600}
  time {font-variant-numeric:tabular-nums;color:#d8d8e0;padding:0 4px}
  button {border:0;background:transparent;padding:6px 10px;color:inherit;font:inherit;
    cursor:pointer;border-radius:7px;white-space:nowrap}
  button:first-child {background:white;color:#191a1f}
  button:disabled {opacity:.5;cursor:default}
  button:hover:enabled {background:#ffffff24}
  button:first-child:hover:enabled {background:#e4e8fa}
  button:focus-visible {outline:2px solid #bfcfff;outline-offset:1px}
  [hidden] {display:none!important}
`;

type ReadCue = (cue:Cue, signal:AbortSignal) => Promise<string>;

/** In the player's error state only. Neither navigating nor translating
 * another line is automatic. The site message and its own controls stay put. */
export class PlaybackRecovery {
  private host = document.createElement("div");
  private root = this.host.attachShadow({mode:"open"});
  private retry = this.button("", () => this.reopen());
  private toggle = this.button("接着读字幕", () => this.browse(!this.reading));
  private prev = this.button("上一句", () => this.select(this.index - 1));
  private next = this.button("下一句", () => this.select(this.index + 1));
  private article = document.createElement("article");
  private original = document.createElement("p");
  private translation = document.createElement("strong");
  private time = document.createElement("time");
  private request?: AbortController;
  private reading = false;
  private index = 0;
  private timeout?: number;
  private timeline?: CaptionTimeline;
  private second = 0;

  constructor(private resume:(seconds:number)=>void, private read:ReadCue) {
    this.host.dataset.folioUi = "caption-recovery";
    const style = document.createElement("style");
    style.textContent = css;
    const box = document.createElement("section");
    box.ariaLabel = "视频中断";
    const bar = document.createElement("div");
    this.translation.ariaLive = "polite";
    this.article.append(this.original,this.translation);
    bar.append(this.retry,this.prev,this.time,this.next,this.toggle);
    box.append(this.article,bar);
    this.root.append(style,box);
    this.host.addEventListener("keydown", event => {
      if (!event.isTrusted || !this.reading) return;
      if (event.key === "Escape") this.browse(false);
      else if (event.key === "ArrowLeft") this.select(this.index-1);
      else if (event.key === "ArrowRight") this.select(this.index+1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  private button(title:string, onClick:()=>void) {
    const button = document.createElement("button");
    button.textContent = title;
    button.onclick = event => { if (event.isTrusted && !document.hidden) onClick(); };
    return button;
  }

  private reopen() {
    if (this.retry.disabled || this.retry.hidden) return;
    this.retry.disabled = true;
    this.retry.textContent = "重试中…";
    this.timeout = window.setTimeout(() => {
      this.retry.disabled = false;
      this.retry.textContent = "再次重试";
    }, 8000);
    this.resume(this.second);
  }

  private browse(on:boolean) {
    this.reading = on;
    this.article.hidden = this.prev.hidden = this.next.hidden = this.time.hidden = !on;
    this.toggle.textContent = on ? "收起" : "接着读字幕";
    if (on) this.select(this.index);
    else this.request?.abort();
  }

  private select(index:number) {
    const track = this.timeline, cue = track?.cues[index];
    if (!this.reading || !track || !cue) return;
    this.index = index;
    this.prev.disabled = !index;
    this.next.disabled = index === track.cues.length-1;
    this.time.textContent = clock(cue.start);
    this.original.textContent = cue.text;
    this.translation.textContent = "…";
    this.article.scrollTop = 0;
    this.request?.abort();
    const {signal} = this.request = new AbortController();
    void this.read(cue, signal).then(text => {
      if (!signal.aborted) this.translation.textContent = text;
    }).catch(() => {
      if (!signal.aborted) this.translation.textContent = "此句保留原文";
    });
  }

  show(video:HTMLVideoElement, seconds:number, track?:CaptionTimeline) {
    const root = document.fullscreenElement ?? document.documentElement;
    if (root === video) return this.hide();
    if (!this.host.isConnected || track !== this.timeline) {
      this.hide();
      this.second = Math.floor(seconds);
      this.timeline = track;
      this.index = track ? Math.max(0,Math.min(track.cues.length-1,
        track.next(seconds) - (track.at(seconds) ? 1 : 0))) : 0;
      this.toggle.hidden = !track;
      this.retry.hidden = track?.source === "file";
      this.retry.textContent = this.second ? "从 " + clock(this.second) + " 重试" : "重试播放";
      this.browse(false);
    }
    if (this.host.parentNode !== root) root.append(this.host);
    this.move(video);
  }

  move(video:HTMLVideoElement) {
    if (!this.host.isConnected) return;
    const rect = (video.closest(".html5-video-player") ?? video).getBoundingClientRect();
    this.host.style.width = Math.min(640,rect.width*.96)+"px";
    this.host.style.maxHeight = rect.height*.90+"px";
    this.host.style.left = rect.left+rect.width/2+"px";
    this.host.style.top = rect.bottom-Math.min(32,rect.height*.07)+"px";
  }

  hide() {
    clearTimeout(this.timeout);
    this.retry.disabled = false;
    this.request?.abort();
    this.timeline = undefined;
    this.original.textContent = this.translation.textContent = "";
    this.host.remove();
  }
}
