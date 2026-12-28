import { retryTranslation } from "../translation-retry.js";
import { observeCaptions } from "../caption-style.js";
import { CaptionWindow } from "./CaptionWindow.js";
import { pageError } from "../../shared/page-feedback.js";
import { publicError } from "../../shared/errors.js";
import type { VideoStatus } from "../../shared/protocol.js";
import type { CaptionSession } from "../caption-session.js";
import { CaptionLayer, type Line } from "./CaptionLayer.js";
import { playerSubtitle, watchPlayer } from "./player-captions.js";
import { CaptionBuffer } from "./CaptionBuffer.js";
import { isAlreadyTargetLanguage } from "./language.js";
import { LANGUAGES, type TargetLanguage } from "../../shared/languages.js";
import { NativeCaptions, pickVideo } from "./native-captions.js";
import { PlaybackRecovery, clock } from "./PlaybackRecovery.js";
import { chineseSource, hasLanguageMenu, openLanguageMenu, sameTrackLanguage, unavailableCaption } from "./youtube-language.js";
import { PlayerTrack, playerSite, sameVideoPage } from "./player-track.js";
import type { CaptionTimeline, Cue } from "./caption-timeline.js";

type VideoSession = Pick<CaptionSession, "translate" | "close" | "retryVideo">;

/** Session-local lookahead. A seek may use a finished translation but never a late cue's output. */
export class VideoTranslator {
  private video?: HTMLVideoElement;
  private media?: PlayerTrack;
  private timeline?: CaptionTimeline;
  private boundary?: number;
  private readonly lookahead: CaptionWindow;
  private seekTimer?: number;
  private followingSeek = false;
  private reconnecting = false;
  private layer = new CaptionLayer(() => this.reposition());
  private readonly buffer: CaptionBuffer;
  private current?: Line;
  private pending?: AbortController;
  private readonly url = new URL(location.href);
  private triedTranscript = false;
  private ccEnabled?: boolean;
  private targetTrack = false;
  private chineseTrack = false;
  private lastPlayed = 0;
  private recovery?: PlaybackRecovery;
  private source?: string;
  private waitingSince = 0;
  private timer?: number;
  private stopped = false;
  private state: VideoStatus = { state: "waiting", shown: 0, readyOnTime: 0 };
  private readonly events = new AbortController();
  private mediaEvents?: AbortController;
  private readonly tick = () => this.refresh();
  private readonly native = new NativeCaptions(track => this.layer.owns(track), this.tick);
  private readonly reposition = () => {
    if (this.video) this.recovery?.move(this.video);
    if (this.video && this.current) this.layer.position(this.video, this.current);
    else if (this.video) this.layer.moveHint(this.video);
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
    if (this.targetTrack && this.video) {
      if (bilingual) this.suggestSource(this.video);
      else this.layer.clearHint(true);
    }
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
    return { ...this.state, track, hasVideo:!!this.video, message:this.sourceWarning() ?? this.state.message,
      canOpenTranscript:this.media?.canOpenTranscript, canChooseSource:this.canChooseSource(),
      cueCount:this.timeline?.cues.length ?? this.native.track?.cues?.length ?? 0 };
  }
  private sourceWarning() {
    if (this.chineseTrack && this.media?.active && this.media.missingForeignTrack &&
        !this.current?.native && !document.hidden) return "未读到所选字幕，仍显示中文文稿";
  }

  // The minimal watch player can leave CC visibly on even when the
  // selected language returned no data. Don't prompt during normal pauses.
  private emptyCC() {
    return !!this.media?.waitingForCC && !this.current && !this.native.track?.cues?.length &&
      !this.media.opening && !this.media.canOpenTranscript &&
      !!this.video && !this.video.seeking && !this.video.ended && this.video.readyState >= 2 &&
      performance.now() - this.waitingSince >= 2500;
  }

  private canChooseSource() {
    return (this.targetTrack || this.emptyCC()) && !this.stopped && !document.hidden && !!this.video &&
      !!this.media?.active && sameVideoPage(this.url, location.href) &&
      hasLanguageMenu(this.video, this.timeline?.source === "transcript");
  }

  chooseSource() {
    const video = this.video;
    if (!video || !this.canChooseSource() || pickVideo() !== video) return;
    this.layer.clearHint();
    const track = this.timeline;
    if (!openLanguageMenu(video, track?.source === "transcript",
        () => track === this.timeline && video === this.video && this.canChooseSource())) {
      this.layer.hint(video, "在 YouTube「设置 → 字幕」选原文语言");
    }
  }

  useTranscript() {
    this.triedTranscript = true;
    return this.media?.open();
  }
  setTrack(track?: CaptionTimeline) {
    if (!track) this.triedTranscript = false;
    this.media?.select(track);
  }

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
    this.closeRecovery();
    this.layer.clearHint();
    this.mediaEvents?.abort();
    clearTimeout(this.seekTimer);
    clearTimeout(this.boundary);
    this.followingSeek = false;
    this.native.detach();
    this.timeline = this.media = undefined;
    this.chineseTrack = false;
    this.targetTrack = false;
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
    this.triedTranscript = false;
    this.ccEnabled = undefined;
    this.waitingSince = performance.now();
    this.source = video.currentSrc;
    this.mediaEvents = new AbortController();
    const options = { signal: this.mediaEvents.signal };
    this.media = new PlayerTrack(video,options.signal,this.tick);
    if (playerSite(this.url) === "youtube") {
      const remember = () => {
        // The failed player fires emptied/timeupdate with a zero clock.
        if (video.readyState >= 2 && video.currentTime > 0 && !video.seeking && !video.ended &&
            !document.hidden && this.media?.active) this.lastPlayed = video.currentTime;
      };
      remember();
      video.addEventListener("timeupdate", remember, options);
      video.addEventListener("seeked", remember, options);
    }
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
        if (this.reconnecting || !video.seeking || document.hidden || pickVideo() !== video || !sameVideoPage(this.url, location.href) || !this.media?.active) return;
        const cue = this.timeline?.at(video.currentTime);
        if (cue && this.timeline) this.lookahead.warm(cue, this.timeline);
      }, 110);
    }, options);
    for (const type of ["change", "addtrack", "removetrack"]) video.textTracks.addEventListener(type, this.tick, options);
    watchPlayer(video, this.tick, options.signal);
  }

  private sync(video: HTMLVideoElement) {
    this.media?.inspect();
    const cc = this.media?.ccEnabled;
    if (cc !== undefined && this.media?.active) {
      if (this.ccEnabled && !cc) this.triedTranscript = false;
      this.ccEnabled = cc;
    }
    const trackChanged = this.native.sync(video);
    if (trackChanged || this.timeline !== this.media?.current) {
      this.timeline = this.media?.current;
      this.chineseTrack = chineseSource(this.timeline, this.target);
      this.targetTrack = this.chineseTrack;
      this.layer.clearHint(true);
      this.resetLine();
      this.buffer.changeTrack(this.timeline);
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
    const cue = this.timeline?.forPlayer(video.currentTime, visible?.text, this.current);
    if (cue) return {text:cue.text, start:cue.start, native:!!visible, element:visible?.element};
    if (this.timeline?.source === "file") return;
    return visible ?? this.native.read(video);
  }

  private refresh() {
    if (this.stopped) return;
    if (!sameVideoPage(this.url, location.href)) { this.stop(); return; }
    const video = document.hidden ? undefined : pickVideo();
    // Scrolling into the comments must not discard a local subtitle file
    // or reopen a transcript. Pause requests while the same player is away.
    if (document.hidden || (!video && this.video?.isConnected && this.source === this.video.currentSrc)) {
      this.closeRecovery();
      this.layer.clearHint();
      if (this.current) this.resetLine();
      this.buffer.cancel();
      this.lookahead.reset();
      this.state.state = "waiting";
      this.state.message = "切回视频后继续";
      return;
    }
    // A sidecar chosen before loadedmetadata still belongs to this element's first source.
    if (video && video === this.video && !this.source) this.source = video.currentSrc;
    if (video !== this.video || (video && video.currentSrc !== this.source && !this.media?.failed)) this.attach(video);
    if (!video) {
      this.state.state = "waiting";
      const embedded = document.querySelector('iframe[src*="youtube.com/embed/"],iframe[src*="youtube-nocookie.com/embed/"],iframe[src*="player.bilibili.com/"]');
      this.state.message = embedded ? "请在视频原站打开后再试" : "请将视频滚到可见位置";
      return;
    }
    if (!this.media?.failed) this.sync(video);
    if (!this.media?.active) {
      this.layer.clearHint();
      this.resetLine();
      this.buffer.cancel();
      this.lookahead.reset();
      this.state.state = "waiting";
      this.state.message = this.media?.failed ? "视频暂不可用" : "等待正片";
      if (this.media?.failed && playerSite(this.url) === "youtube") {
        this.state.message = this.lastPlayed ? "播放中断 · " + clock(this.lastPlayed) : "视频暂不可用";
        this.recovery ??= new PlaybackRecovery(seconds => {
          if (this.interrupted()) void this.session.retryVideo(seconds).catch(() => {
            if (this.interrupted()) this.state.message = "请刷新后重新打开字幕";
          });
        }, (cue,signal) => this.readStopped(cue,signal));
        this.recovery.show(video,this.lastPlayed,this.timeline);
      } else this.closeRecovery();
      return;
    }
    this.closeRecovery();
    // A watch link can report time zero and expose captions before its
    // starting position is known. Never paint or send that provisional cue.
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking) {
      this.layer.clearHint();
      if (this.current) this.resetLine();
      this.state.state = "waiting";
      this.state.message = "等待播放";
      return;
    }
    const line = this.read(video);
    // Try the watch page's own transcript once if the switch would otherwise
    // silently wait. Never reopen it during a gap in a live caption stream.
    const hasSource = !!this.timeline || !!this.native.track?.cues?.length;
    if (line || hasSource) this.triedTranscript = true;
    if (!line) {
      if (!this.triedTranscript && this.media.open(false)) this.triedTranscript = true;
      this.lookahead.leave(this.current);
      if (this.current) this.resetLine();
      this.state.state = "waiting";
      this.state.message = hasSource ? "等待对白" :
        this.media.loginRequired ? "请登录 B 站并打开字幕" :
        this.media.opening ? "正在读取文稿…" :
        this.media.canOpenTranscript ? "可用视频文稿" :
        this.emptyCC() ? unavailableCaption(this.media.unavailableCC) :
        this.ccEnabled ? "等待对白" : "请在播放器中打开字幕";
      if (video.seeking || video.ended) this.layer.clearHint();
      else {
        if (!video.paused && this.timeline) this.prefetch(video);
        this.explainWait(video, hasSource);
      }
      return;
    }
    this.state.state = "active";
    if (line.native && !this.timeline) this.media.noteLiveWords();
    if (line.text === this.current?.text && line.start === this.current.start) {
      this.current.element = line.element;
      if (this.sourceWarning()) this.suggestSource(video);
      if (this.current.native !== line.native) {
        this.current.native = line.native;
        this.layer.repaint(video, this.current);
      } else this.reposition();
      if (!video.paused && line.start !== undefined) this.prefetch(video);
      return;
    }
    const speech = line.text.length <= 4_000 && /\p{L}/u.test(line.text);
    const matches = speech && ((line.start !== undefined && sameTrackLanguage(this.timeline, this.target)) ||
      isAlreadyTargetLanguage(line.text, this.target, line.element?.closest("[lang]")?.getAttribute("lang") ??
        this.timeline?.language ?? this.native.track?.language));
    this.lookahead.leave(this.current);
    this.resetLine(true);
    this.current = line;
    this.targetTrack = (matches || this.chineseTrack && line.start !== undefined) && this.timeline?.source !== "file" && playerSite(this.url) === "youtube";
    if (this.targetTrack) this.suggestSource(video);
    else this.layer.clearHint();
    this.state.message = "";
    const cached = this.buffer.get(line);
    this.layer.show(video, line, cached ?? "");
    if (cached) {
      this.followingSeek = false;
      this.state.encountered = (this.state.encountered ?? 0) + 1;
      this.record(0, true);
    } else if (line.text.length > 4_000) {
      this.state.message = "字幕过长";
    } else if (!speech) {
      this.state.message = "等待对白";
    } else if (matches) {
      this.state.message = "已是" + LANGUAGES[this.target].label;
    } else {
      this.state.encountered = (this.state.encountered ?? 0) + 1;
      if (!this.state.shown) this.state.message = "翻译中…";
      void this.translate(video, line);
    }
    if (!line.element || line.start !== undefined) this.prefetch(video);
  }

  private closeRecovery() {
    this.recovery?.hide();
    this.recovery = undefined;
  }

  private interrupted() {
    return !this.stopped && !document.hidden && this.media?.failed && this.video?.isConnected &&
      pickVideo() === this.video && sameVideoPage(this.url,location.href);
  }

  private async readStopped(cue:Cue, signal:AbortSignal) {
    if (signal.aborted || !this.interrupted()) return "";
    const ready = this.buffer.get(cue);
    if (ready) return ready;
    if (!/\p{L}/u.test(cue.text) || sameTrackLanguage(this.timeline, this.target) ||
        isAlreadyTargetLanguage(cue.text,this.target,this.timeline?.language)) return "";
    const [value] = await retryTranslation(() => this.session.translate(
      [{id:"1",text:cue.text}],"visible",undefined,signal,this.lookahead.context(cue,this.timeline)),
      () => !!this.interrupted(), signal);
    if (signal.aborted || !this.interrupted()) return "";
    this.buffer.remember(cue,value.text);
    return value.text;
  }

  private suggestSource(video: HTMLVideoElement) {
    if (!this.layer.bilingual) return;
    const warning = this.sourceWarning();
    if (warning) return this.layer.hint(video, warning + "，可在 Folio 载入字幕");
    const description = this.chineseTrack ? "当前是中文字幕" : "字幕已是" + LANGUAGES[this.target].label;
    if (this.canChooseSource()) this.layer.hint(video, description, () => this.chooseSource());
    else this.layer.hint(video, description + "，看双语请在 YouTube 选原声语言");
  }

  private explainWait(video: HTMLVideoElement, hasSource: boolean) {
    if (this.targetTrack) return this.suggestSource(video);
    if (hasSource) {
      const next = this.timeline?.cues[this.timeline.next(video.currentTime)]?.start;
      if (!this.state.encountered && next && next > video.currentTime + 2) {
        this.layer.hint(video, "已载入字幕 · 下一句 " + clock(next));
      } else this.layer.clearHint();
      return;
    }
    if (this.media?.opening) return this.layer.clearHint();
    if (performance.now() - this.waitingSince < 2500) return;
    if (this.media?.loginRequired) this.layer.hint(video, "请登录 B 站开启字幕，或在 Folio 载入 SRT / VTT");
    else if (this.media?.canOpenTranscript) {
      this.layer.hint(video, this.ccEnabled ? "在 Folio 点「使用文稿」" : "在 Folio 点「使用文稿」，或打开播放器字幕");
    } else if (this.emptyCC()) {
      const choose = this.canChooseSource();
      const message = unavailableCaption(this.media?.unavailableCC);
      const help = !choose || this.media?.unavailableCC ? "，可在 Folio 载入 SRT / VTT" : "";
      this.layer.hint(video, message + help, choose ? () => this.chooseSource() : undefined);
    } else if (!this.ccEnabled && !this.triedTranscript) this.layer.hint(video, "请打开播放器字幕，或在 Folio 载入 SRT / VTT");
  }

  private isCurrent(video: HTMLVideoElement, line: Line) {
    if (this.stopped || document.hidden || this.video !== video || line !== this.current || !sameVideoPage(this.url, location.href) || this.source !== video.currentSrc) return false;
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
        const active = () => this.isCurrent(video, line) && video.isConnected && !video.seeking && !!this.media?.active;
        const [value] = await retryTranslation(() => this.session.translate(
          [{ id: "1", text: line.text }], "visible", partial => {
            if (partial[0]?.text) paint(partial[0].text);
          }, controller.signal, this.lookahead.context(line, this.timeline)), active, controller.signal, true);
        if (!this.isCurrent(video, line)) return;
        result = value.text;
        this.buffer.remember(line, result);
      }
      this.reconnecting = false;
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
      const lost = feedback.code === "NATIVE_DISCONNECTED" || feedback.code === "HOST_UNAVAILABLE";
      if (lost && !this.reconnecting) {
        // A failed reconnect must not start a retry loop on a paused cue.
        this.reconnecting = true;
        this.buffer.cancel();
      } else if (!["INVALID_RESPONSE", "UNTRANSLATED", "INCOMPLETE_RESPONSE", "VALUE_CHANGED",
                   "NETWORK_ERROR", "TIMEOUT", "PROVIDER_ERROR"].includes(feedback.code)) {
        this.stop(feedback.message);
        return;
      }
      this.layer.show(video, line, "");
      this.followingSeek = false;
      this.state.missed = (this.state.missed ?? 0) + 1;
      this.state.message = "";
    }
  }

  private prefetch(video: HTMLVideoElement) {
    if (this.reconnecting || (this.followingSeek && this.pending && this.current && !this.buffer.get(this.current))) return;
    if (this.timeline || this.current?.start !== undefined) this.lookahead.forecast(video, this.timeline);
  }
}
