import { required, send } from "./ui.js";
import { SITE_PREFS } from "./site-preferences.js";
import type { listSites } from "./site-rules.js";

export function initializeSiteList() {
  const root = required("site-list"), status = required("site-status");
  let sequence = 0;
  const report = (message: string) => {
    status.classList.toggle("danger-text", !!message);
    status.textContent = message;
  };
  async function render() {
    const request = ++sequence;
    const reply = await send<Awaited<ReturnType<typeof listSites>>>({type:"site.list"});
    if (request !== sequence) return;
    if (!reply.ok) return report("无法读取网站规则");
    root.replaceChildren();
    if (!reply.result.length) {
      const empty = document.createElement("span");
      empty.className = "muted";
      empty.textContent = "暂无规则";
      root.append(empty);
    }
    for (const site of reply.result) {
      const row = document.createElement("div");
      row.className = "site-row";
      const label = document.createElement("div");
      label.textContent = site.origin;
      const state = document.createElement("span");
      state.className = "muted";
      state.textContent = [
        site.blocked ? "永不翻译" : site.enabled ? "自动翻译" : "手动",
        site.quick ? "划词" : "", site.selector ?? "",
      ].filter(Boolean).join(" · ");
      label.append(state);
      const reset = document.createElement("button");
      reset.className = "quiet";
      reset.textContent = "移除";
      reset.onclick = async () => {
        reset.disabled = true;
        report("");
        const response = await send({type:"site.reset",origin:site.origin});
        if (!response.ok) report(response.error.message);
        await render();
      };
      row.append(label,reset);
      root.append(row);
    }
  }
  chrome.storage.onChanged?.addListener((delta, area) => {
    if (area === "local" && (delta[SITE_PREFS] || delta.autoTranslateOrigins)) void render();
  });
  void render();
}
