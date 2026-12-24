import { cueText } from "../files/document.js";
import type { Line } from "./CaptionLayer.js";

export function textOf(cue: TextTrackCue) {
  return "text" in cue && typeof cue.text === "string" ? cueText(cue.text) : "";
}

export function pickVideo() {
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

/** Only restore tracks that we enabled ourselves. A user change in the
 * player always takes precedence over Folio's temporary hidden track. */
export class NativeCaptions {
  track?: TextTrack;
  private enabled?: TextTrack;

  constructor(private owns: (track: TextTrack) => boolean, private tick: () => void) {}
  detach() {
    this.track?.removeEventListener("cuechange",this.tick);
    if (this.enabled?.mode === "hidden") this.enabled.mode = "disabled";
    this.enabled = this.track = undefined;
  }
  sync(video: HTMLVideoElement) {
    const tracks = Array.from(video.textTracks).filter(t => !this.owns(t) && (t.kind === "subtitles" || t.kind === "captions"));
    const next = tracks.find(t => t.mode === "showing") ?? tracks.find(t => t.mode === "hidden") ?? tracks[0];
    if (next === this.track) return false;
    this.detach();
    this.track = next;
    if (next?.mode === "disabled") { next.mode = "hidden"; this.enabled = next; }
    next?.addEventListener("cuechange", this.tick);
    return true;
  }
  read(video: HTMLVideoElement): Line | undefined {
    const active = Array.from(this.track?.activeCues ?? []).filter(cue =>
      cue.startTime <= video.currentTime && video.currentTime < cue.endTime);
    const cues = this.track?.cues;
    if (!active.length && video.paused && video.currentTime === 0 && cues) {
      for (let i = 0; i < cues.length && cues[i].startTime <= 0; i++) {
        if (cues[i].endTime > 0) active.push(cues[i]);
      }
    }
    const text = active.map(textOf).filter(Boolean).join("\n");
    if (text) return { text, native:this.track?.mode === "showing", start:active[0].startTime };
  }
  before(start: number) {
    const cues = this.track?.cues;
    if (!cues) return [];
    const index = this.next(cues, start) - 1;
    const values: string[] = [];
    for (let i = Math.max(0, index - 2); i < index; i++) values.push(textOf(cues[i]));
    return values;
  }

  private next(cues: TextTrackCueList, time: number) {
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].startTime <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  upcoming(time: number, until: number) {
    const cues = this.track?.cues;
    const values: {text: string; start: number}[] = [];
    if (!cues) return values;
    for (let i = this.next(cues, time); i < cues.length && cues[i].startTime <= until && values.length < 12; i++) {
      values.push({ text: textOf(cues[i]), start: cues[i].startTime });
    }
    return values;
  }
}
