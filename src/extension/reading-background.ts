import { AppError, publicError } from "../shared/errors.js";
import { pageError } from "../shared/page-feedback.js";
import { PROTOCOL_VERSION, type HostStatus, type Translation, type TranslationKind } from "../shared/protocol.js";
import { validateBlocks } from "../shared/validation.js";
import type { NativeClient } from "./native-client.js";
import { FILE_PORT, type ReadingReply, type ReadingRequest } from "./reading-channel.js";
import { siteForUrl } from "./site-rules.js";

export function checkVersion(status: HostStatus) {
  if (status.protocolVersion !== PROTOCOL_VERSION) {
    throw new AppError("HOST_OUTDATED", "请更新 Folio 本地辅助程序并重新加载扩展。");
  }
  return status;
}

export function checkService(status: HostStatus) {
  checkVersion(status);
  const { settings, auth } = status;
  if (settings.provider === "chatgpt") {
    if (auth.state !== "signed_in") throw new AppError("AUTH_REQUIRED", "请先在设置中登录 ChatGPT。");
    if (!auth.planEnabled) throw new AppError("PLAN_DISABLED", "当前账号尚未启用 ChatGPT 方案额度。");
    if (!settings.chatgptModel) throw new AppError("CONFIG_REQUIRED", "请先在设置中选择并保存模型。");
  } else if (!settings.customBaseUrl || !settings.customModel) {
    throw new AppError("CONFIG_REQUIRED", "请先在设置中填写并保存 API 地址和模型。");
  }
}

/** Unlike web-page translation, file text and video captions stay out of IndexedDB. */
function connect(port: chrome.runtime.Port, native: NativeClient, kind: TranslationKind) {
  const jobId = crypto.randomUUID();
  let closed = false;
  let settingsRevision = "";
  const active = new Set<string>();
  const stop = () => {
    if (closed) return;
    closed = true;
    if (active.size) void native.request({ type: "translate.cancel", jobId }).catch(() => {});
    active.clear();
  };
  const reply = (message: ReadingReply) => {
    if (!closed) try { port.postMessage(message); } catch { stop(); }
  };
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener(async (message: ReadingRequest) => {
    if (closed) return;
    const id = message?.id;
    if (!settingsRevision || typeof id !== "string" || !/^\d{1,12}$/.test(id)) return;
    if (message.type === "cancel") {
      if (active.delete(id)) await native.request({ type: "translate.cancelBatch", jobId, batchId: id }).catch(() => {});
      return;
    }
    if (message.type !== "translate" || active.has(id)) return;
    if (active.size >= 2) {
      reply({ type: "error", id, error: pageError({ code: "LIMIT_REACHED" }) });
      return;
    }
    active.add(id);
    try {
      validateBlocks(message.blocks);
      const priority = message.priority === "visible" || message.priority === "prefetch" ? message.priority : "background";
      const blocks = message.blocks.map(({ id, text }) => ({ id, text }));
      const translations = await native.request<Translation[]>({
        type: "translate", jobId, batchId: id, settingsRevision, priority, blocks, kind,
      }, partial => {
        if (active.has(id)) reply({ type: "progress", id, translations: partial });
      });
      if (active.has(id)) reply({ type: "result", id, translations });
    } catch (error) {
      if (active.has(id)) reply({ type: "error", id, error: pageError(publicError(error)) });
    } finally { active.delete(id); }
  });
  void native.request<HostStatus>({ type: "status" }).then(status => {
    checkService(status);
    settingsRevision = status.settingsRevision;
    reply({ type: "ready", preferences: { revision: settingsRevision, target: status.settings.targetLanguage ?? "zh-CN" } });
  }).catch(error => reply({ type: "error", error: pageError(publicError(error)) }));
}

// A web document cannot open this channel just by inventing a session name.
const grants = new Map<string, { tabId: number; documentId: string }>();
export function installReadingChannels(native: NativeClient) {
  chrome.runtime.onConnect.addListener(port => {
    const from = port.sender;
    if (from?.id === chrome.runtime.id && from.frameId === 0 && from.tab?.id !== undefined && from.documentId) {
      if (port.name === FILE_PORT && from.url === chrome.runtime.getURL("reader.html")) {
        return connect(port, native, "document");
      }
      if (port.name === FILE_PORT + ":subtitle" && from.url === chrome.runtime.getURL("reader.html")) {
        return connect(port, native, "subtitle");
      }
      const grant = grants.get(port.name);
      if (grant && grant.tabId === from.tab.id && grant.documentId === from.documentId &&
          siteForUrl(from.url) && siteForUrl(from.url)?.origin === siteForUrl(from.tab.url)?.origin) {
        grants.delete(port.name);
        return connect(port, native, "subtitle");
      }
    }
    port.disconnect();
  });
}

export async function videoAction(action: "start" | "stop" | "status") {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || !siteForUrl(tab.url)) throw new AppError("PAGE_UNAVAILABLE", "请在视频网页中使用。");
  const tabId = tab.id;
  if (action === "status" || action === "stop") {
    const video = await chrome.tabs.sendMessage(tabId, { type: "video.command", action }, { frameId: 0 }).catch(() => undefined);
    return video ?? { state: "off" };
  }
  if (action !== "start") throw new AppError("INVALID_REQUEST", "无法识别此操作。");
  const [script] = await chrome.scripting.executeScript({ target: { tabId }, files: ["captions.js"] });
  const documentId = script?.documentId;
  if (!documentId) throw new AppError("PAGE_UNAVAILABLE", "页面已变化。");
  const name = crypto.randomUUID();
  grants.set(name, { tabId, documentId });
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "video.command", action, name, url: tab.url }, { documentId });
  } finally { grants.delete(name); }
}
