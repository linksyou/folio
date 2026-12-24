import { LANGUAGES, type TargetLanguage } from "../shared/languages.js";
import { PROTECTED_TOKEN } from "../shared/protected-text.js";
import type { TranslationContext } from "../shared/translation-context.js";
import type { Settings } from "./settings.js";

const names: Record<TargetLanguage, string> = {
  "zh-CN": "简体中文", "zh-TW": "繁体中文", en: "英语", ja: "日语",
  ko: "韩语", fr: "法语", de: "德语", es: "西班牙语",
};

/** Hy-MT2 expects one user message containing the task and a single passage.
 * Only send glossary terms present in this passage, like the general prompt. */
export function translationInput(
  settings: Settings, source: string, payload: string, matches: string[][], context?: TranslationContext,
  format: "plain" | "web" | "retry" = "plain",
) {
  const target = settings.targetLanguage ?? "zh-CN";
  const terms = matches.map(([left, right]) => left + " → " + right);
  if (format !== "plain") {
    // Only a failed local request is retried, with no adjacent prose.
    const preceding = format === "web" ? context?.previous?.join(" ") : "";
    const chinese = target.startsWith("zh");
    const task = chinese
      ? `将以下 HTML 译为${names[target]}，保留所有标签和占位符，只返回译文。`
      : `Translate the HTML into ${LANGUAGES[target].prompt}. Preserve all tags and placeholders. Output only the translation.`;
    const guide = [
      preceding, terms.join("\n"),
      context?.polish && (chinese ? "请核对语意和语气。" : "Check meaning and tone."),
      (preceding ? (chinese ? "参考以上信息，仅翻译下文。" : "Use the context above for reference only. ") : "") + task,
    ];
    return guide.filter(Boolean).join("\n") + "\n\n" + payload;
  }
  // A small single-turn translator can translate its background instead.
  // For simplified Chinese, delimit just the nearest source sentence. Keep
  // the target untouched, even if it contains the same brackets.
  const last = context?.previous?.at(-1)?.trim();
  const reference = target === "zh-CN"
    ? last ? "【" + last.replace(/【/gu, "〔").replace(/】/gu, "〕") + "】" : ""
    : context?.previous?.join(" ") ?? "";
  const markers = payload !== source || !!source.match(PROTECTED_TOKEN);
  const chinese = target.startsWith("zh") || /\p{Script=Han}/u.test(source);
  const sections = chinese ? [
    reference,
    terms.length && "术语表：" + terms.join("、"),
    markers && "请原样保留标记。",
    context?.polish && "请核对语意和语气。",
    reference
      ? `参考以上信息，只将下文翻译成${names[target]}。不要翻译上文，也不要额外解释：`
      : `将以下文本译为${names[target]}，只返回译文。`,
  ] : [
    reference,
    terms.length && "Glossary\n" + terms.join("\n"),
    markers && "Keep every placeholder.",
    context?.polish && "Review meaning and tone.",
    `Translate only the following passage into ${LANGUAGES[target].prompt}. ` +
      (reference ? "Do not translate the context above. " : "") + "Return only the translation.",
  ];
  return sections.filter(Boolean).join("\n") + "\n\n" + payload;
}
