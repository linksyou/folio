import { LANGUAGES } from "../shared/languages.js";
import { summarizePerformance, type PerformanceTrace, type Metric } from "../shared/performance-report.js";
import { DISPLAY_STORAGE_KEY, resolveDisplayMode, saveDisplayMode } from "./display-settings.js";
import type { ConnectionPreparation, ExtensionRequest, HostStatus, PageAction, PageState, VideoStatus, Result } from "../shared/protocol.js";
import type { SiteStatus } from "./site-rules.js";
import { pageError, pageFeedback } from "../shared/page-feedback.js";

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element: ${id}`);
  return element as T;
}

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
const retranslateButton = required<HTMLButtonElement>("retranslate");
const autoTranslate = required<HTMLInputElement>("auto-translate");
const siteSummary = required<HTMLParagraphElement>("site-summary");
const siteHelp = required<HTMLParagraphElement>("site-help");
const bilingual = required<HTMLInputElement>("bilingual");
const captions = required<HTMLInputElement>("captions");
const videoInfo = required<HTMLParagraphElement>("video-info");
const more = required<HTMLDetailsElement>("more");
const metrics = required<HTMLParagraphElement>("metrics");
let currentSite: SiteStatus | undefined;
let sitePending = false;
let hostRevision = 0;
let preparationExpiry: ReturnType<typeof setTimeout> | undefined;
let currentPageState: PageState | undefined;
let pageRevision = 0;
let pollPending = false;
let actionPending = false;
const errors = { page: "", host: "", status: "", site: "", mode: "", reader: "" };

function chineseError(error: { code: string; message: string }): string {
  return pageError(error).message;
}

// Polling should not make screen readers announce an unchanged status.
function announce(node: HTMLElement, message: string) {
  if (node.textContent !== message) node.textContent = message;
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

async function send<T>(request: ExtensionRequest): Promise<Result<T>> {
  try {
    return (await chrome.runtime.sendMessage(request)) as Result<T>;
  } catch {
    return { ok: false, error: { code: "EXTENSION_ERROR", message: "扩展连接中断，请重试。" } };
  }
}

function renderPage(state: PageState): void {
  const previous = currentPageState;
  currentPageState = state;
  const feedback = pageFeedback(state);
  statusMessage.hidden = !feedback.problem && (feedback.working || state.status === "idle" || !!state.completed);
  announce(statusMessage, feedback.message);
  statusMessage.classList.toggle("problem", feedback.problem);
  announce(progressText, feedback.progress);
  const ratio = state.total ? Math.round(((state.completed + (state.skipped ?? 0)) / state.total) * 100) : 0;
  progressBar.style.width = `${ratio}%`;
  progressText.hidden = !state.total || (feedback.problem && !feedback.working && state.completed > 0);
  progressBar.parentElement!.hidden = !feedback.working || !state.total;
  stopButton.parentElement!.hidden = !feedback.stoppable && state.total === 0 && !feedback.settings;
  stopButton.hidden = !feedback.stoppable || feedback.primary === "stop";
  stopButton.disabled = actionPending;
  stopButton.textContent = "停止持续翻译";
  retryButton.hidden = !feedback.settings || feedback.working;
  retryButton.textContent = feedback.retryLabel;
  retryButton.disabled = feedback.working || actionPending;
  restoreButton.disabled = state.total === 0 || actionPending;
  restoreButton.hidden = feedback.primary === "restore" || state.total === 0;
  startButton.disabled = actionPending || currentSite?.supported === false;
  announce(startButton, currentSite?.supported === false ? "请打开普通网页" : feedback.label);
  retranslateButton.disabled = feedback.working || actionPending;
  retranslateButton.parentElement!.hidden = state.total === 0;
  if (more.open && (state.status === "running" || previous?.status !== state.status ||
    previous?.completed !== state.completed || previous?.failed !== state.failed)) void showMetrics();
}

async function pageAction(action: PageAction, userInitiated = true): Promise<void> {
  if (userInitiated && actionPending) return;
  if (!userInitiated && (pollPending || actionPending)) return;
  const revision = userInitiated ? ++pageRevision : pageRevision;
  if (userInitiated) {
    actionPending = true;
    if (currentPageState) renderPage(currentPageState);
  } else pollPending = true;
  const errorSource = userInitiated ? "page" : "status";
  if (userInitiated) setError("page");
  try {
    const response = await send<PageState>({ type: "page.action", action,
      ...(userInitiated && ["start", "retry", "retranslate"].includes(action) ? { clickedAtEpochMs: Date.now() } : {}),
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
  const revision = ++hostRevision;
  clearTimeout(preparationExpiry);
  connectionPreparation.hidden = true;
  const response = await send<HostStatus>({ type: "host.request", command: { type: "status" } });
  if (revision !== hostRevision) return;
  await loadMode(response.ok ? response.result.settings.displayMode : undefined);
  if (revision !== hostRevision) return;
  if (!response.ok) {
    connectionSummary.textContent = "本地连接不可用";
    usageRow.hidden = true;
    setError("host", chineseError(response.error));
    return;
  }
  setError("host");
  const { settings, auth } = response.result;
  required("target-language").textContent = LANGUAGES[settings.targetLanguage ?? "zh-CN"].label;
  if (settings.provider === "custom") {
    connectionSummary.textContent = `自定义 API · ${settings.customModel || "未选择模型"}`;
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

function renderSite(site: SiteStatus): void {
  currentSite = site;
  if (!site.supported) {
    setError("status");
    captions.disabled = startButton.disabled = true;
    startButton.textContent = "请打开普通网页";
  } else if (currentPageState) renderPage(currentPageState);
  autoTranslate.checked = site.enabled;
  autoTranslate.disabled = sitePending || !site.supported;
  siteSummary.textContent = site.origin ?? "当前页面不可用";
  siteHelp.textContent = !site.supported
    ? "仅支持 HTTP/HTTPS 网页。"
    : site.enabled
      ? "打开新页或刷新时自动翻译。关闭开关会撤销权限。"
      : site.permission
        ? "自动翻译已关闭。Chrome 仍允许访问，可在扩展详情中撤销。"
        : "授权后新页与刷新自动翻译，关闭即撤销权限。";
}

async function loadSite(): Promise<void> {
  const response = await send<SiteStatus>({ type: "site.status" });
  if (!response.ok) { setError("site", chineseError(response.error)); return; }
  setError("site");
  renderSite(response.result);
}

autoTranslate.addEventListener("change", () => {
  const site = currentSite;
  if (!site?.origin || !site.pattern || sitePending) return;
  const enabled = autoTranslate.checked;
  sitePending = true;
  autoTranslate.disabled = true;
  setError("site");
  // Request directly in the user gesture, before any background round trip.
  const permission = enabled ? chrome.permissions.request({ origins: [site.pattern] }) : Promise.resolve(true);
  void permission.then(async (granted) => {
    if (!granted) {
      setError("site", "未获得此网站访问权限，自动翻译保持关闭。仍可手动翻译当前页。");
      renderSite(site);
      return;
    }
    const response = await send<SiteStatus>({ type: "site.set", origin: site.origin!, enabled });
    if (!response.ok) {
      setError("site", chineseError(response.error));
      const latest = await send<SiteStatus>({ type: "site.status" });
      renderSite(latest.ok ? latest.result : site);
      return;
    }
    renderSite(response.result);
    await pageAction(enabled ? "start" : "status", enabled);
  }).catch(() => {
    setError("site", "无法更新网站访问权限，请重新打开扩展后重试。");
    renderSite(site);
  }).finally(() => {
    sitePending = false;
    if (currentSite) renderSite(currentSite);
  });
});

startButton.addEventListener("click", () => {
  const action = currentPageState ? pageFeedback(currentPageState).primary : "start";
  if (action === "settings") void chrome.runtime.openOptionsPage();
  else void pageAction(action);
});
retranslateButton.addEventListener("click", () => void pageAction("retranslate"));
stopButton.addEventListener("click", () => void pageAction("stop"));
retryButton.addEventListener("click", () => void pageAction("retry"));
restoreButton.addEventListener("click", () => void pageAction("restore"));
required<HTMLButtonElement>("open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
required<HTMLButtonElement>("export-diagnostics").addEventListener("click", () => {
  void send<unknown>({ type: "diagnostics.get" }).then((response) => {
    if (!response.ok) { setError("host", chineseError(response.error)); return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(response.result, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "folio-performance.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
});

let modeRevision = 0;
async function loadMode(legacy?: unknown) {
  const rev = ++modeRevision;
  const mode = await resolveDisplayMode(legacy);
  if (rev !== modeRevision) return;
  bilingual.checked = mode === "bilingual";
  bilingual.disabled = false;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && DISPLAY_STORAGE_KEY in changes) void loadMode();
});
bilingual.onchange = async () => {
  bilingual.disabled = true;
  ++modeRevision;
  setError("mode");
  try { await saveDisplayMode(bilingual.checked ? "bilingual" : "translation-only"); }
  catch { setError("mode", "未能保存显示方式，请重试。"); }
  finally { await loadMode(); }
};

const openReader = required<HTMLButtonElement>("open-reader");
openReader.onclick = async () => {
  openReader.disabled = true;
  setError("reader");
  try { await chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") }); }
  catch { setError("reader", "文件页面未能打开，请重试。"); }
  finally { openReader.disabled = false; }
};

let videoRevision = 0;
let videoPending = false;
async function videoAction(action: "start" | "stop" | "status") {
  if (action === "status" && (videoPending || currentSite?.supported === false)) return;
  const rev = ++videoRevision;
  if (action !== "status") videoPending = captions.disabled = true;
  const result = await send<VideoStatus>({ type: "video.action", action });
  if (rev !== videoRevision) return;
  videoPending = false;
  captions.disabled = currentSite?.supported === false;
  const video = result.ok ? result.result : undefined;
  captions.checked = video?.state === "waiting" || video?.state === "active";
  let message = (!result.ok && action !== "status" ? chineseError(result.error) : video?.message) ?? "";
  if (video?.shown && video.firstMs !== undefined) {
    message += ` · 首条 ${video.firstMs} 毫秒 · ${video.readyOnTime ?? 0} / ${video.shown} 条已提前译好`;
  }
  announce(videoInfo, message);
  videoInfo.hidden = !message;
}
captions.onchange = () => void videoAction(captions.checked ? "start" : "stop");

function duration(value: Metric) {
  if (value.ms === null) return value.status === "censored" ? "已中断" : "未记录";
  return value.ms < 1000 ? `${Math.round(value.ms)} ms` : `${(value.ms / 1000).toFixed(2)} s`;
}
let metricsRevision = 0;
async function showMetrics() {
  if (!more.open) return;
  const revision = ++metricsRevision;
  try {
    const reply = await send<PerformanceTrace>({ type: "diagnostics.get" });
    if (revision !== metricsRevision || !more.open) return;
    const jobId = reply.ok && reply.result.page?.findLast(e => e.stage === "session.start")?.jobId;
    if (!reply.ok || !jobId) { metrics.hidden = true; return; }
    const report = summarizePerformance(reply.result, { jobId });
    const { clickToFirstVisible, clickToFirstScreen, firstScreen } = report.metrics;
    const initial = report.reading.find(cohort => !cohort.fromScroll);
    const first = clickToFirstVisible.ms !== null
      ? `点击到首段 ${duration(clickToFirstVisible)} · 到首屏 ${duration(clickToFirstScreen)}`
      : `首段 ${initial ? duration(initial.firstVisible) : "未记录"} · 首屏完成 ${duration(firstScreen)}`;
    const count = report.coverage.totalRequests;
    announce(metrics, first + (count === null ? "" : ` · ${count} 次请求`));
    metrics.hidden = false;
  } catch { if (revision === metricsRevision) metrics.hidden = true; }
}
more.ontoggle = () => {
  void showMetrics();
  if (more.open) requestAnimationFrame(() => more.scrollIntoView({ block: "nearest" }));
};

void Promise.all([pageAction("status", false), loadHost(), loadSite(), videoAction("status")]);
const poll = window.setInterval(() => {
  void pageAction("status", false);
  if (captions.checked) void videoAction("status");
}, 750);
window.addEventListener("focus", () => { void Promise.all([loadHost(), loadSite(), videoAction("status")]); });
window.addEventListener("unload", () => { window.clearInterval(poll); clearTimeout(preparationExpiry); });
