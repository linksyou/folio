import { cueText, displayText, type Passage } from "./document.js";

export class LocalPlayer {
  private url?: string;
  private subtitles?: TextTrack;
  private cues = new Map<number, VTTCue>();

  constructor(private video: HTMLVideoElement, private onCue: (ids: number[]) => void) {}

  private readonly highlight = () => {
    const time = this.video.currentTime;
    this.onCue(Array.from(this.subtitles?.activeCues ?? [])
      .filter(cue => time >= cue.startTime && time < cue.endTime).map(cue => Number(cue.id)));
  };

  get attached() { return !!this.url; }

  open(file: File, passages: Passage[]) {
    this.reset();
    this.url = URL.createObjectURL(file);
    this.video.src = this.url;
    this.subtitles ??= this.video.addTextTrack("subtitles", "Folio");
    this.subtitles.mode = "showing";
    this.subtitles.addEventListener("cuechange", this.highlight);
    for (const [i, part] of passages.entries()) {
      if (!part.cue) continue;
      const cue = new VTTCue(part.cue.start, part.cue.end, "");
      cue.id = String(i);
      this.cues.set(i, cue);
      this.subtitles.addCue(cue);
    }
  }

  update(i: number, part: Passage, result: string | undefined, bilingual: boolean) {
    const cue = this.cues.get(i);
    if (!cue) return;
    const source = cueText(part.source);
    const text = result ? displayText(part, result) : "";
    const lines = [bilingual || !text ? source : "", text && text !== source ? text : ""].filter(Boolean);
    cue.text = (lines.join("\n") || source).replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  }

  seek(index: number) {
    const cue = this.cues.get(index);
    // Chromium includes both adjacent cues at the exact shared boundary when paused.
    if (this.url && cue) this.video.currentTime = cue.startTime + Math.min(0.01, (cue.endTime - cue.startTime) / 2);
  }

  reset() {
    if (!this.url) return;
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
