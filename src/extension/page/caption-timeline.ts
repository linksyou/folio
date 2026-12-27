import { cueText } from "../files/document.js";
import { subtitles } from "../files/subtitles.js";

export interface Cue { start: number; end: number; text: string }
export type CueSource = "transcript" | "youtube" | "bilibili" | "file";
export const trackLimit = 2_000_000;
const maxCues = 12_000;

function clean(text: string) {
  return cueText(text).replace(/[\p{Z}\n\r\t]+/gu," ").trim();
}
function words(text: string) {
  return text.trim().replace(/\s+/gu," ").toLowerCase();
}

function valid(cue: Cue) {
  return Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start &&
    cue.start >= 0 && cue.end <= 604800 && cue.text.length > 0 && cue.text.length <= 4000;
}

export class CaptionTimeline {
  constructor(readonly source: CueSource, readonly cues: Cue[], readonly language?: string) {
    if (!cues.length || cues.length > maxCues || cues.some((c,i) => !valid(c) || i && c.start < cues[i-1].start)) {
      throw new Error("字幕时间轴无效");
    }
  }

  next(time: number) {
    let lo = 0, hi = this.cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cues[mid].start <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  at(time: number) {
    const cue = this.cues[this.next(time) - 1];
    return cue?.end > time ? cue : undefined;
  }

  /** YouTube's on-screen CC and its media timestamps can change on
   * different frames. Keep a matching cue's own cache key until the
   * visible words change. A real language or track conflict stays live. */
  forPlayer(time: number, visible?: string, current?: { start?: number }) {
    if (!visible || this.source === "file") return this.at(time);
    const i = this.next(time);
    const last = this.cues[i - 1];
    const active = last?.end > time ? last : undefined;
    const text = words(visible);
    const expected = active && words(active.text);
    if (expected === text) return active;
    if (this.source === "youtube") {
      const previous = active ? this.cues[i - 2] : last;
      const next = this.cues[i];
      // Never search the whole track for a repeated phrase. A seek clears
      // current, and ongoing playback can retain only the adjacent line.
      if (previous && (current?.start === previous.start || time - previous.end <= 1) &&
          words(previous.text) === text) return previous;
      if (next && next.start - time <= 1 && words(next.text) === text) return next;
    }
    return expected && (expected.includes(text) || text.includes(expected)) ? active : undefined;
  }
}

export function localTimeline(raw: string, format: "srt" | "vtt") {
  if (!raw || raw.length > trackLimit || raw.includes("\0")) throw Error("字幕文件无效");
  const file = subtitles(raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu,"\n"), format);
  const lines = file.passages.map(p => ({...p.cue!,text:clean(p.source)})).filter(c => c.text);
  return new CaptionTimeline("file", lines.sort((a,b) => a.start-b.start));
}

const endSentence = /[.?!。？！…][”’"'\])》」]*$/u;
const speaker = /^(?:[-–—>[(（【]|[\p{Lu}][\p{L} .'-]{1,22}:)/u;
const script = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const glue = (left: string, right: string) => script.test(left.slice(-1)) || /^[,.!?，。？！]/u.test(right)
  ? left + right : left + " " + right;

/** ASR emits a stream of words, often followed by a separate newline event.
 * Stop at pauses, sentence ends, speaker changes or the readable line width. */
export function phrases(cues: Cue[]) {
  const result: Cue[] = [];
  for (const cue of cues) {
    if (!valid(cue)) continue;
    const last = result.at(-1);
    if (last && last.start <= cue.start) {
      if (cue.text === last.text && cue.start < last.end) { last.end = Math.max(last.end,cue.end); continue; }
      if (cue.start - last.end <= .42 && !endSentence.test(last.text) && !speaker.test(cue.text) &&
          cue.end - last.start <= 7 && last.text.length + cue.text.length < (script.test(cue.text) ? 44 : 106)) {
        last.text = glue(last.text, cue.text);
        last.end = Math.max(last.end, cue.end);
        continue;
      }
      last.end = Math.min(last.end, cue.start);
    }
    result.push({...cue});
  }
  return result.filter(valid);
}

interface Event {
  tStartMs: number;
  dDurationMs: number;
  aAppend?: number;
  segs?: {utf8: string; tOffsetMs?: number}[];
}
function youtube(body: { events?: Event[] }, automatic: boolean) {
  if (!Array.isArray(body.events) || body.events.length > 4 * maxCues) return [];
  const items: Cue[] = [];
  for (const event of body.events) {
    if (!Array.isArray(event?.segs) || !Number.isFinite(event.tStartMs) || !Number.isFinite(event.dDurationMs)) continue;
    const text = clean(event.segs.map(s => typeof s?.utf8 === "string" ? s.utf8 : "").join(""));
    if (!text) continue;
    const start = event.tStartMs / 1000;
    const end = start + event.dDurationMs / 1000;
    const prior = items.at(-1);
    if (prior && start < prior.end && start > prior.start && automatic) prior.end = start;
    if (event.aAppend === 1 && prior && !endSentence.test(prior.text) && start - prior.end < .2 &&
        end - prior.start <= 7 && text.length + prior.text.length < 100) {
      prior.text = glue(prior.text,text);
      prior.end = end;
    } else if (end > start) items.push({start,end,text});
  }
  return automatic ? phrases(items) : items;
}

interface Entry { from: number; to: number; content: string }
function bilibili(body: {body?:Entry[]}) {
  if (!Array.isArray(body.body) || body.body.length > maxCues) return [];
  return body.body.filter(item => typeof item?.content === "string")
    .map(({from,to,content}) => ({start:from,end:to,text:clean(content)})).filter(valid);
}

export function jsonTimeline(raw: string, source: "youtube" | "bilibili", automatic: boolean, language?: string) {
  if (!raw || raw.length > trackLimit) return;
  try {
    const body = JSON.parse(raw);
    const cues = source === "youtube" ? youtube(body,automatic) : bilibili(body);
    return new CaptionTimeline(source, cues, language);
  } catch { return; }
}
