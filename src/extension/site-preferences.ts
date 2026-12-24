import { AppError } from "../shared/errors.js";

export const SITE_PREFS = "folio.sitePreferences";
export interface SitePreference {
  quick?: boolean;
  blocked?: boolean;
  selector?: string;
}

export function sitePreference(input: unknown, origin: string): SitePreference {
  const data = input && typeof input === "object" && Object.hasOwn(input, origin)
    ? (input as Record<string, SitePreference>)[origin] : undefined;
  const blocked = data?.blocked === true;
  const selector = validSelector(data?.selector) && data?.selector ? data.selector : undefined;
  return { ...(blocked ? { blocked } : data?.quick === true ? { quick: true } : {}),
    ...(selector && { selector }) };
}

/** Scope may only narrow extraction. Form contents, hidden text and other
 * exclusions remain in force regardless of what the selector matches. */
export function validSelector(value: unknown): value is string {
  return typeof value === "string" && value.length <= 320 && !/[\u0000-\u001f{}\\]|:visited\b|:has\s*\(/iu.test(value);
}

export async function sitePreferences(): Promise<Record<string, SitePreference>> {
  const prefs = (await chrome.storage.local.get(SITE_PREFS))[SITE_PREFS];
  return prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs as Record<string, SitePreference> : {};
}

export function changePreference(old: SitePreference, delta: { mode?: "auto" | "manual" | "never"; quick?: boolean; selector?: string }): SitePreference {
  if (delta.selector !== undefined && !validSelector(delta.selector)) throw new AppError("INVALID_REQUEST", "正文范围无效。");
  if (delta.mode !== undefined && !["auto","manual","never"].includes(delta.mode)) throw new AppError("INVALID_REQUEST", "网站规则无效。");
  if (delta.quick !== undefined && typeof delta.quick !== "boolean") throw new AppError("INVALID_REQUEST", "划词设置无效。");
  const blocked = delta.mode === undefined ? old.blocked : delta.mode === "never";
  const selector = delta.selector?.trim() ?? old.selector;
  return { ...(blocked ? { blocked: true } : (delta.quick ?? old.quick) ? { quick: true } : {}),
    ...(selector && { selector }) };
}
