import { readingInk } from "./theme.js";

/** Local presentation preferences. They never enter prompts or translation cache keys. */
export const STYLE_STORAGE_KEY = "translationAppearance";
export const STYLE_PRESETS = {
  border: "旁线",
  background: "底纹",
  underline: "下划线",
  plain: "纯文字",
} as const;
export const FONT_SCALES = [0.9, 1, 1.1, 1.25] as const;
export const DEFAULT_TRANSLATION_COLORS = {
  light: { textColor: readingInk.light, backgroundColor: "#e8edf7" },
  dark: { textColor: readingInk.dark, backgroundColor: "#232b3d" },
} as const;

/** Preset inks follow the theme. A manually selected color stays literal. */
export const INKS = {
  vermilion: {label:"赭石",light:"#8a4a2f",dark:"#e8b49a"},
  pine: {label:"松绿",light:"#1d6a62",dark:"#8fd8cb"},
  slate: {label:"青灰",light:"#3e6865",dark:"#b1d5d0"},
  blue: {label:"靛青",light:"#2f4b8f",dark:"#a9bef5"},
  plum: {label:"藤紫",light:"#6b4a86",dark:"#d7b8ec"},
} as const;
export interface TranslationStyle {
  ink?: keyof typeof INKS;
  preset: keyof typeof STYLE_PRESETS;
  fontScale: typeof FONT_SCALES[number];
  family?: "song" | "sans";
  leading?: number;
  /** Omitted colors follow the preset and the light/dark theme. */
  textColor?: string;
  backgroundColor?: string;
}

export const DEFAULT_LEADING = 1.75;
export const DEFAULT_TRANSLATION_STYLE: Readonly<TranslationStyle> = {
  preset: "border", fontScale: 1,
};

/** Keep the small Aa marks in the popup and settings in sync with saved colors. */
export function sampleInk(element: HTMLElement, style: TranslationStyle) {
  const ink = style.ink ? INKS[style.ink] : readingInk;
  element.style.setProperty("--sample-light", style.textColor ?? ink.light);
  element.style.setProperty("--sample-dark", style.textColor ?? ink.dark);
}

export function normalizeHexColor(value: unknown): string | undefined {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
}

/** Storage may contain old or malformed values; only enumerated CSS choices survive. */
export function normalizeTranslationStyle(value: unknown): TranslationStyle {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_TRANSLATION_STYLE };
  const input = value as Record<string, unknown>;
  const textColor = normalizeHexColor(input.textColor);
  const ink = !textColor && typeof input.ink === "string" && Object.hasOwn(INKS,input.ink)
    ? input.ink as keyof typeof INKS : undefined;
  const backgroundColor = normalizeHexColor(input.backgroundColor);
  return {
    preset: typeof input.preset === "string" && Object.hasOwn(STYLE_PRESETS, input.preset)
      ? input.preset as TranslationStyle["preset"] : DEFAULT_TRANSLATION_STYLE.preset,
    fontScale: FONT_SCALES.includes(input.fontScale as TranslationStyle["fontScale"])
      ? input.fontScale as TranslationStyle["fontScale"] : DEFAULT_TRANSLATION_STYLE.fontScale,
    ...(input.family === "song" || input.family === "sans" ? {family: input.family} : {}),
    ...(typeof input.leading === "number" && Number.isFinite(input.leading)
      ? { leading: Math.round(Math.min(2.2, Math.max(1.4, input.leading)) * 20) / 20 } : {}),
    ...(ink && {ink}),
    ...(textColor ? { textColor } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
  };
}

// A page (or a panel in it) may invert the system theme. Use the inherited
// foreground as a polarity hint, without layout reads for each paragraph.
const pageInk = [1, 3, 5].map(offset => {
  const channel = (hex: string) => parseInt(hex.slice(offset, offset + 2), 16);
  return `clamp(${channel(readingInk.light)}, var(--folio-polarity), ${channel(readingInk.dark)})`;
}).join(" ");

/** Selector is a fixed application-owned selector, never a value read from storage. */
export function translationStyleCss(
  value: TranslationStyle,
  selector = '.folio-translation[data-folio="translation"]',
): string {
  const style = normalizeTranslationStyle(value);
  const tones = style.ink ? INKS[style.ink] : undefined;
  const adaptive = !style.textColor && !tones && !style.backgroundColor && style.preset !== "background";
  const family = style.family === "song" ? '"Songti SC", STSong, "Noto Serif CJK SC", SimSun, serif'
    : style.family === "sans" ? 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif' : "";
  const decoration: Record<TranslationStyle["preset"], string> = {
    border: "padding-inline-start: .68em; border-inline-start: 2px solid color-mix(in srgb, currentColor 32%, transparent);",
    background: "padding: .55em .75em; border-radius: .4em; background-color: var(--folio-background);",
    underline: "text-decoration: underline; text-decoration-color: var(--folio-accent); text-decoration-thickness: 1px; text-underline-offset: .22em;",
    plain: "",
  };
  return `
    ${selector} {
      --folio-accent: #2f4b8f;
      --folio-text: ${style.textColor ?? tones?.light ?? DEFAULT_TRANSLATION_COLORS.light.textColor};
      --folio-background: ${style.backgroundColor ?? DEFAULT_TRANSLATION_COLORS.light.backgroundColor};
      box-sizing: border-box;
      display: block;
      margin-block: .36em 1.18em;
      margin-inline: 0;
      text-indent: 0;
      text-transform: none;
      letter-spacing: normal;
      word-spacing: normal;
      word-break: normal;
      animation: none !important;
      transition: none !important;
      transform: none !important;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      color: var(--folio-text);
      font: inherit;
      font-size: ${Math.round(style.fontScale * 100)}%;
      ${family ? `font-family: ${family};` : ""}
      line-height: ${style.leading ?? DEFAULT_LEADING};
      text-decoration: none;
      text-autospace: normal;
      line-break: auto;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      ${decoration[style.preset]}
      ${style.backgroundColor ? "background-color: var(--folio-background); padding: .55em .75em; border-radius: .4em;" : ""}
    }
    ${adaptive ? `
    @supports (color: rgb(from currentColor r g b)) {
      ${selector}:not([data-folio-single]) {
        --folio-polarity: calc((r * .2126 + g * .7152 + b * .0722 - 127) * 255);
        color: rgb(from currentColor ${pageInk} / 1);
      }
    }` : ""}
    ${selector}:not([data-folio-single]) {
      font-weight: 400;
      text-wrap: wrap;
    }
    :where(li,td,th,dd) > ${selector}:not([data-folio-single]) {
      margin-block: .2em .55em;
    }
    :is(h1,h2,h3,h4,h5,h6,[role=heading]) > ${selector}:not([data-folio-single]) {
      font-size: max(${Math.round(style.fontScale * 74)}%, min(1em, ${style.fontScale}rem));
      font-weight: 500;
      margin-block: .2em 0;
      line-height: 1.4;
      text-wrap: balance;
    }
    ${selector} :where(a[href]) {
      text-underline-offset: .18em;
      text-decoration-thickness: 1px;
    }
    ${style.preset === "border" && !style.backgroundColor
      ? `:where(h1,h2,h3,h4,h5,h6,[role=heading]) > ${selector}, ${selector}[data-folio-single] { border: 0; padding: 0; }` : ""}
    ${(style.preset === "plain" || style.preset === "border") && !style.ink && !style.textColor && !style.backgroundColor
      ? `${selector}[data-folio-single] { color: inherit; margin-block: 0; }` : ""}
    @media (prefers-color-scheme: dark) {
      ${selector} {
        --folio-accent: #a9bef5;
        --folio-text: ${style.textColor ?? tones?.dark ?? DEFAULT_TRANSLATION_COLORS.dark.textColor};
        --folio-background: ${style.backgroundColor ?? DEFAULT_TRANSLATION_COLORS.dark.backgroundColor};
      }
    }
  `;
}
