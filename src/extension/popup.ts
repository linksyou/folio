import { required, announce, send } from "./ui.js";
import { popupVideo } from "./popup-video.js";
import { diagnosticsPanel } from "./popup-diagnostics.js";
import { modelChoice } from "./popup-model.js";
import { siteControls } from "./popup-site.js";
import { popupDisplay } from "./popup-display.js";
import { LANGUAGES, isTargetLanguage, type TargetLanguage } from "../shared/languages.js";
import type { ConnectionPreparation, HostStatus, PageAction, PageState } from "../shared/protocol.js";
import type { SiteStatus } from "./site-rules.js";
import { popupFeed } from "./page-feed.js";
import { pageError, pageFeedback } from "../shared/page-feedback.js";

const connectionSummary = required<HTMLParagraphElement>("connection-summary");
const connectionPreparation = required<HTMLParagraphElement>("connection-preparation");
const statusMessage = required<HTMLParagraphElement>("status-message");
const progressText = required<HTMLParagraphElement>("progress-text");
const progressBar = required<HTMLSpanElement>("progress-bar");
const errorBox = required<HTMLParagraphElement>("error");
const usageRow = required<HTMLParagraphElement>("usage-row");
const startButton = required<HTMLButtonElement>("start");
const stopButton = required<HTMLButtonElement>("stop");
const retryButton = required<HTMLButtonElement>("retry");
const restoreButton = required<HTMLButtonElement>("restore");
const polishButton = required<HTMLButtonElement>("polish");
const retranslateButton = required<HTMLButtonElement>("retranslate");
const language = required<HTMLSelectElement>("target-language");
const languageNotice = required<HTMLParagraphElement>("language-notice");
for (const [value, { label }] of Object.entries(LANGUAGES)) language.add(new Option(label, value));
let savedLanguage: TargetLanguage | undefined;
let changingLanguage = false;
let currentSite: SiteStatus | undefined;
const video = popupVideo(() => currentSite, syncLanguageControl, chineseError);

let hostRevision = 0;
let preparationExpiry: ReturnType<typeof setTimeout> | undefined;
let currentPageState: PageState | undefined;
let pageRevision = 0;
let pollPending = false;
let actionPending = false;
const errors = { language: "", page: "", host: "", status: "", site: "", mode: "", reader: "" };

function chineseError(error: { code: string; message: string }): string {
  return pageError(error).message;
}

function renderErrors(): void {
  const messages = [...new Set(Object.values(errors).filter(Boolean))];
  errorBox.hidden = messages.length === 0;
  announce(errorBox, messages.join(" "));
}

function setError(source: keyof typeof errors, message = ""): void {
  errors[source] = message;
  renderErrors();
}

const display = popupDisplay(message => setError("mode",message));
const diagnostics = diagnosticsPanel(message => setError("host", message));
const model = modelChoice(() => void loadHost());
const sites = siteControls(site => {
  currentSite = site;
  if (!site.supported) setError("status");
  video.available();
  if (currentPageState) renderPage(currentPageState);
  else if (!site.supported || site.blocked) {
    startButton.disabled = true;
    startButton.classList.toggle("long", !site.blocked);
    startButton.textContent = site.blocked ? "本站已停用" : "请打开普通网页";
  }
}, message => setError("site", message), action => pageAction(action, action === "start"));

let feedSequence = 0;
const feed = popupFeed(state => {
  feedSequence++;
  setError("status");
  if (!state.error) setError("page");
  renderPage(state);
});

function languageChanged(state?: PageState) {
  return !!(savedLanguage && state?.targetLanguage && state.targetLanguage !== savedLanguage && state.total
    && state.status !== "running");
}

let languageShortcut = false;
let direct = false;
function syncLanguageControl() {
  model.busy(changingLanguage || actionPending || currentPageState?.status === "running" || video.toggle.checked);
  language.disabled = !languageShortcut || !savedLanguage || changingLanguage || actionPending || currentPageState?.status === "running" || video.toggle.checked;
}

language.addEventListener("change", async () => {
  if (!languageShortcut || !savedLanguage || !isTargetLanguage(language.value) || changingLanguage || language.value === savedLanguage) return;
  const targetLanguage = language.value;
  changingLanguage = true;
  hostRevision++;
  syncLanguageControl();
  startButton.disabled = true;
  setError("language");
  const response = await send<HostStatus>({ type: "host.request", direct, command: { type: "settings.language", targetLanguage } });
  if (response.ok) savedLanguage = response.result.settings.targetLanguage ?? "zh-CN";
  else setError("language", "未能切换语言。" + chineseError(response.error));
  language.value = savedLanguage;
  changingLanguage = false;
  syncLanguageControl();
  if (currentPageState) renderPage(currentPageState);
  else startButton.disabled = currentSite?.supported === false;
});

function renderPage(state: PageState): void {
  const previous = currentPageState;
  currentPageState = state;
  const feedback = pageFeedback(state);
  const changed = languageChanged(state);
  syncLanguageControl();
  languageNotice.hidden = !changed;
  if (changed) announce(languageNotice, "当前译文 · " + LANGUAGES[state.targetLanguage!].label);
  statusMessage.hidden = !feedback.problem && (feedback.working || state.status === "idle" || !!state.completed);
  const reason = state.error && !feedback.working ? pageError(state.error).message : feedback.message;
  announce(statusMessage, reason === errors.page || reason === errors.host ? "" : reason);
  statusMessage.classList.toggle("problem", feedback.problem);
  const translatable = Math.max(state.completed, state.total - (state.skipped ?? 0));
  announce(progressText, `${state.completed} / ${translatable}`);
  const ratio = state.total ? Math.round(((state.completed + (state.skipped ?? 0)) / state.total) * 100) : 0;
  progressBar.style.transform = `scaleX(${ratio / 100})`;
  progressText.hidden = changed || !translatable || !feedback.working && (feedback.problem || !feedback.remaining);
  progressBar.parentElement!.hidden = !feedback.working || !state.total;
  retryButton.parentElement!.hidden = state.total === 0 && !feedback.settings;
  stopButton.hidden = !feedback.stoppable || feedback.primary === "stop";
  stopButton.disabled = actionPending;
  retryButton.hidden = !feedback.settings || feedback.working;
  retryButton.textContent = feedback.retryLabel;
  retryButton.disabled = feedback.working || actionPending;
  announce(restoreButton, feedback.problem && !feedback.working && !state.completed ? "取消" : "恢复原文");
  restoreButton.disabled = state.total === 0 || actionPending;
  restoreButton.hidden = (!changed && feedback.primary === "restore") || state.total === 0;
  startButton.disabled = changingLanguage || actionPending || currentSite?.supported === false || !!currentSite?.blocked;
  startButton.dataset.action = changed ? "start" : feedback.primary;
  const label = changed ? "重新翻译" : feedback.label;
  const action = currentSite?.supported === false ? "请打开普通网页" : currentSite?.blocked ? "本站已停用" : label;
  startButton.classList.toggle("long", action.length > 6);
  announce(startButton, action);
  polishButton.disabled = retranslateButton.disabled = feedback.working || actionPending || !!currentSite?.blocked;
  retranslateButton.parentElement!.hidden = state.total === 0;
  if (previous?.status !== state.status ||
    previous?.completed !== state.completed || previous?.failed !== state.failed) diagnostics.refresh(state.status === "running");
}

async function pageAction(action: PageAction, userInitiated = true): Promise<void> {
  if (userInitiated && actionPending) return;
  if (!userInitiated && (pollPending || actionPending)) return;
  const revision = userInitiated ? ++pageRevision : pageRevision;
  const initialFeed = feedSequence;
  if (userInitiated) {
    actionPending = true;
    if (currentPageState) renderPage(currentPageState);
  } else pollPending = true;
  const errorSource = userInitiated ? "page" : "status";
  if (userInitiated) setError("page");
  try {
    const response = await send<PageState>({ type: "page.action", action,
      ...(userInitiated && ["start", "retry", "retranslate", "polish"].includes(action) ? { clickedAtEpochMs: Date.now() } : {}),
    });
    if (revision !== pageRevision) return;
    if (!response.ok) {
      if (response.error.code === "PAGE_UNAVAILABLE" && currentSite?.supported === false) return;
      setError(errorSource, chineseError(response.error));
      if (userInitiated && response.error.code !== "CANCELLED") {
        renderPage({ ...(currentPageState ?? { total: 0, completed: 0, failed: 0, message: "" }),
          status: "paused", continuing: false, error: pageError(response.error) });
      }
      return;
    }
    setError(errorSource);
    if (response.result.status !== "idle") void feed.follow();
    if (initialFeed !== feedSequence) return;
    if (!response.result.error) setError("page");
    renderPage(response.result);
  } finally {
    if (userInitiated) {
      actionPending = false;
      if (currentPageState) renderPage(currentPageState);
    } else pollPending = false;
  }
}

async function loadHost(): Promise<void> {
  if (changingLanguage) return;
  const revision = ++hostRevision;
  clearTimeout(preparationExpiry);
  connectionPreparation.hidden = true;
  const response = await send<HostStatus>({ type: "host.request", command: { type: "status" } });
  if (revision !== hostRevision) return;
  if (response.ok) void display.sync(response.result.settings.displayMode);
  if (!response.ok) {
    polishButton.hidden = true;
    model.render();
    savedLanguage = undefined;
    syncLanguageControl();
    connectionSummary.textContent = "本地连接不可用";
    usageRow.hidden = true;
    setError("host", chineseError(response.error));
    return;
  }
  setError("host", response.result.needsLocalAccess ? "请在设置中重新授权本机直连" : "");
  polishButton.hidden = !response.result.capabilities?.includes("context");
  model.render(response.result);
  direct = !!response.result.direct;
  languageShortcut = response.result.protocolVersion >= 3;
  language.title = languageShortcut ? "目标语言" : "请在设置中切换语言";
  const { settings, auth } = response.result;
  savedLanguage = settings.targetLanguage ?? "zh-CN";
  language.value = savedLanguage;
  syncLanguageControl();
  if (currentPageState) renderPage(currentPageState);
  if (settings.provider === "custom") {
    connectionSummary.textContent = `${direct ? "本机直连" : "自定义 API"} · ${settings.customModel || "未选择模型"}`;
  } else {
    const account = auth.profile?.label ?? "未登录";
    connectionSummary.textContent = `ChatGPT · ${account} · ${settings.chatgptModel || "未选择模型"}`;
  }
  usageRow.hidden = !(
    settings.provider === "chatgpt" && auth.state === "signed_in" && auth.planEnabled
  );
  const configured = settings.provider === "custom"
    ? Boolean(settings.customBaseUrl && settings.customModel)
    : Boolean(settings.chatgptModel && auth.state === "signed_in" && auth.planEnabled);
  if (configured) void prepareConnection(revision);
}

async function prepareConnection(revision: number): Promise<void> {
  connectionPreparation.hidden = false;
  connectionPreparation.textContent = "正在准备连接…";
  const response = await send<ConnectionPreparation>({
    type: "host.request", command: { type: "connection.prepare" },
  });
  if (revision !== hostRevision) return;
  connectionPreparation.textContent = response.ok && response.result.ready
    ? "连接已就绪"
    : "点击翻译时连接";
  if (response.ok && response.result.ready) {
    preparationExpiry = setTimeout(() => { connectionPreparation.textContent = "翻译时自动重连"; }, 55_000);
  }
}

startButton.addEventListener("click", () => {
  const action = currentPageState && !languageChanged(currentPageState) ? pageFeedback(currentPageState).primary : "start";
  if (action === "settings") void chrome.runtime.openOptionsPage();
  else void pageAction(action);
});
polishButton.onclick = () => void pageAction("polish");
retranslateButton.addEventListener("click", () => void pageAction("retranslate"));
stopButton.addEventListener("click", () => void pageAction("stop"));
retryButton.addEventListener("click", () => void pageAction("retry"));
restoreButton.addEventListener("click", () => void pageAction("restore"));
required<HTMLButtonElement>("open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
const openReader = required<HTMLButtonElement>("open-reader");
openReader.onclick = async () => {
  openReader.disabled = true;
  setError("reader");
  try { await chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") }); }
  catch { setError("reader", "文件页面未能打开，请重试。"); }
  finally { openReader.disabled = false; }
};

void Promise.all([pageAction("status", false), loadHost(), sites.load(), video.status()]);
const poll = window.setInterval(() => {
  if (!feed.connected && currentSite?.supported !== false) void pageAction("status", false);
  if (video.toggle.checked) void video.status();
}, 750);
window.addEventListener("focus", () => { void Promise.all([loadHost(), sites.load(), video.status()]); });
window.addEventListener("pagehide", () => { feed.close(); window.clearInterval(poll); clearTimeout(preparationExpiry); });
