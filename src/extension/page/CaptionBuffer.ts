import type { TranslationContext } from "../../shared/translation-context.js";
import type { ReadingSession } from "../reading-channel.js";
import type { CaptionTimeline } from "./caption-timeline.js";

type Source = { text: string; start?: number };
export type TimedCaption = { text: string; start: number };

// A seek constructs another object for the same cue. A re-used time with
// different words (rolling ASR) must not pick up the previous draft.
function key(source: Source) {
  return source.start + ":" + source.text;
}

interface Draft {
  latest?: string;
  onText?(text: string): void;
}

interface Forecast {
  controller: AbortController;
  seeking: boolean;
  drafts: Map<string, Draft>;
  settled: Promise<void>;
}

/** Session memory only. Partial translations may be painted for the current
 * cue, but never become cache hits before the native host confirms them. */
export class CaptionBuffer {
  private readonly ready = new Map<string, { text: string; context?: string }>();
  private youtube?: CaptionTimeline;
  private active?: Forecast;
  private live?: { source: Source; text: string };
  private readonly missed = new Set<string>();

  shouldForecast(cue: TimedCaption) {
    const id = key(cue);
    return !this.missed.has(id) && this.get(cue) === undefined;
  }

  constructor(private readonly session: Pick<ReadingSession, "translate">) {}

  // Within one watch session the same confirmed cue can reappear after a
  // language change. In addition to the start and text, match its end,
  // language and the two preceding lines used for dialogue context.
  private context(source: Source) {
    if (!this.youtube || source.start === undefined) return;
    const {cues, language} = this.youtube;
    const i = this.youtube.next(source.start) - 1;
    const cue = cues[i];
    if (cue?.start !== source.start || cue.text !== source.text) return;
    return JSON.stringify([language, cue.end, cues[i-2]?.text, cues[i-1]?.text]);
  }

  pending(source: Source) { return this.active?.drafts.has(key(source)) ?? false; }
  get busy() { return !!this.active; }
  get(source: Source) {
    if (source.start === undefined) return this.live?.source === source ? this.live.text : undefined;
    const item = this.ready.get(key(source));
    return item && item.context === this.context(source) ? item.text : undefined;
  }

  remember(source: Source, text: string) {
    if (source.start === undefined) {
      this.live = {source, text};
      return;
    }
    const id = key(source);
    this.missed.delete(id);
    this.ready.set(id, {text, context:this.context(source)});
    if (this.ready.size > 160) this.ready.delete(this.ready.keys().next().value!);
  }
  cancel() {
    this.active?.controller.abort();
    this.active = undefined;
  }
  changeTrack(track?: CaptionTimeline) {
    this.cancel();
    this.live = undefined;
    this.missed.clear();
    this.youtube = track?.source === "youtube" && track.language ? track : undefined;
    // A switch passes through a short interval with no timeline. Only keep
    // completed YouTube entries, never a native line, draft or sidecar.
    for (const [id, item] of this.ready) {
      if (!item.context || (track && !this.youtube)) this.ready.delete(id);
    }
  }
  clear() {
    this.ready.clear();
    this.changeTrack();
  }

  prefetch(upcoming: readonly TimedCaption[], context?: TranslationContext, seeking = false) {
    if (this.active || !upcoming.length) return;
    const controller = new AbortController();
    const drafts = new Map<string, Draft>();
    const blocks = upcoming.map((cue, i) => {
      drafts.set(key(cue), {});
      return { id: String(i + 1), text: cue.text };
    });
    const settled = this.session.translate(blocks, seeking ? "visible" : "prefetch", items => {
      if (controller.signal.aborted) return;
      for (const { id, text } of items) {
        const cue = upcoming[Number(id) - 1];
        const draft = cue && drafts.get(key(cue));
        if (!draft || !text) continue;
        draft.latest = text;
        draft.onText?.(text);
      }
    }, controller.signal, context).then(items => {
      if (controller.signal.aborted) return;
      for (const { id, text } of items) {
        const cue = upcoming[Number(id) - 1];
        if (cue && text) this.remember(cue, text);
      }
    }).catch(() => {
      // Do not automatically resubmit the same failed batch on each tick.
      // A failed cue gets one more chance on screen.
      if (!controller.signal.aborted) for (const cue of upcoming) {
        this.missed.add(key(cue));
        if (this.missed.size > 160) this.missed.delete(this.missed.keys().next().value!);
      }
    }).finally(() => {
      if (this.active?.controller === controller) this.active = undefined;
    });
    this.active = { controller, drafts, settled, seeking };
  }

  /** If playback catches an in-flight batch, adopt the relevant stream.
   * A stalled batch must not keep the current cue waiting indefinitely. */
  async follow(source: Source, paint: (text: string) => void, signal: AbortSignal) {
    const task = this.active;
    const draft = task?.drafts.get(key(source));
    if (!task || !draft || signal.aborted) return;
    let idle: ReturnType<typeof setTimeout>;
    let release!: () => void;
    const interrupted = new Promise<void>(resolve => { release = resolve; });
    const onText = (text: string) => {
      clearTimeout(idle);
      if (signal.aborted || task.controller.signal.aborted) return;
      paint(text);
      if (!task.seeking) idle = setTimeout(release, 900);
    };
    signal.addEventListener("abort", release, { once: true });
    task.controller.signal.addEventListener("abort", release, { once: true });
    draft.onText = onText;
    if (draft.latest) onText(draft.latest);
    // A single seek request already has visible priority. Retrying the
    // same prompt competes with its own response on a shared decoder.
    else if (!task.seeking) idle = setTimeout(release, 150);
    try {
      await Promise.race([task.settled, interrupted]);
      if (signal.aborted || task.controller.signal.aborted) return;
      if (this.active === task) this.cancel();
      return this.get(source);
    } finally {
      clearTimeout(idle!);
      signal.removeEventListener("abort", release);
      task.controller.signal.removeEventListener("abort", release);
      if (draft.onText === onText) draft.onText = undefined;
    }
  }
}
