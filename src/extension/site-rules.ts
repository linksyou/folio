import { LOCAL_ACCESS, LOCAL_ROUTE } from "./loopback.js";
import { textDigest } from "../shared/text-digest.js";
import { AppError } from "../shared/errors.js";
import { changePreference, SITE_PREFS, sitePreference, sitePreferences, type SitePreference } from "./site-preferences.js";

const KEY = "autoTranslateOrigins";
const PREFIX = "folio-site-";
let updates: Promise<unknown> = Promise.resolve();

export interface SiteStatus extends SitePreference {
  supported: boolean;
  origin?: string;
  pattern?: string;
  enabled: boolean;
  permission: boolean;
}

export function siteForUrl(value?: string): { origin: string; pattern: string } | undefined {
  try {
    const url = new URL(value ?? "");
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    return { origin: url.origin, pattern: `${url.protocol}//${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}/*` };
  } catch { return; }
}

async function origins(): Promise<string[]> {
  const value: unknown = (await chrome.storage.local.get(KEY))[KEY];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && siteForUrl(item)?.origin === item) : [];
}

async function scriptId(origin: string): Promise<string> {
  return PREFIX + await textDigest(origin);
}

function loopbackSite(origin: string) {
  return /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin);
}

/** Chromium host grants cover ports together. A site rule and an explicit
 * model connection can both depend on the same loopback permission. */
export function releaseLocalAccess() {
  return serialize(async () => {
    const [rules, prefs] = await Promise.all([origins(), sitePreferences()]);
    if (rules.some(loopbackSite) || Object.keys(prefs).some(key => loopbackSite(key) && prefs[key]?.quick)) return;
    await chrome.permissions.remove({ origins:[LOCAL_ACCESS] });
  });
}

function register(id: string, pattern: string) {
  return chrome.scripting.registerContentScripts([{
    id, matches: [pattern], js: ["content.js"], runAt: "document_idle", allFrames: false, persistAcrossSessions: true,
  }]);
}

export async function siteStatus(url?: string): Promise<SiteStatus> {
  const site = siteForUrl(url);
  if (!site) return { supported: false, enabled: false, permission: false };
  const [rules, prefs, permission] = await Promise.all([origins(), sitePreferences(), chrome.permissions.contains({ origins: [site.pattern] })]);
  const rule = sitePreference(prefs, site.origin);
  return { supported: true, ...site, ...rule, enabled: !rule.blocked && rules.includes(site.origin) && permission,
    permission, quick: !!rule.quick && permission };
}

export async function listSites() {
  const [rules, prefs] = await Promise.all([origins(), sitePreferences()]);
  const sites = Array.from(new Set([...rules,...Object.keys(prefs)]))
    .filter(origin => siteForUrl(origin)?.origin === origin).sort();
  return sites.map(origin => ({ origin, enabled: rules.includes(origin), ...sitePreference(prefs, origin) }));
}

async function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const current = updates.catch(() => undefined).then(operation);
  updates = current;
  return current;
}

export function setSiteRule(origin: string, enabled: boolean) {
  return updateSite(origin, { mode: enabled ? "auto" : "manual" });
}

export async function updateSite(origin: string, delta: Parameters<typeof changePreference>[1]): Promise<SiteStatus> {
  const site = siteForUrl(origin);
  if (!site || site.origin !== origin) throw new AppError("INVALID_REQUEST", "网站地址无效。");
  return serialize(async () => {
    const [rules, prefs, id] = await Promise.all([origins(), sitePreferences(), scriptId(origin)]);
    const previous = sitePreference(prefs, origin);
    const next = changePreference(previous, delta);
    const wasAuto = rules.includes(origin);
    const auto = !next.blocked && (delta.mode === undefined ? wasAuto : delta.mode === "auto");
    const needed = auto || !!next.quick;
    const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [id] })).length > 0;
    if (needed) {
      if (!await chrome.permissions.contains({ origins: [site.pattern] })) {
        throw new AppError("PERMISSION_REQUIRED", "请允许访问当前网站。");
      }
      if (!registered) await register(id, site.pattern);
    }
    const changed = new Set(rules);
    if (auto) changed.add(origin); else changed.delete(origin);
    if (Object.keys(next).length) prefs[origin] = next; else delete prefs[origin];
    try {
      // Persist the authorization decision before any permission cleanup.
      await chrome.storage.local.set({ [KEY]: [...changed].sort(), [SITE_PREFS]: prefs });
    } catch (error) {
      if (needed && !registered) await chrome.scripting.unregisterContentScripts({ ids: [id] });
      throw error;
    }
    if (!needed && (registered || previous.quick || wasAuto)) {
      let cleanupFailed = false;
      try { if (registered) await chrome.scripting.unregisterContentScripts({ ids: [id] }); }
      catch { cleanupFailed = true; }
      try {
        const shared = loopbackSite(origin) && (((await chrome.storage.local.get(LOCAL_ROUTE))[LOCAL_ROUTE] as {active?: boolean} | undefined)?.active
          || [...changed].some(loopbackSite) || Object.keys(prefs).some(key => loopbackSite(key) && prefs[key]?.quick));
        if (!shared) {
          const removed = await chrome.permissions.remove({ origins: [site.pattern] });
          if (!removed && await chrome.permissions.contains({ origins: [site.pattern] })) throw Error();
        }
      } catch {
        throw new AppError("PERMISSION_REMOVE_FAILED", "已关闭，请在扩展设置中核对网站权限。");
      }
      if (cleanupFailed) throw new AppError("SITE_CLEANUP_FAILED", "已关闭，请重新加载扩展。");
    }
    return siteStatus(origin);
  });
}

export async function reconcileSiteRules(): Promise<string[]> {
  return serialize(async () => {
    const [rules, prefs, registrations] = await Promise.all([origins(), sitePreferences(), chrome.scripting.getRegisteredContentScripts()]);
    const expected = new Set<string>();
    const removed: string[] = [];
    const quick = Object.keys(prefs).filter(origin=>sitePreference(prefs, origin).quick);
    for (const origin of new Set([...rules, ...quick])) {
      const site = siteForUrl(origin);
      if (!site || site.origin !== origin || sitePreference(prefs,origin).blocked ||
        !await chrome.permissions.contains({ origins: [site.pattern] })) {
        removed.push(origin);
        const rule = sitePreference(prefs, origin);
        delete rule.quick;
        if (Object.keys(rule).length) prefs[origin] = rule; else delete prefs[origin];
        continue;
      }
      const id = await scriptId(origin);
      expected.add(id);
      if (!registrations.some(item => item.id === id)) await register(id, site.pattern);
    }
    if (removed.length) await chrome.storage.local.set({ [KEY]: rules.filter(o=>!removed.includes(o)), [SITE_PREFS]: prefs });
    const stale = registrations.filter(item=>item.id.startsWith(PREFIX) && !expected.has(item.id)).map(item=>item.id);
    if (stale.length) await chrome.scripting.unregisterContentScripts({ ids: stale });
    return removed;
  });
}
