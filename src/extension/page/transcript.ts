import { CaptionTimeline, type Cue } from "./caption-timeline.js";

const rows = "transcript-segment-view-model, ytd-transcript-segment-renderer";
const show = "ytd-watch-metadata ytd-video-description-transcript-section-renderer button";
const visiblePanel = 'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';

interface Segment { start: number; text: string }

function stamp(label: string) {
  if (!/^(?:\d{1,3}:)?\d{1,3}:[0-5]\d$/u.test(label)) return NaN;
  return label.split(":").reduce((n,item) => n * 60 + Number(item), 0);
}

/** Read only the transcript panel visible for this video. The accessibility
 * duplicate of the clock, chapter labels and comments never enter a cue. */
export function segments(panel: Element) {
  const found: Segment[] = [];
  for (const node of panel.querySelectorAll(rows)) {
    const clock = node.querySelector(".ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp");
    const label = node.querySelector('span[role="text"], .segment-text');
    const start = stamp(clock?.textContent?.trim() ?? "");
    const text = label?.textContent?.trim().replace(/\s+/gu," ");
    if (!text || text.length > 2000 || !Number.isFinite(start)) continue;
    const previous = found.at(-1);
    if (previous?.start === start) {
      if (previous.text !== text) previous.text += " " + text;
    } else if (!previous || previous.start < start) found.push({start,text});
  }
  return found;
}

function divide(text: string, width: number, duration: number) {
  if (text.length <= width || duration < 3) return [text];
  const size = Math.max(width, Math.ceil(text.length / Math.max(1,Math.floor(duration/2))));
  const parts = [];
  while (text.length > size) {
    const half = Math.round(size * .46);
    const area = text.slice(0,size+1);
    const match = [...area.matchAll(/[.?!;:。！？；，、](?:\s+|$)|[。！？；，、]/gu)].at(-1);
    let boundary = match ? match.index + 1 : 0;
    if (boundary < half) boundary = area.lastIndexOf(" ");
    if (boundary < half) {
      if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(area)) break;
      boundary = size - (/[\uD800-\uDBFF]/u.test(area[size-1]) ? 1 : 0);
    }
    parts.push(text.slice(0,boundary).trim());
    text = text.slice(boundary).trim();
  }
  if (text) parts.push(text);
  return parts;
}

/** Public transcripts supply starts rounded to a second. Interpolate only
 * within that segment and cap the tail over silences. Never alter real cues. */
export function transcriptTimeline(lines: Segment[], duration: number) {
  if (!lines.length || lines.length > 12_000 || !Number.isFinite(duration)) return;
  const cues: Cue[] = [];
  for (const [i,{start,text}] of lines.entries()) {
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
    const length = Math.min(duration, lines[i+1]?.start ?? Infinity, start + 2 + text.length/(cjk ? 3.2 : 8)) - start;
    if (length <= 0) continue;
    const parts = divide(text,cjk ? 40 : 93,length);
    const total = parts.reduce((n,p)=>n+p.length,0);
    let at = start, used = 0;
    for (const p of parts) {
      used += p.length;
      const end = start + length * used / total;
      cues.push({start:at,end,text:p});
      at = end;
    }
  }
  return cues.length && cues.length <= 12000 ? new CaptionTimeline("transcript",cues) : undefined;
}

function watchFor(video: HTMLVideoElement) {
  const watch = video.closest("ytd-watch-flexy");
  const id = new URL(location.href).searchParams.get("v");
  if (!watch || !id || (watch.hasAttribute("video-id") && watch.getAttribute("video-id") !== id)) return;
  return watch;
}

export function hasTranscriptAction(video: HTMLVideoElement) {
  return !!watchFor(video)?.querySelector(show);
}

// Only the current watch page's public transcript control. Never toggle CC,
// follow a link, or take over a panel the viewer is already using.
export function openTranscript(video: HTMLVideoElement, manual: boolean) {
  const watch = watchFor(video);
  if (!watch || !manual && [...watch.querySelectorAll(visiblePanel)].some(p => p.getClientRects().length)) return false;
  const buttons = () => [...watch.querySelectorAll<HTMLButtonElement>(show)]
    .filter(b => !b.disabled && !b.form && !b.closest('a,[inert]'));
  const candidates = buttons();
  if (!candidates.length) return false;
  if (!candidates.some(b => b.getClientRects().length)) {
    const expand = watch.querySelector<HTMLElement>("ytd-watch-metadata #description-inline-expander #expand");
    if (expand?.getClientRects().length && !expand.closest("a,form,[inert]")) expand.click();
  }
  const button = buttons().find(b => b.getClientRects().length);
  button?.click();
  return !!button;
}

export function panelFor(video: HTMLVideoElement) {
  const watch = watchFor(video);
  if (!watch) return;
  for (const panel of watch.querySelectorAll(visiblePanel)) {
    if (panel.getClientRects().length && panel.querySelector(rows)) return panel;
  }
}
