import type { TargetLanguage } from "../../shared/languages.js";
import { contextFor } from "../../shared/translation-context.js";
import type { CaptionBuffer, TimedCaption } from "./CaptionBuffer.js";
import type { CaptionTimeline } from "./caption-timeline.js";
import type { NativeCaptions } from "./native-captions.js";
import { sameTrackLanguage } from "./youtube-language.js";
import { isAlreadyTargetLanguage } from "./language.js";

/** Use the source clock, not whichever translation finished last. A seek,
 * a gap in speech and the first visit to a cue all get the same reference. */
export class CaptionWindow {
  private after = 0;
  private live: string[] = [];

  constructor(private buffer: CaptionBuffer, private native: NativeCaptions, private target: TargetLanguage) {}

  reset() {
    this.after = 0;
    this.live = [];
  }

  leave(line?: { text: string; start?: number }) {
    if (line && line.start === undefined && this.buffer.get(line)) this.live = [...this.live.slice(-1),line.text];
  }

  private eligible(text: string, track?: CaptionTimeline) {
    return !sameTrackLanguage(track, this.target) && /\p{L}/u.test(text) && !isAlreadyTargetLanguage(text, this.target, track?.language ?? this.native.track?.language);
  }

  context(line: { start?: number }, track?: CaptionTimeline) {
    let previous = this.live;
    if (line.start !== undefined) {
      if (track) {
        const index = track.next(line.start) - 1;
        previous = track.cues.slice(Math.max(0, index - 2), index).map(c => c.text);
      } else previous = this.native.before(line.start);
      previous = previous.filter(text => text.length <= 4000 && this.eligible(text, track));
    }
    return contextFor("dialogue", undefined, previous);
  }

  warm(cue: TimedCaption, track: CaptionTimeline) {
    if (cue.text.length <= 500 && this.buffer.shouldForecast(cue) && this.eligible(cue.text, track)) {
      this.buffer.prefetch([cue], this.context(cue, track), true);
    }
  }

  forecast(video: HTMLVideoElement, track?: CaptionTimeline) {
    if (this.buffer.busy || performance.now() < this.after || sameTrackLanguage(track, this.target)) return;
    const at = video.currentTime;
    const until = at + Math.min(30, 12 * Math.max(1, video.playbackRate));
    const index = track?.next(at) ?? 0;
    const upcoming = track
      ? track.cues.slice(index, index + 10).filter(cue => cue.start <= until)
      : this.native.upcoming(at, until);
    const next: TimedCaption[] = [];
    for (const cue of upcoming) {
      if (cue.text.length > 500 || !this.buffer.shouldForecast(cue) || !this.eligible(cue.text, track)) {
        // Don't ask for two separated sequences as if one were the continuation of the other.
        if (next.length) break;
        continue;
      }
      next.push(cue);
      if (next.length === 4) break;
    }
    if (!next.length) return;
    this.after = performance.now() + 900;
    this.buffer.prefetch(next, this.context(next[0], track));
  }
}
