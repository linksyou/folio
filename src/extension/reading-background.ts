import { retryTranslation } from "./translation-retry.js";
import { loopbackEndpoint, preferIndividual, workers } from "../shared/capacity.js";
import { AppError, publicError } from "../shared/errors.js";
import { pageError } from "../shared/page-feedback.js";
import { PROTOCOL_VERSION, type CaptionFile, type HostStatus, type TextBlock, type Translation, type TranslationKind } from "../shared/protocol.js";
import { independentMath } from "../shared/protected-text.js";
import { validateBlocks } from "../shared/validation.js";
import type { ModelConnection } from "./model-connection.js";
import { QUICK_PORT, FILE_PORT, VIDEO_RESUME, type ReadingReply, type ReadingRequest } from "./reading-channel.js";
import { forgetRetry, retryVideo } from "./video-resume.js";
import { cacheEnabled } from "./cache-settings.js";
import { siteForUrl, siteStatus } from "./site-rules.js";

export function checkVersion(status: HostStatus) {
  if (status.protocolVersion !== 2 && status.protocolVersion !== PROTOCOL_VERSION) {
    throw new AppError("HOST_OUTDATED", "请更新 Folio 本地辅助程序并重新加载扩展。");
  }
  return status;
}

export function checkService(status: HostStatus) {
  checkVersion(status);
  if (status.needsLocalAccess) throw new AppError("LOCAL_ACCESS_REQUIRED", "请在设置中重新授权本机直连。");
  const { settings, auth } = status;
  if (settings.provider === "chatgpt") {
    if (auth.state !== "signed_in") throw new AppError("AUTH_REQUIRED", "请先在设置中登录 ChatGPT。");
    if (!auth.planEnabled) throw new AppError("PLAN_DISABLED", "当前账号尚未启用 ChatGPT 方案额度。");
    if (!settings.chatgptModel) throw new AppError("CONFIG_REQUIRED", "请先在设置中选择并保存模型。");
  } else if (!settings.customBaseUrl || !settings.customModel) {
    throw new AppError("CONFIG_REQUIRED", "请先在设置中填写并保存 API 地址和模型。");
  }
}

/** Older hosts already enforce the original order on plain placeholders.
 * Do not send a layout until both ends understand its meaning. */
export function readingBlocks(blocks: TextBlock[], supportsMath: boolean): TextBlock[] {
  validateBlocks(blocks);
  return blocks.map(({ id, text, layout }) => ({
    id, text, ...(layout && (supportsMath || !independentMath(layout)) && { layout }),
  }));
}

// This identifier never touches disk. Clearing the site or extension cache,
// disabling it, or restarting the worker retires all live selection results.
let quickEpoch = crypto.randomUUID();
export function invalidateQuickMemory() { quickEpoch = crypto.randomUUID(); }

/** No web cache for files or video. Only the reader can opt into a local shelf. */
function connect(port: chrome.runtime.Port, connection: Pick<ModelConnection, "request">, kind: TranslationKind, reuse?: string) {
  const jobId = crypto.randomUUID();
  let closed = false;
  let settingsRevision = "";
  const active = new Set<string>();
  let slots = 2;
  let supportsMath = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    if (active.size) void connection.request({ type: "translate.cancel", jobId }).catch(() => {});
    active.clear();
  };
  const reply = (message: ReadingReply) => {
    if (!closed) try { port.postMessage(message); } catch { stop(); }
  };
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener(async (message: ReadingRequest) => {
    if (closed) return;
    if (message?.type === "video.retry") {
      if (kind === "subtitle" && settingsRevision && port.sender) {
        await retryVideo(port.sender, message.seconds, () => !closed).catch(() => {});
      }
      return;
    }
    const id = message?.id;
    if (!settingsRevision || typeof id !== "string" || !/^\d{1,12}$/.test(id)) return;
    if (message.type === "cancel") {
      if (active.delete(id)) await connection.request({ type: "translate.cancelBatch", jobId, batchId: id }).catch(() => {});
      return;
    }
    if (message.type !== "translate" || active.has(id)) return;
    if (active.size >= slots) {
      reply({ type: "error", id, error: pageError({ code: "LIMIT_REACHED" }) });
      return;
    }
    active.add(id);
    try {
      const priority = message.priority === "visible" || message.priority === "prefetch" ? message.priority : "background";
      const blocks = readingBlocks(message.blocks, supportsMath);
      const translations = await connection.request<Translation[]>({
        type: "translate", jobId, batchId: id, settingsRevision, priority, blocks, kind, context: message.context,
      }, partial => {
        if (active.has(id)) reply({ type: "progress", id, translations: partial });
      });
      if (active.has(id)) reply({ type: "result", id, translations });
    } catch (error) {
      if (active.has(id)) reply({ type: "error", id, error: pageError(publicError(error)) });
    } finally { active.delete(id); }
  });
  void retryTranslation(() => connection.request<HostStatus>({ type: "status" }), () => !closed).then(status => {
    checkService(status);
    supportsMath = kind === "document" && !!status.capabilities?.includes("inline-math");
    settingsRevision = status.settingsRevision;
    slots = kind === "subtitle" ? 2 : workers(status);
    reply({ type: "ready", preferences: {
      workers: slots, individual: preferIndividual(status), useContext: status.capabilities?.includes("context"),
      revision: settingsRevision, target: status.settings.targetLanguage ?? "zh-CN",
      ...(supportsMath && loopbackEndpoint(status.settings) && { retryMath: true }),
      ...(reuse === quickEpoch && {quickEpoch}),
    }});
  }).catch(error => reply({ type: "error", error: pageError(publicError(error)) }));
}

// A web document cannot open this channel just by inventing a session name.
const grants = new Map<string, { tabId: number; documentId: string }>();
export function installReadingChannels(connection: Pick<ModelConnection, "request">) {
  chrome.runtime.onConnect.addListener(port => {
    const from = port.sender;
    if (from?.id === chrome.runtime.id && from.frameId === 0 && from.tab?.id !== undefined && from.documentId) {
      if (port.name === FILE_PORT && from.url === chrome.runtime.getURL("reader.html")) {
        return connect(port, connection, "document");
      }
      if (port.name === FILE_PORT + ":subtitle" && from.url === chrome.runtime.getURL("reader.html")) {
        return connect(port, connection, "subtitle");
      }
      if (port.name === QUICK_PORT && siteForUrl(from.url) && from.documentLifecycle !== "prerender"
        && siteForUrl(from.url)?.origin === siteForUrl(from.tab.url)?.origin) {
        let alive = true;
        port.onDisconnect.addListener(() => { alive = false; });
        const epoch = quickEpoch;
        const eligible = from.tab.incognito === false;
        void Promise.all([siteStatus(from.url), eligible && cacheEnabled()]).then(([rule, cache]) => {
          if (!alive) return;
          if (rule.quick && !rule.blocked) connect(port, connection, "document", cache ? epoch : undefined);
          else port.disconnect();
        }).catch(() => port.disconnect());
        return;
      }
      // On a cold worker, verify the original user-started session in its
      // own top-level document before opening a fresh subtitle channel.
      if (port.name.startsWith(VIDEO_RESUME) && from.documentLifecycle !== "prerender" &&
          siteForUrl(from.url) && siteForUrl(from.url)?.origin === siteForUrl(from.tab.url)?.origin) {
        let alive = true;
        port.onDisconnect.addListener(() => { alive = false; });
        const challenge = {type:"video.command", action:"resume", name:port.name.slice(VIDEO_RESUME.length)};
        void Promise.all([
          chrome.tabs.sendMessage(from.tab.id, challenge, {documentId:from.documentId}),
          siteStatus(from.url),
        ]).then(([permitted,site]) => {
          if (!alive) return;
          if (permitted === true && !site.blocked) connect(port, connection, "subtitle");
          else port.disconnect();
        }).catch(() => port.disconnect());
        return;
      }
      const grant = grants.get(port.name);
      if (grant && grant.tabId === from.tab.id && grant.documentId === from.documentId &&
          siteForUrl(from.url) && siteForUrl(from.url)?.origin === siteForUrl(from.tab.url)?.origin) {
        grants.delete(port.name);
        return connect(port, connection, "subtitle");
      }
    }
    port.disconnect();
  });
}

export async function videoAction(action: "start" | "stop" | "status" | "transcript" | "source" | "attach" | "detach", file?: CaptionFile) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || !siteForUrl(tab.url)) throw new AppError("PAGE_UNAVAILABLE", "请在视频网页中使用。");
  const tabId = tab.id;
  if (action === "stop" || action === "start") forgetRetry(tabId);
  if (action === "status" || action === "stop") {
    const video = await chrome.tabs.sendMessage(tabId, { type: "video.command", action }, { frameId: 0 }).catch(() => undefined);
    return video ?? { state: "off" };
  }
  if (action === "attach" || action === "detach" || action === "transcript" || action === "source") {
    if ((await siteStatus(tab.url)).blocked) throw new AppError("PERMISSION_REQUIRED", "此网站已设为永不翻译。");
    if (action === "attach" && (!file || file.url !== tab.url || file.tabId !== tabId ||
        (file.format !== "srt" && file.format !== "vtt") || typeof file.text !== "string" || file.text.length > 2_000_000)) {
      throw new AppError("INVALID_REQUEST", "页面已变化或字幕无效。");
    }
    return chrome.tabs.sendMessage(tabId, { type: "video.command", action, url:tab.url,
      ...(file && {format:file.format, text:file.text}) }, { frameId:0 });
  }
  if (action !== "start") throw new AppError("INVALID_REQUEST", "无法识别此操作。");
  return startVideo(tab);
}

export async function startVideo(tab: chrome.tabs.Tab, oldDocument?: string) {
  const tabId = tab.id;
  if (tabId === undefined || !siteForUrl(tab.url)) throw new AppError("PAGE_UNAVAILABLE", "请在视频网页中使用。");
  if ((await siteStatus(tab.url)).blocked) throw new AppError("PERMISSION_REQUIRED", "此网站已设为永不翻译。");
  const [script] = await chrome.scripting.executeScript({ target: { tabId }, files: ["captions.js"] });
  const documentId = script?.documentId;
  if (!documentId || documentId === oldDocument) throw new AppError("PAGE_UNAVAILABLE", "页面已变化。");
  const name = crypto.randomUUID();
  grants.set(name, { tabId, documentId });
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "video.command", action:"start", name, url: tab.url }, { documentId });
  } finally { grants.delete(name); }
}
