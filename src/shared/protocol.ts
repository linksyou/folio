import type { TranslationContext } from "./translation-context.js";
/** Wire types shared by the extension and the local host. No credentials in replies. */
import type { TargetLanguage, DisplayMode } from "./languages.js";
export const HOST_NAME = "org.folio.host";
/** Version 3 adds a language-only update that cannot overwrite other preferences. */
export const PROTOCOL_VERSION = 3;
/** Bump when translation instructions or placeholder semantics change. */
export const TRANSLATION_PROMPT_VERSION = "23";
export type TranslationKind = "document" | "subtitle";
export const MAX_BATCH_CHARACTERS = 4_000;
export const MAX_BATCH_BLOCKS = 5;

export interface TextBlock {
  id: string;
  text: string;
  /** () wrappers, . fixed literals, cc… independent code names, mm… independent formulas. No attributes. */
  layout?: string;
}

export interface Translation {
  id: string;
  text: string;
}

export type TranslationPriority = "visible" | "prefetch" | "background";

export interface Profile {
  id: string;
  label: string;
  email?: string;
}

export interface AuthStatus {
  state: "signed_out" | "signed_in" | "needs_login";
  profile?: Profile;
  profiles: Profile[];
  planEnabled: boolean;
}

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export type ReasoningChoice = "auto" | ReasoningEffort;

export interface PublicSettings {
  parallelism?: number;
  glossary?: string;
  targetLanguage?: TargetLanguage;
  displayMode?: DisplayMode;
  provider: "chatgpt" | "custom";
  chatgptModel: string;
  customBaseUrl: string;
  customModel: string;
  chatgptReasoningEffort?: ReasoningChoice;
  customReasoningEffort?: ReasoningChoice;
  hasApiKey: boolean;
}

export interface SaveSettings {
  /** Rebase a preference-only form on the current connection while holding the file lock. */
  keepConnection?: true;
  /** Last rendered glossary. Compared inside the settings update, never persisted. */
  glossaryBase?: string;
  /** Zero restores automatic selection. */
  parallelism?: number;
  glossary?: string;
  targetLanguage?: TargetLanguage;
  displayMode?: DisplayMode;
  provider: "chatgpt" | "custom";
  chatgptModel: string;
  customBaseUrl: string;
  customModel: string;
  chatgptReasoningEffort?: ReasoningChoice;
  customReasoningEffort?: ReasoningChoice;
  /** Omitted means keep the saved key. An empty string explicitly removes it. */
  apiKey?: string;
}

export type Capability = "stream-window" | "adaptive-queue" | "language" | "context" | "model" | "inline-math" | "glossary-base";
export interface LocalRoute {
  active: boolean;
  port: number;
  model: string;
  access: boolean;
}

export interface HostStatus {
  /** A browser-owned, keyless loopback connection. Missing on the native wire. */
  direct?: boolean;
  needsLocalAccess?: boolean;
  capabilities?: Capability[];
  protocolVersion: number;
  settings: PublicSettings;
  settingsRevision: string;
  /** For completed translations only. Never authorizes ongoing requests. */
  cacheRevision?: string;
  auth: AuthStatus;
}

/** Transport readiness only; does not validate credentials or call a model. */
export interface ConnectionPreparation {
  ready: boolean;
}

export interface Model {
  id: string;
  name: string;
  reasoningEfforts?: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
}

export type HostCommand =
  | { type: "status" }
  | { type: "diagnostics.get" }
  | { type: "settings.save"; settings: SaveSettings }
  | { type: "settings.model"; provider: "custom" | "chatgpt"; model: string; revision: string }
  | { type: "settings.language"; targetLanguage: TargetLanguage }
  | { type: "auth.login"; newAccount?: boolean }
  | { type: "auth.cancel" }
  | { type: "auth.logout" }
  | { type: "auth.select"; profileId: string }
  | { type: "models.list" }
  | { type: "connection.prepare" }
  | { type: "connection.test" }
  | { type: "translate"; context?: TranslationContext; jobId: string; batchId?: string; settingsRevision: string; blocks: TextBlock[]; priority?: TranslationPriority; kind?: TranslationKind }
  | { type: "translate.cancel"; jobId: string }
  | { type: "translate.cancelBatch"; jobId: string; batchId: string };

export interface PublicError {
  code: string;
  message: string;
}

export type Result<T> = { ok: true; result: T } | { ok: false; error: PublicError };
export interface NativeRequest {
  id: string;
  command: HostCommand;
}
export type NativeReply = Result<unknown> & { id: string };
/** Cumulative provisional text; the final NativeReply still decides success. */
export interface NativeProgress {
  id: string;
  event: "translation.progress";
  translations: Translation[];
}
export type NativeMessage = NativeReply | NativeProgress;

export type PageAction = "start" | "retry" | "retranslate" | "polish" | "stop" | "restore" | "status";
export interface PageState {
  /** Language used for the current results, even if preferences change later. */
  targetLanguage?: TargetLanguage;
  /** Source already matches the target; no model output was generated. */
  skipped?: number;
  status: "idle" | "running" | "watching" | "paused" | "completed" | "partial" | "failed" | "stopped" | "error";
  /** Safe, allowlisted explanation; never provider response text or credentials. */
  error?: PublicError;
  /** Whether newly discovered content will still be translated. */
  continuing?: boolean;
  total: number;
  completed: number;
  failed: number;
  message: string;
}

export interface PageSchedule {
  workers?: number;
  useContext?: boolean;
  individual?: boolean;
  staged?: boolean;
}

export interface PageCommand extends PageSchedule {
  selector?: string;
  displayMode?: DisplayMode;
  targetLanguage?: TargetLanguage;
  clickedAtEpochMs?: number;
  type: "page.command";
  action: PageAction;
  jobId?: string;
  settingsRevision?: string;
}

export interface PageProgress {
  type: "translate.progress";
  jobId: string;
  batchId: string;
  translations: Translation[];
}

export interface CaptionFile {
  format: "srt" | "vtt";
  text: string;
  tabId: number;
  url: string;
}

export interface VideoStatus {
  track?: "transcript" | "youtube" | "bilibili" | "file" | "native" | "live";
  encountered?: number;
  missed?: number;
  canOpenTranscript?: boolean;
  canChooseSource?: boolean;
  cueCount?: number;
  hasVideo?: boolean;
  state: "off" | "waiting" | "active" | "error";
  message?: string;
  shown?: number;
  readyOnTime?: number;
  firstMs?: number;
}

export interface TermDraft { source:string; target:string }

export type ExtensionRequest =
  | { type: "reader.status" }
  | { type: "video.action"; action: "start" | "stop" | "status" | "transcript" | "source" | "detach" }
  | { type: "video.action"; action: "attach"; file: CaptionFile }
  | { type: "cache.status" }
  | { type: "cache.set"; enabled: boolean }
  | { type: "cache.clear"; origin?: string }
  | { type: "site.status" }
  | { type: "site.list" }
  | { type: "site.reset"; origin: string }
  | { type: "site.update"; origin: string; mode?: "manual" | "auto" | "never"; selector?: string; quick?: boolean }
  | { type: "site.set"; origin: string; enabled: boolean }
  | { type: "page.ready"; restored?: boolean }
  | { type: "page.navigate"; url: string; navigationId: number }
  | { type: "diagnostics.get" }
  | { type: "host.request"; command: HostCommand; direct?: boolean }
  | { type: "local.status" }
  | { type: "local.change"; active: false }
  | { type: "local.change"; active: true; port: number; model: string; acquired: boolean }
  | { type: "page.action"; action: PageAction; clickedAtEpochMs?: number }
  /** Content controls can only operate their own top-level document. */
  | { type: "page.control"; action: PageAction; clickedAtEpochMs?: number }
  | { type: "page.openSettings"; term?: TermDraft }
  | { type: "term.take"; ticket:string }
  | { type: "translate.batch"; lookupOnly?: boolean; contexts?: TranslationContext[]; jobId: string; batchId?: string; settingsRevision: string; blocks: TextBlock[]; priority?: TranslationPriority; anchorFragment?: boolean }
  | { type: "translate.cancel"; jobId: string }
  | { type: "translate.cancelBatch"; jobId: string; batchId: string };
