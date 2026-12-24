import { AppError } from "../shared/errors.js";

/** Session storage persists the active document across service worker restarts.
 * Epochs and write ordering guard asynchronous work inside this worker. */
interface Route { tabId: number; documentId: string; jobId: string; settingsRevision: string; url?: string; origin?: string; force?: boolean; incognito?: boolean }
interface Intent { documentId: string; origin: string; url: string; continuing: boolean; navigationId: number }
const intentKey = (tabId: number) => `intent:${tabId}`;
const errorKey = (tabId: number) => `pageError:${tabId}`;
async function intent(tabId: number): Promise<Intent | undefined> {
  return (await chrome.storage.session.get(intentKey(tabId)))[intentKey(tabId)] as Intent | undefined;
}
const routeKey = (tabId: number) => `translation:${tabId}`;
const pageStarts = new Map<number, Promise<unknown>>();
const pageEpochs = new Map<number, symbol>();
const routeUpdates = new Map<number, Promise<unknown>>();
const navigationSequences = new Map<number, { documentId: string; id: number }>();

async function route(tabId: number): Promise<Route | undefined> {
  return (await chrome.storage.session.get(routeKey(tabId)))[routeKey(tabId)] as Route | undefined;
}

function pageEpoch(tabId: number): symbol {
  let epoch = pageEpochs.get(tabId);
  if (!epoch) {
    epoch = Symbol();
    pageEpochs.set(tabId, epoch);
  }
  return epoch;
}

function invalidateStarts(tabId: number): symbol {
  const epoch = Symbol();
  pageEpochs.set(tabId, epoch);
  // A new explicit start need not wait for an obsolete status/injection request.
  pageStarts.delete(tabId);
  return epoch;
}

function requireEpoch(tabId: number, epoch: symbol): void {
  if (pageEpochs.get(tabId) !== epoch) {
    throw new AppError("CANCELLED", "页面任务已停止或页面已变化。");
  }
}

/** Serialize route writes so delayed cleanup can never delete a newer route. */
async function updateRoute<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
  const previous = routeUpdates.get(tabId) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  routeUpdates.set(tabId, current);
  try { return await current; }
  finally { if (routeUpdates.get(tabId) === current) routeUpdates.delete(tabId); }
}

export {
  type Route, type Intent, intentKey, errorKey, routeKey, intent, route,
  pageEpoch, requireEpoch, invalidateStarts, updateRoute,
  pageStarts, pageEpochs, navigationSequences,
};
