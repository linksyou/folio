import { isContext } from "../shared/translation-context.js";
import { AppError, publicError } from "../shared/errors.js";
import type { ExtensionRequest, HostStatus, PageProgress } from "../shared/protocol.js";
import { validateCommand } from "../shared/validation.js";
import { TimingLog } from "../shared/diagnostics.js";
import { ModelConnection } from "./model-connection.js";
import { TranslationCache } from "./translation-cache.js";
import { PageTerms } from "./page-terms.js";
import { TranslationReuse } from "./translation-reuse.js";
import { cacheEnabled } from "./cache-settings.js";
import { siteForUrl } from "./site-rules.js";
import { pageEpoch, requireEpoch, route } from "./page-routes.js";

export const pageTerms = new PageTerms();
const connection = new ModelConnection();
const timings = new TimingLog("background");
const reuse = new TranslationReuse(new TranslationCache(), {
  translate: (request, onProgress) => connection.request({ type: "translate", ...request }, onProgress),
  cancel: async (jobId, batchId) => { await connection.request({ type: "translate.cancelBatch", jobId, batchId }); },
}, { onLink: (link) => {
  pendingBatches.get(batchKey(link.jobId, link.batchId))?.groups.add(batchKey(link.providerJobId, link.providerBatchId));
  timings.mark("reuse.link", link);
} });
const pendingBatches = new Map<string, { jobId: string; token: symbol; groups: Set<string> }>();
const retiredJobs = new Set<string>();
function detachJob(jobId: string): void {
  retiredJobs.add(jobId);
  if (retiredJobs.size > 4_096) retiredJobs.delete(retiredJobs.values().next().value!);
  for (const [key, pending] of pendingBatches) if (pending.jobId === jobId) pendingBatches.delete(key);
  reuse.cancelJob(jobId);
}
const batchKey = (jobId: string, batchId: string) => JSON.stringify([jobId, batchId]);
const cancelledConsumers = new Set<string>();
function rememberCancellation(key: string): void {
  cancelledConsumers.add(key);
  if (cancelledConsumers.size > 4_096) cancelledConsumers.delete(cancelledConsumers.values().next().value!);
}
export { connection, timings, reuse, detachJob };

/** The consumer is a single injected document. Validate it before looking
 * up a page route, and again before accepting or publishing any output. */
export async function dispatchBatch(message: ExtensionRequest, sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined || !sender.documentId) {
    throw new AppError("INVALID_REQUEST", "无法识别消息来源。");
  }
  const epoch = pageEpoch(sender.tab.id);
  const consumerKey = (batchId?: string) => JSON.stringify([sender.tab!.id, sender.documentId, "jobId" in message ? message.jobId : "", batchId]);
  if (message.type === "translate.cancel" || message.type === "translate.cancelBatch") {
    validateCommand(message);
    // Remember before the first storage await: cancellation may precede a
    // batch's route lookup, so it has no subscriber to detach yet.
    rememberCancellation(consumerKey(message.type === "translate.cancelBatch" ? message.batchId : undefined));
  }
  const current = await route(sender.tab.id);
  if (!current || current.documentId !== sender.documentId ||
      !("jobId" in message) || current.jobId !== message.jobId) {
    throw new AppError("CANCELLED", "页面任务已变化。");
  }
  if (message.type === "translate.cancel") {
    detachJob(current.jobId);
    return connection.request({ type: "translate.cancel", jobId: current.jobId });
  }
  if (message.type === "translate.cancelBatch") {
    validateCommand(message);
    pendingBatches.delete(batchKey(current.jobId, message.batchId));
    reuse.cancelBatch(current.jobId, message.batchId);
    return connection.request(message);
  }
  if (message.type === "translate.batch" && message.settingsRevision === current.settingsRevision) {
    validateCommand({ ...message, type: "translate" });
    const hints = message.contexts;
    if (hints !== undefined && (!Array.isArray(hints) || hints.length !== message.blocks.length || !hints.every(isContext))) {
      throw new AppError("INVALID_REQUEST", "段落上下文无效。");
    }
    const batchId = message.batchId ?? crypto.randomUUID();
    const key = batchKey(current.jobId, batchId);
    if (pendingBatches.has(key)) throw new AppError("INVALID_REQUEST", "翻译批次已在执行。");
    const token = Symbol();
    const pending = { jobId: current.jobId, token, groups: new Set<string>() };
    pendingBatches.set(key, pending);
    const assertCurrent = async () => {
      const latestRoute = await route(current.tabId);
      requireEpoch(current.tabId, epoch);
      if (pendingBatches.get(key)?.token !== token || latestRoute?.jobId !== current.jobId || latestRoute.documentId !== current.documentId) {
        throw new AppError("CANCELLED", "页面任务已变化。");
      }
      if (retiredJobs.has(current.jobId) || cancelledConsumers.has(consumerKey()) || cancelledConsumers.has(consumerKey(batchId))) {
        throw new AppError("CANCELLED", "页面批次已停止。");
      }
    };
    try {
      const enabled = await cacheEnabled();
      await assertCurrent();
      const url = current.url ?? sender.tab.url ?? sender.url;
      const site = siteForUrl(url);
      if (!site || (current.origin && site.origin !== current.origin)) throw new AppError("CANCELLED", "页面地址已变化。");
      const lookup = message.lookupOnly === true;
      let verified = false;
      const result = await reuse.translate({
        jobId: current.jobId, batchId, settingsRevision: current.settingsRevision,
        cacheRevision: lookup ? undefined : pageTerms.cacheKey(current.settingsRevision,message.blocks),
        lookupRevisions: lookup ? message.blocks.map(b => pageTerms.cacheKey(current.settingsRevision, [b])) : undefined,
        origin: site.origin, url: url!, blocks: message.blocks, force: current.force,
        priority: message.priority, contexts: hints, anchorFragment: message.anchorFragment === true,
        enabled: enabled && !current.incognito && !sender.tab.incognito,
        async verifyCache() {
          verified = true;
          const status = await connection.request<HostStatus>({ type: "status" });
          if (status.settingsRevision !== current.settingsRevision) {
            throw new AppError("CONFIG_REQUIRED", "翻译设置已变化，请重新开始。");
          }
        },
      }, message.batchId ? (translations) => {
      // Route to this exact document. The content script also checks job/batch
      // identity, so an old stream cannot update a newer translation session.
      void chrome.tabs.sendMessage(current.tabId, {
        type: "translate.progress", jobId: current.jobId, batchId, translations,
      } satisfies PageProgress, { documentId: current.documentId }).catch(() => undefined);
      } : undefined);
      await assertCurrent();
      timings.mark("reuse.end", { jobId: current.jobId, batchId }, { success: true, blocks: result.length, providerGroups: pending.groups.size });
      return verified && !pending.groups.size ? result.map(t => ({ ...t, cached: true })) : result;
    } catch (error) {
      timings.mark("reuse.end", { jobId: current.jobId, batchId }, { success: false, cancelled: publicError(error).code === "CANCELLED", providerGroups: pending.groups.size });
      throw error;
    } finally {
      if (pendingBatches.get(key)?.token === token) pendingBatches.delete(key);
    }
  }
  throw new AppError("INVALID_REQUEST", "无法识别此操作。");
}
