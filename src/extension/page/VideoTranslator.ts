import { pageError } from "../../shared/page-feedback.js";
import { publicError } from "../../shared/errors.js";
import type { VideoStatus } from "../../shared/protocol.js";
import type { ReadingSession } from "../reading-channel.js";
import { cueText } from "../files/document.js";

type VideoSession = Pick<ReadingSession, "translate" | "close">;
interface Line { text: string; native: boolean; start?: number; element?: Element }

function textOf(cue: TextTrackCue) {
  return "text" in cue && typeof cue.text === "string" ? cueText(cue.text) : "";
}

function subtitleNodes(video: HTMLVideoElement): Element[] {
  const player = video.closest(".html5-video-player, .bpx-player-container, .video-js");
  if (!player) return [];
  return [...player.querySelectorAll(".ytp-caption-segment, .bpx-player-subtitle-panel-text, .vjs-text-track-cue")]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden"
      && !node.closest('[aria-hidden="true"], [hidden], [data-folio-ui]'));
}

function pickVideo() {
  let best: HTMLVideoElement | undefined, score = 0;
  for (const video of document.querySelectorAll("video")) {
    const r = video.getBoundingClientRect();
    const area = Math.max(0, Math.min(innerWidth, r.right) - Math.max(0, r.left))
      * Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top));
    if (!area || getComputedStyle(video).visibility === "hidden") continue;
    const value = area * (video.paused ? 1 : 4);
    if (value > score) { best = video; score = value; }
  }
  return best;
}

class CaptionLayer {
  private host = document.createElement("div");
  private translation = document.createElement("span");
  private original = document.createElement("span");
  private fullscreen?: HTMLTrackElement;
  private cue?: VTTCue;

  constructor() {
    this.host.dataset.folioUi = "captions";
    const root = this.host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial;position:fixed!important;z-index:2147483645!important;display:block;
        transform:translate(-50%,-100%);pointer-events:none!important;text-align:center;
        color:#fbfcff;font:500 clamp(15px,2vw,26px)/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
      :host([hidden]),span:empty{display:none!important}
      span{display:block;margin:2px auto;padding:.14em .52em;width:fit-content;max-width:100%;
        box-sizing:border-box;background:rgba(12,16,22,.84);border-radius:5px;
        text-wrap:balance;overflow-wrap:anywhere;white-space:pre-line}
      span:first-of-type{font-size:.8em;color:#e5eaf1}
    `;
    root.append(style, this.original, this.translation);
    this.host.hidden = true;
  }

  position(video: HTMLVideoElement, line: Line) {
    const root = document.fullscreenElement ?? document.documentElement;
    if (root === video) {
      this.host.hidden = true;
      this.showFullscreen(video);
      return;
    }
    this.leaveFullscreen();
    const rect = video.getBoundingClientRect();
    if (this.host.parentNode !== root) root.append(this.host);
    const r = line.element?.getBoundingClientRect();
    const bottom = r?.height ? r.top - 6 : rect.bottom - Math.min(rect.height * .36, line.native ? 110 : 56);
    this.host.style.left = `${rect.x + rect.width / 2}px`;
    this.host.style.top = `${Math.max(rect.top + Math.min(68, rect.height / 2), bottom)}px`;
    this.host.style.width = `${Math.min(rect.width * .94, 1000)}px`;
    this.host.hidden = !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight
      || !this.translation.textContent && !this.original.textContent;
  }

  // A fullscreen <video> cannot paint a sibling overlay. Add a removable,
  // local track only in this mode. Do not change any of the player's cues.
  private showFullscreen(video: HTMLVideoElement) {
    const text = [this.original.textContent, this.translation.textContent].filter(Boolean)
      .join("\n").replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
    if (!text) { this.leaveFullscreen(); return; }
    if (!this.fullscreen) {
      const track = this.fullscreen = document.createElement("track");
      // Loading it as captions immediately can cause Chromium to re-enable
      // the site's hidden track. Set the display kind after the empty load.
      track.kind = "metadata";
      track.label = "Folio";
      track.dataset.folioUi = "captions";
      track.src = "data:text/vtt;charset=utf-8,WEBVTT%0A%0A";
      video.append(track);
      track.track.mode = "hidden";
      this.cue = new VTTCue(0, Infinity, text);
      const ready = () => {
        if (track !== this.fullscreen || !this.cue) return;
        track.kind = "captions";
        track.track.mode = "showing";
        track.track.addCue(this.cue);
      };
      track.onload = ready;
      track.onerror = ready;
    } else if (this.cue && this.cue.text !== text) this.cue.text = text;
  }

  owns(track: TextTrack) { return track === this.fullscreen?.track; }

  private leaveFullscreen() {
    this.fullscreen?.remove();
    this.fullscreen = this.cue = undefined;
  }

  show(video: HTMLVideoElement, line: Line, text: string) {
    this.original.textContent = line.native ? "" : line.text;
    this.translation.textContent = text;
    this.position(video, line);
  }
  hide() { this.host.hidden = true; this.original.textContent = this.translation.textContent = ""; this.leaveFullscreen(); }
  remove() { this.leaveFullscreen(); this.host.remove(); }
}

/** Session-local lookahead. A seek may use a finished translation but never a late cue's output. */
export class VideoTranslator {
  private video?: HTMLVideoElement;
  private track?: TextTrack;
  private enabledTrack?: TextTrack;
  private layer = new CaptionLayer();
  private cache = new Map<string, string>();
  private current?: Line;
  private pending?: AbortController;
  private lookahead?: AbortController;
  private forecast = new Set<string>();
  private url = location.href;
  private source?: string;
  private timer?: number;
  private stopped = false;
  private state: VideoStatus = { state: "waiting", shown: 0, readyOnTime: 0 };
  private readonly events = new AbortController();
  private mediaEvents?: AbortController;
  private readonly tick = () => this.refresh();
  private readonly reposition = () => {
    if (this.video && this.current) this.layer.position(this.video, this.current);
  };

  constructor(private session: VideoSession) {}

  start() {
    this.refresh();
    this.timer = window.setInterval(this.tick, 300);
    const options = { signal: this.events.signal, capture: true, passive: true };
    window.addEventListener("scroll", this.reposition, options);
    window.addEventListener("resize", this.reposition, options);
    document.addEventListener("fullscreenchange", this.reposition, options);
    document.addEventListener("visibilitychange", this.tick, options);
    document.addEventListener("play", this.tick, options);
    window.addEventListener("pagehide", () => this.stop(), options);
  }

  status(): VideoStatus { return { ...this.state }; }

  stop(message?: string) {
    if (this.stopped) return;
    this.stopped = true;
    this.state = message ? { state: "error", message } : { state: "off" };
    clearInterval(this.timer);
    this.events.abort();
    this.detach();
    this.layer.remove();
    this.session.close();
  }

  private detach() {
    this.mediaEvents?.abort();
    this.track?.removeEventListener("cuechange", this.tick);
    if (this.enabledTrack?.mode === "hidden") this.enabledTrack.mode = "disabled";
    this.track = this.enabledTrack = undefined;
    this.video = undefined;
    this.cache.clear();
    this.resetLine();
    this.cancelLookahead();
  }

  private resetLine(replacing = false) {
    this.pending?.abort();
    this.pending = undefined;
    this.current = undefined;
    if (!replacing) this.layer.hide();
  }

  private cancelLookahead() {
    this.lookahead?.abort();
    this.lookahead = undefined;
    this.forecast.clear();
  }

  private attach(video?: HTMLVideoElement) {
    this.detach();
    if (!video) return;
    this.video = video;
    this.source = video.currentSrc;
    this.mediaEvents = new AbortController();
    const options = { signal: this.mediaEvents.signal };
    for (const type of ["seeked", "loadedmetadata", "loadeddata", "emptied", "ended"]) video.addEventListener(type, this.tick, options);
    video.addEventListener("seeking", () => {
      this.resetLine();
      this.cancelLookahead();
    }, options);
    for (const type of ["change", "addtrack", "removetrack"]) video.textTracks.addEventListener(type, this.tick, options);
    // Observe only this player's caption changes. No interception of player traffic.
    const player = video.closest(".html5-video-player, .bpx-player-container, .video-js");
    if (player) {
      const observer = new MutationObserver(changes => {
        if (changes.some(change => {
          const node = change.target.nodeType === 1 ? change.target as Element : change.target.parentElement;
          return node?.closest(".caption-window,.ytp-caption-window-container,.bpx-player-subtitle-wrap,.vjs-text-track-display")
            || [...change.addedNodes].some(n => n.nodeType === 1 && (n as Element).matches(".caption-window,.bpx-player-subtitle-panel-text"));
        })) this.refresh();
      });
      observer.observe(player, { subtree: true, childList: true, characterData: true });
      options.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
  }

  private selectTrack(video: HTMLVideoElement) {
    const tracks = Array.from(video.textTracks).filter(t => !this.layer.owns(t) && (t.kind === "subtitles" || t.kind === "captions"));
    const next = tracks.find(t => t.mode === "showing") ?? tracks.find(t => t.mode === "hidden") ?? tracks[0];
    if (next === this.track) return;
    this.track?.removeEventListener("cuechange", this.tick);
    if (this.enabledTrack && this.enabledTrack !== next && this.enabledTrack.mode === "hidden") this.enabledTrack.mode = "disabled";
    this.enabledTrack = undefined;
    this.track = next;
    if (next?.mode === "disabled") { next.mode = "hidden"; this.enabledTrack = next; }
    next?.addEventListener("cuechange", this.tick);
    this.resetLine();
    this.cancelLookahead();
    this.cache.clear();
  }

  private read(video: HTMLVideoElement): Line | undefined {
    if (!video.isConnected || video.seeking || video.ended) return;
    const nodes = subtitleNodes(video);
    const visible = nodes.map(node => node.textContent?.trim()).filter(Boolean).join(" ");
    if (visible) return { text: visible, native: true, element: nodes[0] };
    const active = Array.from(this.track?.activeCues ?? []).filter(cue =>
      cue.startTime <= video.currentTime && video.currentTime < cue.endTime);
    // Before the first play() Chromium may have loaded the track without
    // updating activeCues. Only inspect the cues starting at the initial frame.
    const cues = this.track?.cues;
    if (!active.length && video.paused && video.currentTime === 0 && cues) {
      for (let i = 0; i < cues.length && cues[i].startTime <= 0; i++) {
        if (cues[i].endTime > 0) active.push(cues[i]);
      }
    }
    const text = active.map(textOf).filter(Boolean).join("\n");
    if (text) return { text, native: this.track?.mode === "showing", start: active[0].startTime };
  }

  private refresh() {
    if (this.stopped) return;
    if (location.href !== this.url) { this.stop(); return; }
    if (document.hidden) {
      if (this.current) this.resetLine();
      this.cancelLookahead();
      this.state.state = "waiting";
      this.state.message = "回到视频页面后继续翻译";
      return;
    }
    const video = pickVideo();
    if (video !== this.video || (video && video.currentSrc !== this.source)) this.attach(video);
    if (!video) {
      this.state.state = "waiting";
      this.state.message = "等待页面中的视频";
      return;
    }
    this.selectTrack(video);
    const line = this.read(video);
    if (!line) {
      if (this.current) this.resetLine();
      this.state.state = "waiting";
      this.state.message = this.track ? "等待下一条字幕" : "请在播放器中打开字幕";
      return;
    }
    this.state.state = "active";
    this.state.message = "正在翻译当前视频的字幕";
    if (line.text === this.current?.text && line.start === this.current.start && line.native === this.current.native) {
      this.current.element = line.element;
      this.reposition();
      return;
    }
    this.resetLine(true);
    this.current = line;
    const cached = this.cache.get(line.text);
    this.layer.show(video, line, cached ?? "");
    if (cached) {
      this.record(0, true);
    } else if (line.text.length <= 4_000 && /\p{L}/u.test(line.text)) {
      if (this.forecast.has(line.text)) this.cancelLookahead();
      void this.translate(video, line);
    }
    if (!line.element) this.prefetch(video);
  }

  private isCurrent(video: HTMLVideoElement, line: Line) {
    if (this.stopped || this.video !== video || line !== this.current || this.url !== location.href || this.source !== video.currentSrc) return false;
    const latest = this.read(video);
    return latest?.text === line.text && latest.start === line.start;
  }

  private remember(source: string, text: string) {
    this.cache.set(source, text);
    if (this.cache.size > 160) this.cache.delete(this.cache.keys().next().value!);
  }

  private record(duration: number, cached: boolean) {
    this.state.shown!++;
    if (cached) this.state.readyOnTime!++;
    this.state.firstMs ??= Math.round(duration);
  }

  private async translate(video: HTMLVideoElement, line: Line) {
    const start = performance.now();
    const controller = this.pending = new AbortController();
    try {
      // Avoid sending each intermediate word from a rapidly growing live caption.
      if (line.element) await new Promise(resolve => setTimeout(resolve, 100));
      if (!this.isCurrent(video, line)) return;
      let first: number | undefined;
      const [value] = await this.session.translate([{ id: "1", text: line.text }], "visible", partial => {
        const text = partial[0]?.text;
        if (text && this.isCurrent(video, line)) {
          first ??= performance.now();
          this.layer.show(video, line, text);
        }
      }, controller.signal);
      if (!this.isCurrent(video, line)) return;
      this.remember(line.text, value.text);
      this.layer.show(video, line, value.text);
      this.record((first ?? performance.now()) - start, false);
    } catch (error) {
      if (controller.signal.aborted || !this.isCurrent(video, line)) return;
      this.stop(pageError(publicError(error)).message);
    }
  }

  private prefetch(video: HTMLVideoElement) {
    if (this.lookahead || !this.track?.cues || this.current?.start === undefined) return;
    const cues = this.track.cues;
    const time = video.currentTime;
    const next = new Set<string>();
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].startTime <= time) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < cues.length && cues[i].startTime <= time + 12 && next.size < 4; i++) {
      const text = textOf(cues[i]);
      if (text && text.length <= 500 && text !== this.current?.text && !this.cache.has(text)) next.add(text);
    }
    if (!next.size) return;
    this.forecast = next;
    const controller = this.lookahead = new AbortController();
    const blocks = [...next].map((text, i) => ({ id: String(i + 1), text }));
    void this.session.translate(blocks, "prefetch", undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      for (const { id, text } of result) this.remember(blocks[Number(id) - 1].text, text);
    }).catch(() => { /* A missed preview remains eligible when it becomes current. */ }).finally(() => {
      if (this.lookahead === controller) { this.lookahead = undefined; this.forecast.clear(); }
    });
  }
}
