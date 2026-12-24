import { repaintCue } from "../caption-style.js";

// The native caption box leaves 4% on each side of the frame.
export const captionWidth = 92;

/** Largest readable size for the current lines. Widths are measured at
 * one em. Leave space for native transport controls and for word wrapping. */
export function captionCeiling(width: number, height: number, advances: number[], offset: number) {
  if (!width || !height || !advances.length) return;
  const lineWidth = width * (captionWidth / 100) * 0.94;
  const usable = Math.min(height - 72, height * (82 - offset) / 100);
  const fits = (px: number) => {
    const rows = advances.reduce((sum, em) => sum + Math.max(1, Math.ceil(em * px / lineWidth)), 0);
    return rows * px * 1.32 <= usable;
  };
  let low = 11;
  let high = Math.ceil(Math.max(14, height * 0.06) * 1.5);
  if (fits(high)) return;
  while (high - low > 1) {
    const mid = (high + low) >>> 1;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

/** Measure only currently visible cues, once per frame. The track and
 * download keep the original text, line breaks and timing. */
export class CueFit {
  private meter = document.createElement("canvas").getContext("2d");
  private frame?: number;
  private size?: DOMRectReadOnly;
  private resize = new ResizeObserver(([entry]) => {
    this.size = entry.contentRect;
    this.schedule();
  });
  private track?: TextTrack;
  private sought = false;
  offset = 0;

  constructor(private video: HTMLVideoElement) {
    if (this.meter) this.meter.font = "100px system-ui, sans-serif";
    video.addEventListener("seeked", () => {
      if (!this.track || !video.paused) return;
      this.sought = true;
      this.schedule();
    });
  }

  observe(track: TextTrack) {
    this.track = track;
    this.resize.observe(this.video);
  }

  schedule() {
    if (!this.track || this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      const {size, meter, video} = this;
      if (!size || !meter) return;
      const active = Array.from(this.track?.activeCues ?? [])
        .filter((cue): cue is VTTCue => cue.startTime <= video.currentTime && video.currentTime < cue.endTime);
      const lines = active.flatMap(cue => cue.text.split(/\r?\n/u));
      const advances = lines.map(line => meter.measureText(line).width / 100);
      const limit = captionCeiling(size.width, size.height, advances, this.offset);
      const value = limit ? limit + "px" : "";
      const resized = video.style.getPropertyValue("--cue-ceiling") !== value;
      if (resized) video.style.setProperty("--cue-ceiling", value);
      // A paused seek may have laid out the initial cue before the final
      // font size was known. Refresh only the active cues, never seek again.
      if ((resized || this.sought) && video.paused && !video.seeking) {
        for (const cue of active) repaintCue(cue, video.currentTime);
      }
      this.sought = false;
    });
  }

  reset() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = this.track = this.size = undefined;
    this.resize.disconnect();
    this.sought = false;
    this.video.style.removeProperty("--cue-ceiling");
  }
}
