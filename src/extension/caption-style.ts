export const CAPTION_STYLE = "folio.captionStyle";
export const defaultCaptions = {size:100,opacity:80,offset:0,translationFirst:false};
export type CaptionStyle = typeof defaultCaptions;

export function captionStyle(value: unknown): CaptionStyle {
  const raw = value && typeof value === "object" ? value as Partial<CaptionStyle> : {};
  const valid = (key:"size" | "opacity" | "offset", low:number, high:number) => {
    const n = raw[key];
    return typeof n === "number" && Number.isFinite(n) ? Math.max(low, Math.min(high, Math.round(n))) : defaultCaptions[key];
  };
  return {size: valid("size",75,150), opacity:valid("opacity",0,100), offset:valid("offset",0,60),
    translationFirst: raw.translationFirst === true};
}

/** Local, presentation-only. A late first read cannot overwrite a newer slider event. */
export function observeCaptions(onChange: (style: CaptionStyle)=>void, signal?:AbortSignal) {
  let updated = false;
  const change = (changes:Record<string,chrome.storage.StorageChange>,area:string) => {
    if (area !== "local" || !changes[CAPTION_STYLE] || signal?.aborted) return;
    updated = true;
    onChange(captionStyle(changes[CAPTION_STYLE].newValue));
  };
  chrome.storage.onChanged?.addListener(change);
  signal?.addEventListener("abort",()=>{
    try { chrome.storage.onChanged?.removeListener(change); } catch { /* Extension unloaded */ }
  }, {once:true});
  void chrome.storage.local.get(CAPTION_STYLE).then(values=>{
    if (!updated && !signal?.aborted) onChange(captionStyle(values[CAPTION_STYLE]));
  }).catch(()=>{ /* The player can still use its defaults. */ });
}

/** Display preferences never change the stored lines or the exported file. */
export function captionLines(original: string, translation: string, style: CaptionStyle) {
  const pair = style.translationFirst ? [translation, original] : [original, translation];
  return pair.filter(Boolean).join("\n").replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

export function positionCue(cue:VTTCue, style:CaptionStyle) {
  cue.snapToLines = false;
  cue.lineAlign = "end";
  cue.line = 82 - style.offset;
}

/** Chromium can keep painting its cached display tree after cue.text changes.
 * Invalidate just the active cue in the same task. Do not seek, reorder the
 * track, toggle the user's captions or restart the playback clock. */
export function updateCue(cue: VTTCue, text: string, time: number) {
  if (text === cue.text) return;
  cue.text = text;
  repaintCue(cue, time);
}

export function repaintCue(cue: VTTCue, time: number) {
  if (cue.track?.mode !== "showing" || time < cue.startTime || time >= cue.endTime) return;
  const line = cue.line;
  cue.line = line === 0 ? 1 : 0;
  cue.line = line;
}
