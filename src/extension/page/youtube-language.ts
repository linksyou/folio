import type { TargetLanguage } from "../../shared/languages.js";
import type { CaptionTimeline } from "./caption-timeline.js";
import { isAlreadyTargetLanguage } from "./language.js";
import { panelFor } from "./transcript.js";

// An explicit language on the selected YouTube track is more reliable than
// trying to infer it from an isolated name, credit or sound effect.
export function sameTrackLanguage(track: CaptionTimeline | undefined, target: TargetLanguage) {
  if (track?.source !== "youtube" || !track.language) return false;
  const code = track.language.toLowerCase();
  if (target === "zh-CN") return /^zh-(?:hans(?:-|$)|cn$|sg$)/u.test(code);
  if (target === "zh-TW") return /^zh-(?:hant(?:-|$)|tw$|hk$|mo$)/u.test(code);
  return code.split("-")[0] === target;
}

/** A transcript can default to the other Chinese script. Offer the original
 * language picker without suppressing legitimate script conversions. */
export function chineseSource(track: CaptionTimeline | undefined, target: TargetLanguage) {
  if (!track || (target !== "zh-CN" && target !== "zh-TW")) return false;
  if (track.source === "youtube") return /^zh(?:-|$)/iu.test(track.language ?? "");
  if (track.source !== "transcript") return false;
  const sample = track.cues.slice(0,12).map(cue => cue.text).join(" ").slice(0,1500);
  return /\p{Script=Han}/u.test(sample) &&
    (isAlreadyTargetLanguage(sample, "zh-CN") || isAlreadyTargetLanguage(sample, "zh-TW"));
}

const names = new Intl.DisplayNames("zh-CN", {type:"language", fallback:"none"});

export function unavailableCaption(language?: string) {
  if (!language) return "还没读到字幕";
  const code = language.split("-")[0];
  const label = /^[A-Za-z]{2,3}$/u.test(code) ? names.of(code) : undefined;
  return "未读到" + (label || "所选") + "字幕";
}

const subtitles = /^(?:字幕|字幕语言|字幕語言|subtitles(?:\/cc)?|captions|closed captions|자막|sous-titres|untertitel|subtítulos|legendas|sottotitoli|субтитры)(?:\s*\(\d+\))?$/iu;
const transcriptSettings = /^(?:转写设置|转录设置|文字稿設定|轉錄稿設定|transcript settings)$/iu;

function usable(element: HTMLElement) {
  return element.isConnected && !element.closest("a,form,[inert],[hidden],[aria-disabled=true]") &&
    !element.matches(":disabled") && !(element instanceof HTMLButtonElement && element.form);
}

function sourceControl(video: HTMLVideoElement, transcript: boolean) {
  if (transcript && !document.fullscreenElement) {
    const panel = panelFor(video);
    const menu = [...panel?.querySelectorAll("button") ?? []].find(button =>
      !!button.getClientRects().length && usable(button) && transcriptSettings.test(button.ariaLabel ?? ""));
    if (menu) return {button:menu};
  }
  const player = video.closest(".html5-video-player");
  const button = player?.querySelector<HTMLButtonElement>("button.ytp-settings-button");
  const cc = player?.querySelector<HTMLButtonElement>("button.ytp-subtitles-button");
  if (button && cc && usable(button) && usable(cc) && button.getClientRects().length) return {button,player};
}

export function hasLanguageMenu(video: HTMLVideoElement, transcript: boolean) {
  return !!sourceControl(video, transcript);
}

// YouTube adds this menu outside the transcript panel, usually one render later.
// Limit the action to the language row. Never click an option or a radio button.
function revealLanguages(button: HTMLButtonElement, active: () => boolean) {
  const start = performance.now();
  const locate = () => {
    if (!button.isConnected || !active()) return;
    const row = [...document.querySelectorAll<HTMLElement>(
      "yt-transcript-settings-view-model yt-list-item-view-model .ytListItemViewModelTitle"
    )].find(node => usable(node) && node.getClientRects().length &&
      /^(?:语言|語言|Language|言語|언어|Langue|Sprache|Idioma)$/iu.test(node.textContent?.trim() ?? ""));
    if (row) row.click();
    else if (performance.now() - start < 400) requestAnimationFrame(locate);
  };
  requestAnimationFrame(locate);
}

/** Open only on explicit request. The viewer chooses the language. */
export function openLanguageMenu(video: HTMLVideoElement, transcript: boolean, active: () => boolean) {
  const menu = sourceControl(video, transcript);
  if (!menu) return false;
  const {button, player} = menu;
  if (button.ariaExpanded !== "true") button.click();
  if (!player) {
    revealLanguages(button, active);
    return true;
  }
  const item = [...player.querySelectorAll<HTMLElement>('.ytp-settings-menu .ytp-menuitem[role="menuitem"]')]
    .find(node => usable(node) && !!node.getClientRects().length &&
      subtitles.test(node.querySelector(".ytp-menuitem-label")?.textContent?.trim() ?? ""));
  item?.click();
  return !!item;
}
