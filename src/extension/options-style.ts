import { required } from "./ui.js";
import { readingInk } from "./theme.js";
import {
  DEFAULT_LEADING,
  DEFAULT_TRANSLATION_COLORS,
  DEFAULT_TRANSLATION_STYLE,
  FONT_SCALES, INKS,
  STYLE_PRESETS,
  STYLE_STORAGE_KEY,
  normalizeTranslationStyle,
  sampleInk,
  translationStyleCss,
  type TranslationStyle,
} from "./translation-style.js";

/** Appearance stays in the browser and never participates in a model request. */
export function initializeTranslationStyle(): void {
  const patterns = required("pattern-set");
  const swatches = required("swatches");
  const font = required("font-options");
  const families = [...font.querySelectorAll<HTMLButtonElement>("button")];
  const size = required<HTMLInputElement>("translation-size");
  const leading = required<HTMLInputElement>("translation-leading");
  const status = required<HTMLParagraphElement>("translation-style-status");
  const reset = required<HTMLButtonElement>("translation-style-reset");
  const colors = [
    { key: "textColor", id: "translation-text-color" },
    { key: "backgroundColor", id: "translation-background-color" },
  ] as const;
  const colorControls = colors.map(({ key, id }) => ({
    key,
    input: required<HTMLInputElement>(id),
    value: required<HTMLSpanElement>(`${id}-value`),
    reset: required<HTMLButtonElement>(`${id}-reset`),
  }));
  const darkScheme = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : undefined;
  const previewStyle = document.createElement("style");
  previewStyle.id = "translation-style-preview-css";
  document.head.append(previewStyle);
  let revision = 0;
  let currentStyle = normalizeTranslationStyle(DEFAULT_TRANSLATION_STYLE);
  let writing = false;
  let pending: { revision: number; style: TranslationStyle } | undefined;

  function showSlider(slider: HTMLInputElement, value: number, label: string) {
    slider.valueAsNumber = value;
    slider.setAttribute("aria-valuetext", label);
    slider.style.setProperty("--level", (value - Number(slider.min)) * 100 / (Number(slider.max) - Number(slider.min)) + "%");
    slider.parentElement!.querySelector("output")!.value = label;
  }

  function render(style: TranslationStyle): void {
    currentStyle = style;
    sampleInk(patterns, style);
    for (const b of patternButtons) b.setAttribute("aria-pressed",String(b.dataset.preset === style.preset));
    for (const b of swatchButtons) b.setAttribute("aria-pressed",String(!style.textColor && b.dataset.color === (style.ink ?? "")));
    for (const b of families) b.setAttribute("aria-pressed",String(b.dataset.family === (style.family ?? "")));
    font.style.setProperty("--choice", String(families.findIndex(b => b.ariaPressed === "true")));
    showSlider(size, FONT_SCALES.indexOf(style.fontScale), Math.round(style.fontScale * 100) + "%");
    showSlider(leading, style.leading ?? DEFAULT_LEADING, (style.leading ?? DEFAULT_LEADING).toFixed(2));
    previewStyle.textContent = translationStyleCss(style, "#translation-style-preview");
    const defaults = DEFAULT_TRANSLATION_COLORS[darkScheme?.matches ? "dark" : "light"];
    for (const control of colorControls) {
      const tone = style.ink && control.key === "textColor" ? INKS[style.ink] : undefined;
      const custom = style[control.key] ?? tone?.[darkScheme?.matches ? "dark" : "light"];
      const isDefault = custom === DEFAULT_TRANSLATION_STYLE[control.key];
      const fallback = control.key === "backgroundColor" && style.preset !== "background" ? "透明"
        : control.key === "textColor" ? readingInk.label : "默认";
      control.input.value = custom ?? defaults[control.key];
      control.value.textContent = custom?.toUpperCase() ?? fallback;
      control.reset.hidden = isDefault;
      control.reset.disabled = isDefault;
    }
  }

  function showStatus(message: string, failed = false): void {
    status.textContent = message;
    status.classList.toggle("danger-text", failed);
  }

  async function flush(): Promise<void> {
    if (writing) return;
    writing = true;
    // Keep only the newest pending selection while Chrome persists the active write.
    // A color picker can emit many inputs; none can overtake the final choice.
    while (pending) {
      const write = pending;
      pending = undefined;
      try {
        await chrome.storage.local.set({ [STYLE_STORAGE_KEY]: write.style });
        if (write.revision === revision) showStatus("样式已保存");
      } catch {
        if (write.revision === revision) showStatus("样式保存失败，当前仅预览。请重新选择或恢复默认后重试。", true);
      }
    }
    writing = false;
  }

  function save(style: TranslationStyle): void {
    const normalized = normalizeTranslationStyle(style);
    pending = { revision: ++revision, style: normalized };
    render(normalized);
    showStatus("正在保存样式…");
    void flush();
  }

  const patternButtons = Object.entries(STYLE_PRESETS).map(([id,label])=>{
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.preset = id;
    const pattern = document.createElement("span");
    pattern.className = "pattern ink-sample";
    pattern.textContent = "Aa";
    pattern.setAttribute("aria-hidden","true");
    b.append(pattern, label);
    b.onclick = () => save({...currentStyle, preset:id as TranslationStyle["preset"]});
    patterns.append(b);
    return b;
  });
  const palette = [["", {...readingInk, label: `${readingInk.label}（默认）`}] as const,...Object.entries(INKS)];
  const swatchButtons = palette.map(([value,{label,light,dark}])=>{
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.color = value;
    b.style.setProperty("--swatch", light);
    b.style.setProperty("--night", dark);
    b.setAttribute("aria-label",label);
    b.title = label;
    b.onclick = () => save({...currentStyle, textColor:undefined, ink:value as keyof typeof INKS});
    swatches.append(b);
    return b;
  });
  for (const button of families) {
    button.onclick = () => {
      const family = button.dataset.family;
      save({...currentStyle, family: family === "song" || family === "sans" ? family : undefined});
    };
  }
  size.oninput = () => save({...currentStyle, fontScale: FONT_SCALES[size.valueAsNumber]});
  leading.oninput = () => save({...currentStyle, leading: leading.valueAsNumber});
  for (const control of colorControls) {
    const edit = (value?:string) => save({
      ...currentStyle, ...(control.key === "textColor" && {ink:undefined}), [control.key]:value,
    });
    const colorChanged = () => edit(control.input.value);
    control.input.addEventListener("input", colorChanged);
    control.input.addEventListener("change", colorChanged);
    control.reset.addEventListener("click", () => edit());
  }
  darkScheme?.addEventListener("change", () => render(currentStyle));
  reset.addEventListener("click", () => save(DEFAULT_TRANSLATION_STYLE));
  render(DEFAULT_TRANSLATION_STYLE);

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[STYLE_STORAGE_KEY] || pending || writing) return;
    ++revision;
    render(normalizeTranslationStyle(changes[STYLE_STORAGE_KEY].newValue));
    showStatus("");
  });
  const initialRevision = revision;
  void chrome.storage.local.get(STYLE_STORAGE_KEY).then((stored) => {
    if (revision !== initialRevision) return;
    render(normalizeTranslationStyle(stored[STYLE_STORAGE_KEY]));
    showStatus("");
  }).catch(() => {
    if (revision === initialRevision) showStatus("暂时无法读取已保存样式。修改后将重新保存。", true);
  });
}
