import { paperCitations } from "../shared/citations.js";
import { matchingTerms } from "../shared/glossary.js";
import { dedicatedModel } from "../shared/capacity.js";
import { translationInput } from "./dedicated-model.js";
import { independentMath, preservesLayout, preservesWebLayout } from "../shared/protected-text.js";
import { markerCodec, spanCodec, variableCodec, MarkerError, type MarkerCodec } from "./marker-codec.js";
import type { TranslationContext } from "../shared/translation-context.js";
import { AppError } from "../shared/errors.js";
import type { TextBlock, Translation, TranslationKind } from "../shared/protocol.js";
import { record } from "../shared/validation.js";
import type { Settings } from "./settings.js";
import { TranslationPreviewParser } from "./stream-translations.js";
import { checkTranslation } from "./translation-quality.js";
import { quantityReminder, translationPrompt } from "./translation-prompt.js";

/** Decode the id → text map and legacy arrays. Never join by position. */
export function parseTranslations(text: string, blocks: TextBlock[]): Translation[] {
  let rows: unknown;
  try {
    rows = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1"));
  } catch {
    throw new AppError("INVALID_RESPONSE", "模型没有返回可识别的译文格式，请重试这些段落。");
  }
  if (record(rows) && !Array.isArray(rows)) {
    // JSON.parse alone would silently accept duplicate keys, including escaped ids.
    new TranslationPreviewParser(blocks).append(text);
    rows = Object.entries(rows);
  }
  if (!Array.isArray(rows) || rows.length !== blocks.length) {
    throw new AppError("INVALID_RESPONSE", "模型返回的段落不完整，请重试这些段落。");
  }
  const pairs = Array.isArray(rows[0]);
  const byId = new Map<string, string>();
  for (const row of rows) {
    const [id, value] = pairs
      ? Array.isArray(row) && row.length === 2 ? row : []
      : record(row) ? [row.id, row.text] : [];
    if (typeof id !== "string" || byId.has(id) || typeof value !== "string" || !value.trim() || value.length >= 50_000) {
      throw new AppError("INVALID_RESPONSE", "模型返回的段落格式或编号无效，请重试这些段落。");
    }
    byId.set(id, value);
  }
  return blocks.map(({ id }) => {
    const text = byId.get(id);
    if (!text) throw new AppError("INVALID_RESPONSE", "模型返回的段落编号不匹配，请重试这些段落。");
    return { id, text };
  });
}

// Withhold an unfinished field name. A real translated sentence beginning
// with these characters becomes visible as soon as it stops matching.
function looksLikeEnvelope(text: string, partial: boolean) {
  const value = text.trimStart();
  if (partial && (/^[\x60{]/u.test(value) || "上下文".startsWith(value) || "目标词句".startsWith(value) || "目标段落".startsWith(value)
    || /^(?:上下文|目标词句|目标段落)[：:]\s*$/u.test(value))) return true;
  return /^(?:\x60{3}(?:json)?\s*)?(?:\{\s*"(?:reference|translate)"\s*:|上下文[：:]\s*\[|目标(?:词句|段落)[：:]\s*")/iu.test(value);
}

type Progress = (translations: Translation[]) => void;

/**
 * One model call, independent of provider framing. Only finish() can promote
 * previews to committed translations, after the provider confirms completion.
 */
export class TranslationExchange {
  readonly plain: boolean;
  readonly prompt: string;
  readonly input: string;
  private readonly preview?: TranslationPreviewParser;
  private text = "";
  private readonly hasReference: boolean;
  private readonly markers?: MarkerCodec;
  private readonly paper: boolean;
  readonly dedicated: boolean;

  constructor(
    private readonly settings: Settings,
    private readonly blocks: TextBlock[],
    private readonly kind: TranslationKind | undefined,
    readonly progress: Progress | undefined,
    private readonly firstDelta: () => void,
    context?: TranslationContext,
    repair?: AppError,
  ) {
    this.dedicated = blocks.length === 1 && dedicatedModel(settings);
    this.plain = this.dedicated || blocks.length === 1 && !!progress;
    const first = blocks[0];
    const terms = matchingTerms(settings.glossary ?? "", blocks.map(block => block.text));
    let format: "plain" | "web" | "retry" = "plain";
    // Wrapped links and fixed runs already have a position-based layout.
    // Only insert extra literals in unstructured prose or independent math.
    const math = kind === "document" && independentMath(first.layout);
    this.paper = this.plain && kind === "document" && context?.genre === "academic" && (!first.layout || math);
    const citations = this.paper ? paperCitations(first.text) : undefined;
    const literals = first.text.includes("⟪FOLIO:");
    if (this.plain && (citations?.length || literals)) {
      const reserved = JSON.stringify([context, terms]);
      if (repair && !this.dedicated) {
        if (this.paper || math) {
          const omitted = repair instanceof MarkerError ? repair.omitted : repair.code === "VALUE_CHANGED";
          this.markers = variableCodec(first.text, reserved, omitted, citations);
          // Isolate a failed fixed passage or a mix of formulas and citations.
          // Other paragraphs can introduce competing symbols on the retry.
          const isolate = math ? citations?.length : literals;
          if (context && isolate) {
            context = {genre:context.genre, polish:context.polish};
          }
          // A paper with numeric citations can already be using the raw
          // wire format. Never repeat that failed request without aliases.
          if (!this.markers && this.paper) throw repair;
        }
      } else {
        const spans = repair ? spanCodec(first.text, reserved, first.layout, citations) : undefined;
        this.markers = spans ?? markerCodec(first.text, reserved, first.layout, citations, !this.dedicated);
        if (spans) format = "retry";
        else if (kind === undefined && this.markers) format = "web";
      }
    }
    this.hasReference = !!(context?.heading || context?.previous?.length);
    if (this.dedicated) {
      this.prompt = "";
      this.input = translationInput(settings, first.text, this.markers?.encoded ?? first.text, terms, context, format);
    } else {
      const request = translationPrompt(settings, this.plain, blocks, kind, context, this.markers, terms);
      const note = repair?.code === "VALUE_CHANGED" ? quantityReminder(settings.targetLanguage) : "";
      this.prompt = note + request.prompt;
      this.input = request.input;
    }
    if (progress && !this.plain) this.preview = new TranslationPreviewParser(blocks);
  }

  /** A numbered reference can be mistaken for a quantity. A local retry
   * can remove that ambiguity without weakening the numeric check. */
  alternateMarkers(error: unknown) {
    if (error instanceof MarkerError) return error;
    if (this.markers?.citations === "numbered" && error instanceof AppError && error.code === "VALUE_CHANGED") {
      return error;
    }
  }

  append(delta: string) {
    if (!delta) return;
    if (!this.text) this.firstDelta();
    this.text += delta;
    if (!this.progress) return;
    if (this.plain) {
      if (this.text.length >= 50_000) throw new AppError("INVALID_RESPONSE", "模型返回的译文过长，已停止读取。");
      if (this.hasReference && looksLikeEnvelope(this.text, true)) return;
      const visible = this.markers?.decode(this.text, true) ?? this.text;
      if (visible.trim()) this.progress([{ id: this.blocks[0].id, text: visible }]);
    } else {
      const snapshot = this.preview!.append(delta);
      if (snapshot) this.progress(snapshot);
    }
  }

  finish(text = this.text): Translation[] {
    if (this.plain && (!text.trim() || text.length >= 50_000)) {
      throw new AppError("INVALID_RESPONSE", "模型没有返回完整可用的译文，请重试这一段。");
    }
    if (this.plain && this.hasReference && looksLikeEnvelope(text, false)) {
      throw new AppError("INVALID_RESPONSE", "模型返回了上下文，请重试。");
    }
    const result = this.plain
      ? [{ id: this.blocks[0].id, text: (this.markers?.decode(text) ?? text).trim() }]
      : parseTranslations(text, this.blocks);
    const valid = this.kind === undefined ? preservesWebLayout : preservesLayout;
    for (const [index, item] of result.entries()) {
      const block = this.blocks[index];
      if (!valid(block.text, item.text, block.layout)) {
        // Literal [n] citations rule out the compact aliases on the first
        // attempt. Local models can still recover using named variables.
        if (this.markers || (this.paper && !this.dedicated && block.text.includes("⟪FOLIO:"))) {
          throw new MarkerError();
        }
        throw new AppError("INVALID_RESPONSE", "格式标记或链接文字缺失。");
      }
      checkTranslation(block.text, item.text, this.settings.targetLanguage ?? "zh-CN");
    }
    if (text !== this.text) this.progress?.(result);
    return result;
  }
}
