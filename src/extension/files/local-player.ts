import { captionLines, defaultCaptions, observeCaptions, positionCue, updateCue } from "../caption-style.js";
import { cueText, displayText, type Passage } from "./document.js";
import { captionWidth, CueFit } from "./cue-fit.js";

export class LocalPlayer {
  private fit: CueFit;
  private url?: string;
  private subtitles?: TextTrack;
  private cues = new Map<number, VTTCue>();

  private style = defaultCaptions;

  constructor(private video: HTMLVideoElement, private onCue: (ids: number[]) => void, refresh: () => void) {
    this.fit = new CueFit(video);
    observeCaptions(style => {
      this.fit.offset = style.offset;
      this.fit.schedule();
      const moved = this.style.offset !== style.offset;
      const reordered = this.style.translationFirst !== style.translationFirst;
      this.style = style;
      this.video.style.setProperty("--cue-opacity", String(style.opacity/100));
      this.video.style.setProperty("--cue-size", String(style.size/100));
      if (moved) for (const cue of this.cues.values()) positionCue(cue, style);
      if (reordered) refresh();
    });
  }

  private readonly highlight = () => {
    this.fit.schedule();
    const time = this.video.currentTime;
    this.onCue(Array.from(this.subtitles?.activeCues ?? [])
      .filter(cue => time >= cue.startTime && time < cue.endTime).map(cue => Number(cue.id)));
  };

  // Chromium can finish decoding the paused poster frame without activating
  // cues at time zero. Re-evaluate that same timestamp once, never a later
  // frame and never after the viewer has already started or scrubbed.
  private readonly firstFrame = () => {
    const video = this.video;
    const track = this.subtitles;
    if (!this.url || video.currentSrc !== this.url || video.currentTime !== 0 || video.seeking || !video.paused) return;
    if (track?.mode !== "showing" || track.activeCues?.length || track.cues?.[0]?.startTime !== 0) return;
    video.currentTime = 0;
  };

  get attached() { return !!this.url; }

  open(file: File, passages: Passage[]) {
    this.reset();
    this.url = URL.createObjectURL(file);
    this.video.addEventListener("loadeddata", this.firstFrame, { once: true });
    this.video.src = this.url;
    this.subtitles ??= this.video.addTextTrack("subtitles", "Folio");
    this.subtitles.mode = "showing";
    this.fit.observe(this.subtitles);
    this.subtitles.addEventListener("cuechange", this.highlight);
    for (const [i, part] of passages.entries()) {
      if (!part.cue) continue;
      const cue = new VTTCue(part.cue.start, part.cue.end, "");
      cue.id = String(i);
      cue.size = captionWidth;
      positionCue(cue,this.style);
      this.cues.set(i, cue);
      this.subtitles.addCue(cue);
    }
  }

  update(i: number, part: Passage, result: string | undefined, bilingual: boolean) {
    const cue = this.cues.get(i);
    if (!cue) return;
    const source = cueText(part.source);
    const text = result ? displayText(part, result) : "";
    const translated = text && text !== source ? text : "";
    const escaped = captionLines(bilingual || !translated ? source : "", translated, this.style);
    const time = this.video.currentTime;
    updateCue(cue, escaped, time);
    if (time >= cue.startTime && time < cue.endTime) this.fit.schedule();
  }

  seek(index: number) {
    const cue = this.cues.get(index);
    // Chromium includes both adjacent cues at the exact shared boundary when paused.
    if (this.url && cue) this.video.currentTime = cue.startTime + Math.min(0.01, (cue.endTime - cue.startTime) / 2);
  }

  reset() {
    if (!this.url) return;
    this.video.removeEventListener("loadeddata", this.firstFrame);
    this.fit.reset();
    this.subtitles?.removeEventListener("cuechange", this.highlight);
    this.onCue([]);
    this.video.pause();
    for (const cue of this.cues.values()) this.subtitles?.removeCue(cue);
    this.cues.clear();
    this.video.removeAttribute("src");
    this.video.load();
    URL.revokeObjectURL(this.url);
    this.url = undefined;
  }
}
