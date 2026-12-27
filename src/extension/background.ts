import { AppError, publicError } from "../shared/errors.js";
import type { ExtensionRequest, HostStatus } from "../shared/protocol.js";
import { editInGlossary, takeTerm } from "./term-transfer.js";
import { checkGlossaryBase } from "../shared/glossary.js";
import { validateCommand } from "../shared/validation.js";
import { listSites, reconcileSiteRules, updateSite, siteForUrl, siteStatus } from "./site-rules.js";
import { CACHE_ENABLED_KEY, cacheEnabled } from "./cache-settings.js";
import { checkVersion, installReadingChannels, invalidateQuickMemory, startVideo, videoAction } from "./reading-background.js";
import { forgetRetry, resumedDocument } from "./video-resume.js";
import { type Route, pageEpoch, invalidateStarts, pageEpochs, navigationSequences } from "./page-routes.js";
import { connection, timings, reuse, detachJob, dispatchBatch } from "./page-batches.js";
import { cancelRoute, pageAction, publishPageFailure, automaticPage, stopOrigin } from "./page-actions.js";

installReadingChannels(connection);

function isUI(sender: chrome.runtime.MessageSender): boolean {
  // Reloading an options section keeps the fragment in the document URL.
  const documentUrl = sender.url?.split("#", 1)[0];
  return sender.id === chrome.runtime.id && (sender.frameId === undefined || sender.frameId === 0) &&
    ["popup.html", "options.html"].some((file) => documentUrl === chrome.runtime.getURL(file));
}

async function handle(message: ExtensionRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (message.type === "reader.status" && sender.id === chrome.runtime.id && sender.frameId === 0 &&
      sender.url === chrome.runtime.getURL("reader.html")) {
    const status = await connection.request<HostStatus>({ type: "status" });
    return { target: checkVersion(status).settings.targetLanguage ?? "zh-CN" };
  }
  if (isUI(sender)) {
    if (message.type === "term.take") return takeTerm(sender.url,message.ticket);
    if (message.type === "video.action") return videoAction(message.action, message.action === "attach" ? message.file : undefined);
    if (message.type === "cache.status" || message.type === "cache.set" || message.type === "cache.clear") {
      if (message.type === "cache.set") {
        if (typeof message.enabled !== "boolean") throw new AppError("INVALID_REQUEST", "缓存设置无效。");
        await chrome.storage.local.set({ [CACHE_ENABLED_KEY]: message.enabled });
        invalidateQuickMemory();
        reuse.setEnabled(message.enabled);
      } else if (message.type === "cache.clear") {
        if (message.origin !== undefined && (!siteForUrl(message.origin) || siteForUrl(message.origin)!.origin !== message.origin)) {
          throw new AppError("INVALID_REQUEST", "网站地址无效。");
        }
        invalidateQuickMemory();
        await reuse.clear(message.origin);
      }
      return { enabled: await cacheEnabled(), ...await reuse.stats() };
    }
    if (message.type === "diagnostics.get") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const [host, page] = await Promise.all([
        connection.request({ type: "diagnostics.get" }).catch(() => []),
        tab?.id === undefined ? [] : chrome.tabs.sendMessage(tab.id, { type: "page.diagnostics" }, { frameId: 0 }).catch(() => []),
      ]);
      return {
        version: 1,
        clock: "atMs is monotonic and local to each layer/process; do not subtract across layers",
        clickTiming: "ui.firstVisible.values.clickToVisibleMs uses Date.now on the same machine from popup click to a newly visible translation; clock adjustments may affect it",
        background: timings.read(), host, page,
      };
    }
    if (message.type === "local.status" || message.type === "local.change") {
      if (sender.url?.split("#")[0] !== chrome.runtime.getURL("options.html")) {
        throw new AppError("INVALID_REQUEST", "请从设置页切换连接。");
      }
      if (message.type === "local.change") {
        await connection.change(message);
        for (const [key, value] of Object.entries(await chrome.storage.session.get(null))) {
          if (key.startsWith("translation:")) detachJob((value as Route).jobId);
        }
      }
      return connection.describe();
    }
    if (message.type === "host.request") {
      validateCommand(message.command);
      if (message.command.type.startsWith("translate")) {
        throw new AppError("INVALID_REQUEST", "请从网页发起翻译。");
      }
      if (message.command.type === "status" || message.command.type.startsWith("settings.")) {
        // A v1 host silently ignores glossary updates. Check before writing.
        const status = checkVersion(await connection.request<HostStatus>({ type: "status" }));
        if (message.command.type === "status") return status;
        if (message.command.type === "settings.save" && !status.capabilities?.includes("glossary-base")) {
          // An older host cannot compare under its file lock. At least guard the preflight.
          checkGlossaryBase(message.command.settings.glossaryBase, status.settings.glossary);
          delete message.command.settings.glossaryBase;
        }
        if (message.command.type === "settings.model" && !status.capabilities?.includes("model")) {
          throw new AppError("HOST_OUTDATED", "请在设置中切换模型。");
        }
        if (message.command.type === "settings.language" && status.protocolVersion < 3) {
          throw new AppError("HOST_OUTDATED", "请在设置中切换语言。");
        }
      }
      const guarded = message.command.type.startsWith("settings.") || message.command.type.startsWith("auth.")
        || message.command.type === "connection.test";
      const result = await connection.request(message.command, undefined, guarded ? message.direct === true : undefined);
      if (["settings.save", "settings.language", "settings.model", "auth.select", "auth.logout", "auth.login"].includes(message.command.type)) {
        const latest = await connection.request<HostStatus>({ type: "status" });
        const values = await chrome.storage.session.get(null);
        for (const [key, value] of Object.entries(values)) {
          if (key.startsWith("translation:") && (value as Route).settingsRevision !== latest.settingsRevision) detachJob((value as Route).jobId);
        }
      }
      return result;
    }
    if (message.type === "site.list" || message.type === "site.reset") {
      if (sender.url?.split("#")[0] !== chrome.runtime.getURL("options.html")) {
        throw new AppError("INVALID_REQUEST", "请从设置页管理网站。");
      }
      if (message.type === "site.list") return listSites();
      try { return await updateSite(message.origin, {mode:"manual",quick:false,selector:""}); }
      finally { await stopOrigin(message.origin); }
    }
    if (message.type === "site.status") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return siteStatus(tab?.url);
    }
    if (message.type === "site.set" || message.type === "site.update") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined || siteForUrl(tab.url)?.origin !== message.origin ||
        (message.type === "site.set" && typeof message.enabled !== "boolean")) {
        throw new AppError("PAGE_CHANGED", "当前网站已变化。");
      }
      const delta = message.type === "site.update" ? message : { mode: message.enabled ? "auto" as const : "manual" as const };
      const stop = delta.mode === "never" || delta.mode === "manual" || "selector" in delta;
      const tabId = tab.id;
      try {
        const result = await updateSite(message.origin, delta);
        if ("quick" in delta && delta.quick && result.quick) {
          await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
        }
        return result;
      } finally { if (stop) await stopOrigin(message.origin); }
    }
    if (message.type === "page.action") {
      const click = message.clickedAtEpochMs;
      return pageAction(message.action, undefined, typeof click === "number" && Number.isFinite(click) && Math.abs(Date.now() - click) < 60_000 ? click : undefined);
    }
  }
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined ||
      !sender.documentId) throw new AppError("INVALID_REQUEST", "无法识别消息来源。");
  if (message.type === "page.control" || message.type === "page.openSettings") {
    const site = siteForUrl(sender.tab.url);
    if (!site || siteForUrl(sender.url)?.origin !== site.origin ||
        (sender.documentLifecycle && sender.documentLifecycle !== "active")) {
      throw new AppError("CANCELLED", "网页已变化，请在当前网页重新操作。");
    }
    if (message.type === "page.openSettings") {
      if (message.term !== undefined) await editInGlossary(message.term);
      else await chrome.runtime.openOptionsPage();
      return {};
    }
    const click = message.clickedAtEpochMs;
    return pageAction(message.action, sender.tab,
      typeof click === "number" && Number.isFinite(click) && Math.abs(Date.now() - click) < 60_000 ? click : undefined,
      sender.documentId);
  }
  if (message.type === "page.ready" || message.type === "page.navigate") {
    const epoch = pageEpoch(sender.tab.id);
    try { return await automaticPage(message, sender); }
    catch (error) {
      await publishPageFailure(sender.tab.id, sender.tab.url, epoch, error, sender.documentId);
      throw error;
    }
  }
  return dispatchBatch(message, sender);
}

chrome.runtime.onMessage.addListener((message: ExtensionRequest, sender, reply) => {
  void handle(message, sender).then(
    (result) => reply({ ok: true, result }),
    (error) => reply({ ok: false, error: publicError(error) }),
  );
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  forgetRetry(tabId);
  navigationSequences.delete(tabId);
  const epoch = invalidateStarts(tabId);
  void cancelRoute(tabId, "clear").catch(() => undefined).finally(() => {
    if (pageEpochs.get(tabId) === epoch) pageEpochs.delete(tabId);
  });
});

// Tab loading covers top-level navigation and reload without webNavigation or
// tabs permissions. Ignore unrelated updates such as titles and loading finish.
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  const from = resumedDocument(tabId, change, tab);
  if (from) void startVideo(tab, from).catch(() => {});
  if (change.status !== "loading") return;
  invalidateStarts(tabId);
  // Loading is also observed during some same-document navigations. Retain the
  // intent bound to its exact document; page.ready can replace it only for a
  // different document whose origin still has an enabled automatic rule.
  void cancelRoute(tabId).catch(() => undefined);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "translate-page" && command !== "restore-page") return;
  void pageAction(command === "restore-page" ? "restore" : "start", tab, Date.now()).catch(() => undefined);
});

const reconcile = () => { void reconcileSiteRules().then((removed) => Promise.all(removed.map(stopOrigin))).catch(() => undefined); };
chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);
chrome.permissions.onRemoved.addListener(() => {
  void connection.checkAccess();
  reconcile();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CACHE_ENABLED_KEY]) reuse.setEnabled(changes[CACHE_ENABLED_KEY].newValue !== false);
});
