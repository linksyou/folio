import { CaptionTimeline, type Cue } from "./caption-timeline.js";

const rows = "transcript-segment-view-model, ytd-transcript-segment-renderer";
const action = "ytd-video-description-transcript-section-renderer button";
const description = 'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-structured-description"]';
const show = `ytd-watch-metadata ${action}, ${description} ${action}`;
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
    if (!text || text.length > 2000 || !Number.isFinite(start) || start >= 604800) continue;
    const previous = found.at(-1);
    if (previous?.start === start) {
      if (previous.text !== text && previous.text.length + text.length < 4000) previous.text += " " + text;
    } else if (!previous || previous.start < start) found.push({start,text});
  }
  return found;
}

// Balance the remaining words across the remaining time. A greedy line
// break at the maximum width can leave a single word on screen for 200 ms.
function divide(text: string, width: number, duration: number) {
  const count = Math.min(Math.ceil(text.length / width), Math.floor(duration / 1.8));
  const parts: string[] = [];
  for (let remaining = count; remaining > 1; remaining--) {
    const ideal = text.length / remaining;
    const range = text.slice(0, Math.ceil(ideal * 1.4) + 1);
    let at = 0, best = Infinity;
    for (const match of range.matchAll(/[。！？；，、]|[.!?;,:](?=\s)|\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)) {
      const end = match.index + match[0].length;
      const distance = Math.abs(end - ideal) / ideal;
      if (distance > .38) continue;
      const penalty = /[.?!。！？]/u.test(match[0]) ? 0 : /[,;:，、；]/u.test(match[0]) ? .11 : .24;
      if (distance + penalty < best) { at = end; best = distance + penalty; }
    }
    if (!at) break;
    parts.push(text.slice(0,at).trim());
    text = text.slice(at).trim();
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
    const length = Math.min(604800, duration, lines[i+1]?.start ?? Infinity, start + 2 + text.length/(cjk ? 3.2 : 8)) - start;
    if (length <= 0) continue;
    const parts = divide(text,cjk ? 40 : 93,length);
    const total = parts.reduce((n,p)=>n+p.length,0);
    let at = start, used = 0;
    for (const [index,p] of parts.entries()) {
      used += p.length;
      const end = index === parts.length - 1 ? start + length : Math.max(at + 1.8,
        Math.min(start + length * used / total, start + length - (parts.length - index - 1) * 1.8));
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

function visible(node: Element) {
  return !!node.getClientRects().length && getComputedStyle(node).visibility === "visible";
}

function allowed(node: HTMLElement) {
  return !node.matches(':disabled,[aria-disabled="true"]') && !node.closest("a,form,[inert]")
    && !(node instanceof HTMLButtonElement && node.form);
}

function actions(watch: Element) {
  return [...watch.querySelectorAll<HTMLButtonElement>(show)].filter(allowed);
}

function sidebar(watch: Element) {
  // On the side-rail layout a hidden copy of the description already tells
  // us if the public transcript exists. Never click that hidden button.
  return [...watch.querySelectorAll<HTMLButtonElement>("#fixed-side-menu yt-side-rail-view-model button")]
    .find(button => {
      const label = (button.ariaLabel || button.textContent || "").split(/[,，:：]/u)[0].trim();
      return /^(?:description|说明|說明|简介|簡介|视频说明|影片說明|概要欄|説明|설명|descripción|beschreibung|descrição|descrizione|описание)$/iu.test(label)
        && button.ariaPressed !== "true" && allowed(button) && visible(button);
    });
}

export function hasTranscriptAction(video: HTMLVideoElement) {
  const watch = watchFor(video);
  if (!watch) return false;
  return actions(watch).some(b => visible(b) || !!b.closest("ytd-watch-metadata")) ||
    !!watch.querySelector(description + " " + action) && !!sidebar(watch);
}

function panels(watch: Element) {
  return [...watch.querySelectorAll(visiblePanel)].filter(visible);
}

/** Some pages paint the transcript button only after the description
 * opens. Wait for it without clicking a second toggle. If the first click
 * did nothing at all during hydration, allow one retry. A panel that was
 * opened and then closed by the viewer stays closed. */
export class TranscriptOpener {
  private phase?: "description" | "transcript";
  private until = 0;
  private retry = false;
  private observed = false;
  private rail = false;
  private existing = new Set<Element>();

  get pending() { return !!this.phase && performance.now() < this.until; }

  cancel() { this.phase = undefined; this.existing.clear(); }

  open(video: HTMLVideoElement, manual: boolean) {
    const watch = watchFor(video);
    if (!watch) return false;
    this.existing = new Set(panels(watch));
    if (!manual && this.existing.size) return false;
    const buttons = actions(watch);
    if (!buttons.length) return false;
    const button = buttons.find(visible);
    this.observed = false;
    this.rail = false;
    if (button) {
      this.click(button, true);
      return true;
    }
    const expand = watch.querySelector<HTMLElement>("ytd-watch-metadata #description-inline-expander #expand");
    const inline = expand && allowed(expand) && visible(expand);
    const toggle = inline ? expand : sidebar(watch);
    if (!toggle) return false;
    this.rail = !inline;
    this.phase = "description";
    this.until = performance.now() + 5000;
    toggle.click();
    this.advance(video);
    return true;
  }

  private click(button: HTMLButtonElement, retry: boolean) {
    this.phase = "transcript";
    this.until = performance.now() + 5000;
    this.retry = retry;
    button.click();
  }

  advance(video: HTMLVideoElement) {
    if (!this.phase) return;
    const watch = watchFor(video);
    if (!watch) return this.cancel();
    const opened = panels(watch);
    const other = opened.some(panel => !this.existing.has(panel) && (!this.rail || !panel.matches(description)));
    if (other || this.observed && !opened.length) return this.cancel();
    if (opened.length) this.observed = true;
    if (this.phase === "description") {
      const button = actions(watch).find(visible);
      if (button) return this.click(button, true);
      if (!this.pending) this.cancel();
    } else if (!this.pending) {
      const button = this.retry && actions(watch).find(visible);
      if (button) this.click(button, false);
      else this.cancel();
    }
  }
}

export function panelFor(video: HTMLVideoElement) {
  const watch = watchFor(video);
  if (!watch) return;
  for (const panel of watch.querySelectorAll(visiblePanel)) {
    if (panel.getClientRects().length && panel.querySelector(rows)) return panel;
  }
}
