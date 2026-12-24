import { CAPTION_STYLE, captionStyle, defaultCaptions, observeCaptions, type CaptionStyle } from "./caption-style.js";
import { required } from "./ui.js";

/** Prefer the space below the player. On short laptops use the transcript
 * side, so the two lines being adjusted are still visible. */
function followPlayer(panel: HTMLElement) {
  const media = required("local-media");
  function place() {
    if (!panel.matches(":popover-open")) return;
    const box = media.getBoundingClientRect();
    const limit = innerHeight - panel.offsetHeight - 10;
    const beside = box.bottom > limit && innerWidth - box.right >= panel.offsetWidth + 22;
    const x = beside ? box.right + 12 : box.right - panel.offsetWidth;
    const y = beside ? box.bottom - panel.offsetHeight : box.bottom;
    panel.style.inset = Math.max(8, Math.min(y, limit)) + "px auto auto " +
      Math.max(10, Math.min(x, innerWidth - panel.offsetWidth - 10)) + "px";
  }
  const observer = new ResizeObserver(place);
  panel.addEventListener("toggle", () => {
    if (panel.matches(":popover-open")) {
      observer.observe(media);
      window.addEventListener("resize", place);
      place();
    } else {
      observer.disconnect();
      window.removeEventListener("resize", place);
    }
  });
}

export function initializeCaptionOptions() {
  const panel = document.getElementById("caption-panel");
  if (panel) followPlayer(panel);
  const sample = document.getElementById("caption-preview");
  const status = required("caption-status");
  const fields = required("caption-fields");
  const controls = [
    ["size", "字号", 75, 150, 5],
    ["opacity", "底色浓度", 0, 100, 5],
    ["offset", "高度", 0, 60, 1],
  ] as const;
  const sliders = controls.map(([key, label, min, max, step]) => {
    const row = document.createElement("label");
    row.className = "slider-row";
    const input = document.createElement("input");
    input.id = "caption-" + key;
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const output = document.createElement("output");
    output.htmlFor.add(input.id);
    const name = document.createElement("span");
    name.textContent = label;
    row.append(name, input, output);
    fields.append(row);
    return {key,input,output};
  });
  const order = document.createElement("label");
  order.className = "caption-order";
  const first = document.createElement("input");
  first.id = "caption-first";
  first.type = "checkbox";
  first.className = "switch";
  order.append("译文在上", first);
  fields.append(order);
  function preview(style: CaptionStyle) {
    for (const {key,input,output} of sliders) {
      input.value = String(style[key]);
      output.value = style[key]+"%";
      input.style.setProperty("--level",100*(style[key]-Number(input.min))/(Number(input.max)-Number(input.min))+"%");
    }
    first.checked = style.translationFirst;
    if (!sample) return;
    sample.classList.toggle("translation-first", style.translationFirst);
    sample.style.setProperty("--opacity",String(style.opacity/100));
    sample.style.setProperty("--scale",String(style.size/100));
    sample.style.setProperty("--position", (14 + style.offset)+"%");
  }
  let next: CaptionStyle | undefined, saving = false;
  async function save(style: CaptionStyle) {
    preview(next = style);
    if (saving) return;
    saving = true;
    while (next) {
      const current = next;
      next = undefined;
      try {
        await chrome.storage.local.set({[CAPTION_STYLE]:current});
        status.textContent = "";
      } catch {
        status.textContent = "字幕样式未保存";
        status.classList.add("danger-text");
      }
    }
    saving = false;
  }
  const changed = () => void save(captionStyle({
    ...Object.fromEntries(sliders.map(c => [c.key, c.input.valueAsNumber])),
    translationFirst: first.checked,
  }));
  for (const {input} of sliders) input.oninput = changed;
  first.onchange = changed;
  required("caption-reset").onclick = () => void save(defaultCaptions);
  preview(defaultCaptions);
  observeCaptions(style=>{ if (!saving) preview(style); });
}
