import { AppError } from "../shared/errors.js";
import type { TargetLanguage } from "../shared/languages.js";
import { PROTECTED_TOKEN, preservesProtectedText } from "../shared/protected-text.js";
import { preservesNumericFacts } from "./numeric-facts.js";

/** Reject verifiable corruption. Fluency and subtle meaning still require a reader. */
export function checkTranslation(source: string, result: string, target: TargetLanguage): void {
  if (!preservesProtectedText(source, result)) {
    throw new AppError("INVALID_RESPONSE", "译文未保留受保护内容，请重试。");
  }
  if (!preservesNumericFacts(source, result)) {
    throw new AppError("VALUE_CHANGED", "请核对原文中的百分比和版本号。");
  }
  const clean = (s: string) => s.normalize("NFC").replace(PROTECTED_TOKEN, "").replace(/\s+/gu, " ").trim();
  const text = clean(source);
  if (text !== clean(result)) return;
  // Cross-script, sentence-length echoes only. Names, labels and unknown scripts stay eligible.
  const latinTarget = ["en", "fr", "es", "de"].includes(target);
  const echo = latinTarget
    ? !/\p{Script=Latin}/u.test(text) && (text.match(/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}]/gu)?.length ?? 0) >= 16
    : !/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
      && (text.match(/\b[a-z]{2,}\b/g)?.length ?? 0) >= 7;
  if (echo) throw new AppError("UNTRANSLATED", "服务返回了未翻译的原文。");
}
