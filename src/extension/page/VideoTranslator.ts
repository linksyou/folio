import { observeCaptions } from "../caption-style.js";
import { CaptionWindow } from "./CaptionWindow.js";
import { pageError } from "../../shared/page-feedback.js";
import { publicError } from "../../shared/errors.js";
import type { VideoStatus } from "../../shared/protocol.js";
import type { ReadingSession } from "../reading-channel.js";
import { CaptionLayer, type Line } from "./CaptionLayer.js";
import { playerSubtitle, watchPlayer } from "./player-captions.js";
import { CaptionBuffer } from "./CaptionBuffer.js";
import { isAlreadyTargetLanguage } from "./language.js";
import { LANGUAGES, type TargetLanguage } from "../../shared/languages.js";
import { NativeCaptions, pickVideo } from "./native-captions.js";
import { PlayerTrack } from "./player-track.js";
import type { CaptionTimeline } from "./caption-timeline.js";

type VideoSession = Pick<ReadingSession, "translate" | "close">;

/** Session-local lookahead. A seek may use a finished translation but never a late cue's output. */
export class VideoTranslator {
  private video?: HTMLVideoElement;
  private media?: PlayerTrack;
  private timeline?: CaptionTimeline;
  private boundary?: number;
  private readonly lookahead: CaptionWindow;
  private seekTimer?: number;
  private followingSeek = false;
  private layer = new CaptionLayer(() => this.reposition());
  private readonly buffer: CaptionBuffer;
  private current?: Line;
  private pending?: AbortController;
  private url = location.href;
  private source?: string;
  private timer?: number;
  private stopped = false;
  private state: VideoStatus = { state: "waiting", shown: 0, readyOnTime: 0 };
  private readonly events = new AbortController();
  private mediaEvents?: AbortController;
  private readonly tick = () => this.refresh();
  private readonly native = new NativeCaptions(track => this.layer.owns(track), this.tick);
  private readonly reposition = () => {
    if (this.video && this.current) this.layer.position(this.video, this.current);
  };

  constructor(private session: VideoSession, private target: TargetLanguage, bilingual: boolean) {
    this.buffer = new CaptionBuffer(session);
    this.lookahead = new CaptionWindow(this.buffer, this.native, target);
    this.layer.setBilingual(bilingual);
    observeCaptions(style => {
      this.layer.appearance(style);
      this.reposition();
    }, this.events.signal);
  }

  setBilingual(bilingual: boolean) {
    this.layer.setBilingual(bilingual, this.video, this.current);
  }

  start() {
    this.refresh();
    // Player events and the media clock handle active playback. Poll only
    // for a replacement element and sites without a caption event.
    this.timer = window.setInterval(this.tick, 850);
    const options = { signal: this.events.signal, capture: true, passive: true };
    window.addEventListener("scroll", this.reposition, options);
    window.addEventListener("resize", this.reposition, options);
    document.addEventListener("fullscreenchange", this.reposition, options);
    document.addEventListener("visibilitychange", this.tick, options);
    document.addEventListener("play", this.tick, options);
    window.addEventListener("pagehide", () => this.stop(), options);
  }

  status(): VideoStatus {
    if (this.stopped) return { ...this.state };
    const track = this.timeline?.source ?? (this.native.track ? "native" : this.current?.element ? "live" : undefined);
    return { ...this.state, track, hasVideo:!!this.video,
      canOpenTranscript:this.media?.canOpenTranscript,
      cueCount:this.timeline?.cues.length ?? this.native.track?.cues?.length ?? 0 };
  }
  useTranscript() { return this.media?.open(); }
  setTrack(track?: CaptionTimeline) { this.media?.select(track); }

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
    clearTimeout(this.seekTimer);
    clearTimeout(this.boundary);
    this.followingSeek = false;
    this.native.detach();
    this.timeline = this.media = undefined;
    this.video = undefined;
    this.resetLine();
    this.buffer.clear();
    this.lookahead.reset();
  }

  private resetLine(replacing = false) {
    this.pending?.abort();
    this.pending = undefined;
    this.current = undefined;
    if (!replacing) this.layer.hide();
  }

  private attach(video?: HTMLVideoElement) {
    this.detach();
    if (!video) return;
    this.video = video;
    this.source = video.currentSrc;
    this.mediaEvents = new AbortController();
    const options = { signal: this.mediaEvents.signal };
    this.media = new PlayerTrack(video,options.signal,this.tick);
    for (const type of ["seeked", "loadedmetadata", "loadeddata", "emptied", "ended", "error", "ratechange", "playing", "pause"]) video.addEventListener(type, this.tick, options);
    video.addEventListener("seeking", () => {
      this.resetLine();
      this.buffer.cancel();
      this.lookahead.reset();
      this.followingSeek = true;
      clearTimeout(this.seekTimer);
      // On slow networks the destination can be known before the video
      // is buffered. Wait for the scrub to settle, then warm just this cue.
      this.seekTimer = window.setTimeout(() => {
        if (!video.seeking || document.hidden || this.url !== location.href || !this.media?.active) return;
        const cue = this.timeline?.at(video.currentTime);
        if (cue && this.timeline) this.lookahead.warm(cue, this.timeline);
      }, 110);
    }, options);
    for (const type of ["change", "addtrack", "removetrack"]) video.textTracks.addEventListener(type, this.tick, options);
    watchPlayer(video, this.tick, options.signal);
  }

  private sync(video: HTMLVideoElement) {
    this.media?.inspect();
    const trackChanged = this.native.sync(video);
    if (trackChanged || this.timeline !== this.media?.current) {
      this.timeline = this.media?.current;
      this.resetLine();
      this.buffer.clear();
      this.lookahead.reset();
    }
    // Use the media clock to wake near a known cue boundary. DOM changes
    // and native cuechange still work when no complete track is available.
    clearTimeout(this.boundary);
    if (!this.timeline || video.paused || video.seeking || !video.playbackRate) return;
    const at = video.currentTime;
    const next = this.timeline.cues[this.timeline.next(at)];
    const end = Math.min(this.timeline.at(at)?.end ?? Infinity,next?.start ?? Infinity);
    if (end < at + 1.1 * video.playbackRate) this.boundary = window.setTimeout(this.tick,Math.max(12, (end - at) * 1000 / video.playbackRate));
  }

  private read(video: HTMLVideoElement): Line | undefined {
    if (!video.isConnected || video.seeking || video.ended || this.media?.active === false) return;
    const visible = playerSubtitle(video);
    const cue = this.timeline?.at(video.currentTime);
    if (cue) {
      // An old or different-language asset may be present after navigation.
      // Prefer the player's live words to a conflicting prediction.
      const text = visible?.text.toLowerCase().trim();
      if (text && this.timeline?.source !== "file" && !cue.text.toLowerCase().includes(text) &&
          !text.includes(cue.text.toLowerCase())) return visible;
      return {text:cue.text, start:cue.start, native:!!visible, element:visible?.element};
    }
    if (this.timeline?.source === "file") return;
    return visible ?? this.native.read(video);
  }

  private refresh() {
    if (this.stopped) return;
    if (location.href !== this.url) { this.stop(); return; }
    if (document.hidden) {
      if (this.current) this.resetLine();
      this.buffer.cancel();
      this.lookahead.reset();
      this.state.state = "waiting";
      this.state.message = "切回视频后继续";
      return;
    }
    const video = pickVideo();
    if (video !== this.video || (video && video.currentSrc !== this.source)) this.attach(video);
    if (!video) {
      this.state.state = "waiting";
      this.state.message = "等待视频";
      return;
    }
    this.sync(video);
    if (!this.media?.active) {
      this.resetLine();
      this.buffer.cancel();
      this.lookahead.reset();
      this.state.state = "waiting";
      this.state.message = this.media?.failed ? "视频暂不可用" : "等待正片";
      return;
    }
    const line = this.read(video);
    if (!line) {
      this.lookahead.leave(this.current);
      if (this.current) this.resetLine();
      this.state.state = "waiting";
      this.state.message = this.timeline || this.native.track ? "等待对白" :
        this.media?.loginRequired ? "播放器字幕需登录" :
        this.media?.canOpenTranscript ? "可用视频文稿" : "请在播放器中打开字幕";
      if (this.timeline && this.media?.active && !video.seeking && !video.ended && !video.paused) this.prefetch(video);
      return;
    }
    this.state.state = "active";
    if (line.text === this.current?.text && line.start === this.current.start && line.native === this.current.native) {
      this.current.element = line.element;
      this.reposition();
      if (!video.paused && line.start !== undefined) this.prefetch(video);
      return;
    }
    this.lookahead.leave(this.current);
    this.resetLine(true);
    this.current = line;
    this.state.message = "";
    const cached = this.buffer.get(line);
    this.layer.show(video, line, cached ?? "");
    if (cached) {
      this.followingSeek = false;
      this.state.encountered = (this.state.encountered ?? 0) + 1;
      this.record(0, true);
    } else if (line.text.length > 4_000) {
      this.state.message = "字幕过长";
    } else if (!/\p{L}/u.test(line.text)) {
      this.state.message = "等待对白";
    } else if (isAlreadyTargetLanguage(line.text, this.target, line.element?.closest("[lang]")?.getAttribute("lang") ?? this.timeline?.language ?? this.native.track?.language)) {
      this.state.message = "已是" + LANGUAGES[this.target].label;
    } else {
      this.state.encountered = (this.state.encountered ?? 0) + 1;
      if (!this.state.shown) this.state.message = "翻译中…";
      void this.translate(video, line);
    }
    if (!line.element || line.start !== undefined) this.prefetch(video);
  }

  private isCurrent(video: HTMLVideoElement, line: Line) {
    if (this.stopped || this.video !== video || line !== this.current || this.url !== location.href || this.source !== video.currentSrc) return false;
    const latest = this.read(video);
    return latest?.text === line.text && latest.start === line.start;
  }

  private record(duration: number, cached: boolean) {
    this.state.message = "";
    this.state.shown!++;
    if (cached) this.state.readyOnTime!++;
    this.state.firstMs ??= Math.round(duration);
  }

  private async translate(video: HTMLVideoElement, line: Line) {
    const start = performance.now();
    const controller = this.pending = new AbortController();
    try {
      // Avoid sending each intermediate word from a rapidly growing live caption.
      if (line.element && line.start === undefined) {
        const complete = /[。！？.!?…][”’"\])》」]*$/u.test(line.text);
        await new Promise(resolve => setTimeout(resolve, complete ? 32 : 100));
      }
      if (!this.isCurrent(video, line)) return;
      let first: number | undefined;
      const paint = (text: string) => {
        if (text && this.isCurrent(video, line)) {
          first ??= performance.now();
          this.layer.show(video, line, text);
        }
      };
      let result: string | undefined;
      if (this.buffer.pending(line)) {
        result = await this.buffer.follow(line, paint, controller.signal);
        if (controller.signal.aborted || !this.isCurrent(video, line)) return;
        if (!result && first !== undefined) this.layer.show(video, line, "");
      }
      if (!result) {
        const [value] = await this.session.translate([{ id: "1", text: line.text }], "visible", partial => {
          if (partial[0]?.text) paint(partial[0].text);
        }, controller.signal, this.lookahead.context(line, this.timeline));
        if (!this.isCurrent(video, line)) return;
        result = value.text;
        this.buffer.remember(line, result);
      }
      this.layer.show(video, line, result);
      this.record((first ?? performance.now()) - start, false);
      if (this.followingSeek) {
        this.followingSeek = false;
        if (line.start !== undefined) this.prefetch(video);
      }
    } catch (error) {
      if (controller.signal.aborted || !this.isCurrent(video, line)) return;
      const feedback = pageError(publicError(error));
      // A bad cue must not mute the rest of the programme. Keep the
      // original, discard any unverified draft, and advance normally.
      if (["INVALID_RESPONSE", "UNTRANSLATED", "INCOMPLETE_RESPONSE", "VALUE_CHANGED",
           "NETWORK_ERROR", "TIMEOUT", "PROVIDER_ERROR"].includes(feedback.code)) {
        this.layer.show(video, line, "");
        this.followingSeek = false;
        this.state.missed = (this.state.missed ?? 0) + 1;
        this.state.message = "此句保留原文";
        return;
      }
      this.stop(feedback.message);
    }
  }

  private prefetch(video: HTMLVideoElement) {
    if (this.followingSeek && this.pending && this.current && !this.buffer.get(this.current)) return;
    if (this.timeline || this.current?.start !== undefined) this.lookahead.forecast(video, this.timeline);
  }
}
