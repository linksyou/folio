import { DISPLAY_STORAGE_KEY, resolveDisplayMode, saveDisplayMode } from "./display-settings.js";
import { normalizeTranslationStyle, sampleInk, STYLE_PRESETS, STYLE_STORAGE_KEY } from "./translation-style.js";
import { required } from "./ui.js";

/** Appearance is browser-local. A disconnected host must not lock these controls. */
export function popupDisplay(error: (message?:string) => void) {
  const bilingual = required<HTMLInputElement>("bilingual");
  const only = required<HTMLInputElement>("translation-only");
  const modes = only.closest<HTMLElement>("[role=radiogroup]")!;
  const choice = required<HTMLSelectElement>("style-choice");
  const sample = required("sample-type");
  let revision = 0;
  let writing = 0;
  let fallback: unknown;

  async function sync(legacy = fallback) {
    fallback = legacy;
    if (writing) return;
    const current = ++revision;
    const mode = await resolveDisplayMode(legacy);
    if (current !== revision) return;
    bilingual.checked = mode === "bilingual";
    only.checked = !bilingual.checked;
    only.disabled = bilingual.disabled = false;
  }

  // Native arrows can lose :focus-visible in WebKit, and a tap on the same
  // radio can keep it in Chromium. Leave focus and selection to the browser.
  modes.addEventListener("keydown", () => { modes.dataset.focus = "keyboard"; });
  modes.addEventListener("pointerdown", () => {
    // A tap need not focus the control. Do not suppress a later Tab entry.
    if (modes.contains(document.activeElement)) modes.dataset.focus = "pointer";
  });
  modes.addEventListener("focusout", ({ relatedTarget }) => {
    if (!(relatedTarget instanceof Node && modes.contains(relatedTarget))) delete modes.dataset.focus;
  });

  // Keep native arrow-key focus through a save. The storage lock orders
  // writes; only the last one may reflect the stored value into the popup.
  bilingual.onchange = only.onchange = async () => {
    error();
    const current = ++revision;
    writing++;
    try { await saveDisplayMode(bilingual.checked ? "bilingual" : "translation-only"); }
    catch { if (current === revision) error("未能保存显示方式。"); }
    finally {
      writing--;
      if (!writing) void sync();
    }
  };

  let style = normalizeTranslationStyle(undefined);
  let styleRevision = 0;
  function render(raw: unknown) {
    styleRevision++;
    style = normalizeTranslationStyle(raw);
    sampleInk(sample, style);
    sample.dataset.preset = choice.value = style.preset;
  }
  void chrome.storage.local.get(STYLE_STORAGE_KEY).then(data => {
    if (!styleRevision) render(data[STYLE_STORAGE_KEY]);
  }).catch(() => {});
  choice.onchange = async () => {
    const preset = choice.value;
    if (!Object.hasOwn(STYLE_PRESETS, preset)) return;
    choice.disabled = true;
    styleRevision++;
    try {
      const data = await chrome.storage.local.get(STYLE_STORAGE_KEY);
      const next = { ...normalizeTranslationStyle(data[STYLE_STORAGE_KEY]), preset };
      await chrome.storage.local.set({ [STYLE_STORAGE_KEY]:next });
      render(next);
      error();
    } catch {
      render(style);
      error("未能保存样式。");
    } finally { choice.disabled = false; }
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (STYLE_STORAGE_KEY in changes) render(changes[STYLE_STORAGE_KEY].newValue);
    if (DISPLAY_STORAGE_KEY in changes) void sync();
  });
  void sync();
  return {sync};
}
