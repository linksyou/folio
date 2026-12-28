import { retryTranslation } from "./translation-retry.js";
import { pageSchedule } from "../shared/capacity.js";
import { AppError, publicError } from "../shared/errors.js";
import type { ExtensionRequest, HostStatus, PageAction, PageState } from "../shared/protocol.js";
import { pageError } from "../shared/page-feedback.js";
import { sitePreference, sitePreferences } from "./site-preferences.js";
import { siteForUrl, siteStatus } from "./site-rules.js";
import { checkService } from "./reading-background.js";
import { connection, timings, detachJob, pageTerms } from "./page-batches.js";
import {
  type Route, type Intent, intentKey, errorKey, routeKey, intent, route,
  pageEpoch, requireEpoch, invalidateStarts, updateRoute, pageStarts, pageEpochs, navigationSequences,
} from "./page-routes.js";

const emptyState: PageState = {
  status: "idle", total: 0, completed: 0, failed: 0, message: "",
};
async function cancelRoute(tabId: number, endIntent: "stop" | "clear" | false = false,
  expected?: { documentId: string; epoch: symbol }): Promise<void> {
  await updateRoute(tabId, async () => {
    const current = await route(tabId);
    const previous = endIntent === "stop" ? await intent(tabId) : undefined;
    if (expected) {
      requireEpoch(tabId, expected.epoch);
      if ((current && current.documentId !== expected.documentId) ||
          (previous && previous.documentId !== expected.documentId)) return;
    }
    if (endIntent === "clear") await chrome.storage.session.remove([intentKey(tabId), errorKey(tabId)]);
    else if (endIntent === "stop") {
      if (previous) await chrome.storage.session.set({ [intentKey(tabId)]: { ...previous, continuing: false } });
      await chrome.storage.session.remove(errorKey(tabId));
    }
    await chrome.storage.session.remove(routeKey(tabId));
    if (current) {
      detachJob(current.jobId);
      await connection.request({ type: "translate.cancel", jobId: current.jobId }).catch(() => undefined);
    }
  });
}

async function startPageAction(
  tab: chrome.tabs.Tab,
  action: "start" | "retry" | "retranslate" | "polish",
  epoch: symbol,
  options: { documentId?: string; expectedDocumentId?: string; navigationId?: number; automatic?: boolean; clickedAtEpochMs?: number } = {},
): Promise<unknown> {
  if (tab.id === undefined) throw new AppError("PAGE_UNAVAILABLE", "无法读取当前页面。");
  const tabId = tab.id;
  const started = performance.now();
  timings.mark("start.received");
  requireEpoch(tabId, epoch);
  if (!tab.url || !/^https?:/.test(tab.url)) {
    throw new AppError("PAGE_UNAVAILABLE", "首版支持普通 HTTP/HTTPS 网页，浏览器内部页面和 PDF 暂不支持。");
  }
  // Injection only installs the page listener and observer; it does not read or
  // send page text until the validated page.command below.
  const [statusResult, injectedResult, rules] = await Promise.allSettled([
    retryTranslation(() => connection.request<HostStatus>({ type: "status" }), () => pageEpochs.get(tabId) === epoch),
    options.documentId ? Promise.resolve([{ documentId: options.documentId }]) : chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).catch(() => {
      throw new AppError("PAGE_UNAVAILABLE", "当前页面不允许扩展访问，请在普通网页上重试。");
    }),
    sitePreferences(),
  ]);
  requireEpoch(tabId, epoch);
  // Install the content listener even when Host preflight fails, so the reader
  // can recover on the page and a reopened popup sees the same error.
  if (injectedResult.status === "rejected") throw injectedResult.reason;
  if (rules.status === "rejected") throw rules.reason;
  const choice = sitePreference(rules.value, new URL(tab.url).origin);
  if (choice.blocked) throw new AppError("PERMISSION_REQUIRED", "此网站已设为永不翻译。");
  if (statusResult.status === "rejected") throw statusResult.reason;
  const status = statusResult.value;
  const injected = injectedResult.value;
  checkService(status);
  pageTerms.observe(status);
  if (action === "polish" && !status.capabilities?.includes("context")) {
    throw new AppError("HOST_OUTDATED", "请先更新本地程序。");
  }
  const documentId = injected[0]?.documentId;
  if (!documentId) throw new AppError("PAGE_UNAVAILABLE", "页面已变化，请重试。");
  if (options.expectedDocumentId && documentId !== options.expectedDocumentId) {
    throw new AppError("CANCELLED", "页面已变化，请在当前网页重新操作。");
  }
  const targetDocument = documentId;
  return updateRoute(tabId, async () => {
    requireEpoch(tabId, epoch);
    const previous = await route(tabId);
    const previousIntent = await intent(tabId);
    requireEpoch(tabId, epoch);
    if (previous?.documentId === targetDocument && action !== "retranslate" && action !== "polish") {
      const current = await chrome.tabs.sendMessage(tabId, { type: "page.command", action: "status" }, { documentId: targetDocument });
      requireEpoch(tabId, epoch);
      const state: PageState | undefined = current?.ok ? current.result : undefined;
      if (state && (state.status === "running" || action === "retry"
        && state.status === "completed" && state.failed === 0)) return state;
    }
    if (options.documentId && previousIntent &&
        (previousIntent.documentId === options.documentId ? !previousIntent.continuing : !options.automatic)) {
      throw new AppError("CANCELLED", "此页面的持续翻译已结束。");
    }
    if (options.automatic && !(await siteStatus(tab.url)).enabled) {
      throw new AppError("PERMISSION_REQUIRED", "此网站的自动翻译已关闭或访问权限已撤销。");
    }
    requireEpoch(tabId, epoch);
    if (previous) {
      detachJob(previous.jobId);
      await connection.request({ type: "translate.cancel", jobId: previous.jobId });
    }
    requireEpoch(tabId, epoch);
    const next: Route = {
      tabId, documentId: targetDocument, jobId: crypto.randomUUID(), settingsRevision: status.settingsRevision,
      url: tab.url, origin: siteForUrl(tab.url)!.origin, force: action === "retranslate" || action === "polish", incognito: tab.incognito,
    };
    const nextIntent: Intent = {
      documentId: targetDocument, origin: siteForUrl(tab.url)!.origin, url: tab.url!, continuing: true,
      navigationId: options.navigationId ?? (previousIntent?.documentId === targetDocument ? previousIntent.navigationId : 0),
    };
    await chrome.storage.session.set({ [routeKey(tabId)]: next, [intentKey(tabId)]: nextIntent });
    await chrome.storage.session.remove(errorKey(tabId));
    timings.mark("page.dispatch", { jobId: next.jobId }, { preparationMs: performance.now() - started });
    requireEpoch(tabId, epoch);
    try {
      // Revocation can finish while storage.set is still publishing the first
      // intent. Recheck after publication, when revocation cleanup can see it.
      if (options.automatic && !(await siteStatus(tab.url)).enabled) {
        await chrome.storage.session.set({ [intentKey(tabId)]: { ...nextIntent, continuing: false } });
        throw new AppError("PERMISSION_REQUIRED", "此网站的自动翻译已关闭或访问权限已撤销。");
      }
      requireEpoch(tabId, epoch);
      const reply = await chrome.tabs.sendMessage(tabId, {
        type: "page.command", action, selector: choice.selector, jobId: next.jobId, settingsRevision: next.settingsRevision,
        displayMode: status.settings.displayMode ?? "bilingual", url: nextIntent.url,
        ...pageSchedule(status),
        targetLanguage: status.settings.targetLanguage ?? "zh-CN",
        ...(options.clickedAtEpochMs === undefined ? {} : { clickedAtEpochMs: options.clickedAtEpochMs }),
      }, { documentId: targetDocument });
      requireEpoch(tabId, epoch);
      if (!reply.ok) throw new AppError(reply.error.code, reply.error.message);
      return reply.result;
    } catch (error) {
      await chrome.storage.session.remove(routeKey(tabId));
      detachJob(next.jobId);
      void connection.request({ type: "translate.cancel", jobId: next.jobId }).catch(() => undefined);
      throw error;
    }
  });
}

async function publishPageFailure(tabId: number, url: string | undefined, epoch: symbol, error: unknown, documentId?: string): Promise<void> {
  const failure = pageError(publicError(error));
  if (failure.code === "CANCELLED") return;
  await updateRoute(tabId, async () => {
    if (pageEpochs.get(tabId) !== epoch) return;
    await chrome.storage.session.set({ [errorKey(tabId)]: { error: failure, url } });
    if (pageEpochs.get(tabId) !== epoch) return;
    await chrome.tabs.sendMessage(tabId, { type: "page.failure", error: failure, url },
      documentId ? { documentId } : { frameId: 0 }).catch(() => undefined);
  });
}

async function pageAction(action: PageAction, tabOverride?: chrome.tabs.Tab, clickedAtEpochMs?: number, expectedDocumentId?: string): Promise<unknown> {
  const tab = tabOverride ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab?.id === undefined) throw new AppError("PAGE_UNAVAILABLE", "无法读取当前页面。");
  if (!siteForUrl(tab.url)) throw new AppError("PAGE_UNAVAILABLE", "此页面不支持翻译，请打开普通 HTTP/HTTPS 网页。");
  if (action === "status" || action === "stop" || action === "restore") {
    const beforeRead = pageEpoch(tab.id);
    const currentRoute = await route(tab.id);
    const currentIntent = expectedDocumentId ? await intent(tab.id) : undefined;
    if (expectedDocumentId) requireEpoch(tab.id, beforeRead);
    if (expectedDocumentId && ((currentRoute && currentRoute.documentId !== expectedDocumentId) ||
        (currentIntent && currentIntent.documentId !== expectedDocumentId))) {
      throw new AppError("CANCELLED", "页面任务已变化。");
    }
    if (action !== "status") {
      const epoch = invalidateStarts(tab.id);
      // Do not wait for the host to acknowledge cancellation before updating the page.
      void cancelRoute(tab.id, "stop", expectedDocumentId ? { documentId: expectedDocumentId, epoch } : undefined).catch(() => undefined);
    }
    // A captions-only listener can make Chrome resolve undefined instead of
    // rejecting for an absent page reader. Both mean the page is still idle.
    const result = await chrome.tabs.sendMessage(tab.id, { type: "page.command", action },
      expectedDocumentId ? { documentId: expectedDocumentId } : { frameId: 0 }).catch(() => undefined);
    if (!result) {
      if (action === "status") {
        const failure = (await chrome.storage.session.get(errorKey(tab.id)))[errorKey(tab.id)] as
          { error?: { code: string }; url?: string } | undefined;
        if (failure?.error && failure.url === tab.url) return {
          ...emptyState, status: "paused", continuing: false, error: pageError(failure.error),
          message: pageError(failure.error).message,
        };
      }
      if (currentRoute) throw new AppError("PAGE_UNAVAILABLE", "页面连接已中断，请刷新网页后重试。");
      if (action === "status") return emptyState;
      return { ...emptyState, status: action === "stop" ? "stopped" : "idle", message: action === "stop" ? "已停止此页面的持续翻译。" : "已恢复原文。" };
    }
    if (!result?.ok) throw new AppError(result?.error?.code ?? "PAGE_UNAVAILABLE", result?.error?.message ?? "无法读取页面状态。");
    return result.result;
  }
  if (action !== "start" && action !== "retry" && action !== "retranslate" && action !== "polish") throw new AppError("INVALID_REQUEST", "无法识别此操作。");
  const epoch = pageEpoch(tab.id);
  // Coalesce concurrent gestures; queuing starts would cancel the first retry.
  const previous = pageStarts.get(tab.id);
  if (previous) return previous;
  const current = startPageAction(tab, action, epoch, { clickedAtEpochMs, expectedDocumentId });
  pageStarts.set(tab.id, current);
  try { return await current; }
  catch (error) {
    await publishPageFailure(tab.id, tab.url, epoch, error, expectedDocumentId);
    throw error;
  }
  finally { if (pageStarts.get(tab.id) === current) pageStarts.delete(tab.id); }
}

async function automaticPage(message: Extract<ExtensionRequest, { type: "page.ready" | "page.navigate" }>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab!.id!;
  const epoch = pageEpoch(tabId);
  const currentIntent = await intent(tabId);
  requireEpoch(tabId, epoch);
  // Chrome keeps sender.url at the document's initial URL after pushState;
  // sender.tab.url is the browser's current top-level URL (verified in Chrome).
  const url = sender.tab!.url;
  const site = siteForUrl(url);
  if (!site || siteForUrl(sender.url)?.origin !== site.origin ||
      (sender.documentLifecycle && sender.documentLifecycle !== "active")) return { accepted: false };
  if (message.type === "page.ready") {
    // Programmatic manual injection also sends this handshake. It must not race
    // the user's already queued start or restart a stopped document.
    if (pageStarts.has(tabId) || (currentIntent && currentIntent.documentId === sender.documentId &&
        (!message.restored || !currentIntent.continuing))) return { accepted: false };
    if (!(await siteStatus(url)).enabled) return { accepted: false };
    requireEpoch(tabId, epoch);
    const starting = startPageAction({ ...sender.tab!, url }, "start", epoch, { documentId: sender.documentId, automatic: true });
    pageStarts.set(tabId, starting);
    try { return await starting; }
    finally { if (pageStarts.get(tabId) === starting) pageStarts.delete(tabId); }
  }
  const latestNavigation = navigationSequences.get(tabId);
  const lastNavigationId = Math.max(currentIntent?.navigationId ?? 0,
    latestNavigation && latestNavigation.documentId === sender.documentId ? latestNavigation.id : 0);
  timings.mark("navigation.received", {}, {
    sameDocument: currentIntent?.documentId === sender.documentId,
    sameSenderUrl: message.url === sender.url,
    sameSenderTabUrl: message.url === sender.tab?.url,
    continuing: currentIntent?.continuing ?? false,
    navigationId: message.navigationId,
    lastNavigationId,
  });
  if (!currentIntent?.continuing || currentIntent.documentId !== sender.documentId ||
      currentIntent.origin !== site.origin || message.url !== url ||
      !Number.isSafeInteger(message.navigationId) || message.navigationId <= lastNavigationId) {
    throw new AppError("CANCELLED", "页面任务已停止或导航已过期。");
  }
  navigationSequences.set(tabId, { documentId: sender.documentId!, id: message.navigationId });
  const nextEpoch = invalidateStarts(tabId);
  // The new route must be visible before it can request any text; serialize
  // cancellation and publication so late cleanup cannot remove its identity.
  void cancelRoute(tabId).catch(() => undefined);
  try {
    return await startPageAction({ ...sender.tab!, url }, "start", nextEpoch, {
      documentId: sender.documentId, navigationId: message.navigationId,
    });
  } catch (error) {
    await publishPageFailure(tabId, url, nextEpoch, error, sender.documentId);
    throw error;
  }
}

async function stopOrigin(origin: string): Promise<void> {
  const values = await chrome.storage.session.get(null);
  await Promise.all(Object.entries(values).flatMap(([key, value]) => {
    if (!key.startsWith("intent:") || (value as Intent).origin !== origin) return [];
    const tabId = Number(key.slice("intent:".length));
    invalidateStarts(tabId);
    return [(async () => {
      const stopped = chrome.tabs.sendMessage(tabId, { type: "page.command", action: "stop" }, { documentId: (value as Intent).documentId }).catch(() => undefined);
      await cancelRoute(tabId, "stop");
      await stopped;
    })()];
  }));
}

export { cancelRoute, pageAction, publishPageFailure, automaticPage, stopOrigin };
