import { CaptionControls } from "./CaptionControls.js";
import {captionLines, defaultCaptions, positionCue, updateCue, type CaptionStyle} from "../caption-style.js";

export interface Line { text: string; native: boolean; start?: number; element?: Element }

export class CaptionLayer {
  private host = document.createElement("div");
  private translation = document.createElement("span");
  private original = document.createElement("span");
  private fullscreen?: HTMLTrackElement;
  private cue?: VTTCue;

  private style = defaultCaptions;
  private controls: CaptionControls;

  appearance(style:CaptionStyle) {
    if (style.translationFirst !== this.style.translationFirst) {
      if (style.translationFirst) this.original.before(this.translation);
      else this.original.after(this.translation);
    }
    this.style = style;
    this.controls.sync(style,this.bilingual);
    this.host.style.setProperty("--folio-opacity",String(style.opacity/100));
    if (this.cue) positionCue(this.cue,style);
  }

  constructor(refresh:()=>void) {
    this.host.dataset.folioUi = "captions";
    const root = this.host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial;position:fixed!important;z-index:2147483645!important;display:block;
        transform:translate(-50%,-100%);pointer-events:none!important;text-align:center;
        color:#fff;font:500 clamp(15px,2vw,26px)/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
      :host([hidden]),span:empty{display:none!important}
      span{display:block;margin:3px auto;padding:0 .3em;width:fit-content;max-width:100%;
        box-sizing:border-box;text-shadow:0 1px 2px #000a,0 0 12px #0006;
        text-wrap:balance;overflow-wrap:anywhere;white-space:pre-line}
      .original{font-size:.82em;color:#f2f2f0;font-weight:500}
      .translation{font-size:1.1em;font-weight:600;letter-spacing:.02em}
    `;
    this.original.className = "original";
    this.translation.className = "translation";
    root.append(style, this.original, this.translation);
    this.controls = new CaptionControls(root, next => {
      this.appearance(next);
      refresh();
    });
    this.appearance(this.style);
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
    const font = Math.max(14, Math.min(rect.width*.036, rect.height*.075, 28)) * this.style.size / 100;
    this.host.style.fontSize = font.toFixed(1)+"px";
    const controls = Math.min(rect.height * .30, 56);
    const avoid = line.native ? Math.min(rect.height * .46, controls+font*2.5) : controls;
    const bottom = Math.min(r?.height ? r.top - 6 : rect.bottom - avoid, rect.bottom - controls - this.style.offset * rect.height / 100);
    this.host.style.left = `${rect.x + rect.width / 2}px`;
    this.host.style.width = `${Math.min(rect.width * .94, 1000)}px`;
    this.host.hidden = !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight
      || !this.translation.textContent && !this.original.textContent;
    if (!this.host.hidden) {
      // Fit long bilingual cues above the controls, even in a small player.
      const available = Math.min(rect.height - controls, r?.height ? r.top - rect.top - 6 : Infinity) - 4;
      let height = this.host.offsetHeight;
      if (height > available && font > 11) {
        this.host.style.fontSize = Math.max(11, Math.floor(font * Math.sqrt(Math.max(1,available)/height)))+"px";
        height = this.host.offsetHeight;
      }
      const top = Math.min(rect.bottom - controls, Math.max(rect.top + height + 3,bottom));
      this.host.style.top = top+"px";
      this.controls.position(rect, top, height);
    }
  }

  // A fullscreen <video> cannot paint a sibling overlay. Add a removable,
  // local track only in this mode. Do not change any of the player's cues.
  private showFullscreen(video: HTMLVideoElement) {
    const text = captionLines(this.original.textContent ?? "", this.translation.textContent ?? "", this.style);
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
      positionCue(this.cue,this.style);
      const ready = () => {
        if (track !== this.fullscreen || !this.cue) return;
        track.kind = "captions";
        track.track.mode = "showing";
        track.track.addCue(this.cue);
      };
      track.onload = ready;
      track.onerror = ready;
    } else if (this.cue) updateCue(this.cue, text, video.currentTime);
  }

  owns(track: TextTrack) { return track === this.fullscreen?.track; }

  private leaveFullscreen() {
    this.fullscreen?.remove();
    this.fullscreen = this.cue = undefined;
  }

  bilingual = true;
  show(video: HTMLVideoElement, line: Line, text: string) {
    const translated = text.trim() === line.text.trim() ? "" : text;
    const original = !line.native && (this.bilingual || !translated) ? line.text : "";
    if (this.original.textContent !== original) this.original.textContent = original;
    if (this.translation.textContent !== translated) this.translation.textContent = translated;
    this.position(video, line);
  }

  setBilingual(value: boolean, video?: HTMLVideoElement, line?: Line) {
    this.bilingual = value;
    this.controls.sync(this.style,value);
    if (!video || !line) return;
    this.show(video, line, this.translation.textContent ?? "");
  }
  hide() { this.host.hidden = true; this.original.textContent = this.translation.textContent = ""; this.leaveFullscreen(); }
  remove() { this.controls.remove(); this.leaveFullscreen(); this.host.remove(); }
}
