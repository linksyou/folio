import { required } from "./ui.js";
import type { ExtensionRequest, Result } from "../shared/protocol.js";
import { books, canSaveBooks, forgetBook } from "./files/shelf-store.js";
import type { CacheStatus } from "./cache-settings.js";

/** Cache preferences belong to the browser, independently of model connectivity. */
export function initializeTranslationCache(): void {
  const enabled = required<HTMLInputElement>("cache-enabled");
  const origins = required<HTMLSelectElement>("cache-origin");
  const summary = required<HTMLElement>("cache-summary");
  const status = required<HTMLElement>("cache-status");
  const clearSite = required<HTMLButtonElement>("cache-clear-site");
  const clearAll = required<HTMLButtonElement>("cache-clear-all");
  let busy = false;
  let empty = false;
  const controls = () => {
    enabled.disabled = busy;
    origins.disabled = busy || !origins.options.length;
    clearSite.disabled = busy || !origins.value;
    origins.parentElement!.hidden = !origins.options.length;
    clearSite.hidden = !origins.options.length;
    clearSite.parentElement!.hidden = empty;
    clearAll.disabled = busy || empty;
  };
  const request = async (message: ExtensionRequest, success = "") => {
    if (busy) return;
    busy = true;
    controls();
    try {
      const reply: Result<CacheStatus> = await chrome.runtime.sendMessage(message);
      if (!reply?.ok) throw new Error(reply?.error.message ?? "无法读取翻译缓存。");
      const value = reply.result;
      enabled.checked = value.enabled;
      empty = value.available !== false && !value.entries;
      if (value.available === false) {
        origins.replaceChildren();
        summary.textContent = "暂时无法读取缓存";
        status.textContent = `${success ? `${success} ` : ""}请重新加载扩展。`;
        return;
      }
      const selected = origins.value;
      origins.replaceChildren(...value.origins.map((origin) => {
        const option = document.createElement("option");
        option.value = origin;
        option.textContent = origin;
        return option;
      }));
      if (value.origins.includes(selected)) origins.value = selected;
      summary.textContent = value.entries
        ? `${value.entries} 条译文 · ${(value.bytes / 1024).toFixed(1)} KiB · ${value.origins.length} 个网站`
        : "暂无缓存";
      status.textContent = success;
    } catch (error) {
      if (message.type === "cache.set") enabled.checked = !message.enabled;
      status.textContent = error instanceof Error ? error.message : "缓存操作失败，请重试。";
    } finally {
      status.classList.toggle("danger-text",!!status.textContent && status.textContent !== success);
      busy = false;
      controls();
    }
  };
  enabled.addEventListener("change", () => { void request({ type: "cache.set", enabled: enabled.checked }, enabled.checked ? "已启用缓存" : "已停用缓存"); });
  origins.addEventListener("change", controls);
  clearSite.addEventListener("click", () => { void request({ type: "cache.clear", origin: origins.value }, "已清除此网站的缓存"); });
  clearAll.addEventListener("click", () => { void request({ type: "cache.clear" }, "已清除全部缓存"); });
  void request({ type: "cache.status" });
  const count = required("books-count");
  const shelf = required("books-summary");
  const remove = required<HTMLButtonElement>("books-clear");
  const update = async () => {
    if (!await canSaveBooks()) return;
    try {
      const list = await books();
      shelf.hidden = !list.length;
      count.textContent = `本机续读 · ${list.length} 份`;
    } catch { shelf.hidden = true; }
  };
  remove.onclick = async () => {
    if (!confirm("移除所有本机续读文件和译文？磁盘原件不受影响。")) return;
    remove.disabled = true;
    try {
      await forgetBook();
      await update();
    } catch { status.textContent = "无法移除续读文件，请重试。"; }
    finally { remove.disabled = false; }
  };
  window.addEventListener("focus", update);
  void update();
}
