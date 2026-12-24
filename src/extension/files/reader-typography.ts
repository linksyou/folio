import { required as el } from "../ui.js";

/** Only type preferences travel to other files. They are read once per tab,
 * so another window cannot reflow a book or interrupt a correction. */
export function readerTypography(pin: (change: () => void) => void, available: Promise<boolean>) {
  const root = document.documentElement;
  const smaller = el<HTMLButtonElement>("smaller");
  const larger = el<HTMLButtonElement>("larger");
  const normal = el("normal-size");
  const preferences = ["font", "spacing", "mark"] as const;
  const touched = new Set<string>();
  const zoomKey = "folio.readerZoom";
  let size = 100;

  function remember(key: string, value: number | string) {
    touched.add(key);
    void available.then(ok => {
      if (ok) return chrome.storage.local.set({ [key]: value });
    }).catch(() => { /* The current tab can still use the selection. */ });
  }
  function zoom(next: number) {
    size = Math.max(80, Math.min(180, next));
    root.style.setProperty("--zoom", String(size / 100));
    normal.textContent = size + "%";
    normal.setAttribute("aria-label", `字号 ${size}%，还原字号`);
    smaller.disabled = size === 80;
    larger.disabled = size === 180;
  }
  function resize(next: number) {
    pin(() => zoom(next));
    remember(zoomKey, size);
  }
  smaller.onclick = () => resize(size - 10);
  larger.onclick = () => resize(size + 10);
  normal.onclick = () => resize(100);

  const choices = preferences.map(name => {
    const select = el<HTMLSelectElement>("reader-" + name);
    const key = "folio.reader." + name;
    function apply() { root.dataset[name] = select.value; }
    select.onchange = () => {
      pin(apply);
      remember(key, select.value);
    };
    apply();
    return {key, apply, select};
  });
  void available.then(async ok => {
    if (!ok) return;
    const prefs = await chrome.storage.local.get([zoomKey, ...choices.map(c => c.key)]);
    pin(() => {
      const value = prefs[zoomKey];
      if (!touched.has(zoomKey) && typeof value === "number" && value >= 80 && value <= 180 && value % 10 === 0) zoom(value);
      for (const {key, select, apply} of choices) {
        const saved = prefs[key];
        if (touched.has(key) || typeof saved !== "string" || !Array.from(select.options).some(option => option.value === saved)) continue;
        select.value = saved;
        apply();
      }
    });
  }).catch(() => { /* The defaults also work without storage. */ });
}
