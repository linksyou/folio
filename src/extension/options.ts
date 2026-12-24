import { changedEndpoint, syncModelFields, watchEndpoint } from "./options-sync.js";
import { setHostState, showError, showNotice } from "./options-notices.js";
import { required } from "./ui.js";
import { connectionLock } from "./options-lock.js";
import { initializeAccount } from "./options-account.js";
import { modelCatalog, setReasoningOptions } from "./options-models.js";
import { localOptions } from "./options-local.js";
import { host, renderedRoute, chineseError } from "./options-api.js";
import { saveWithTerms } from "./options-glossary.js";
import { glossaryEditor } from "./glossary-editor.js";
import { initializeSiteList } from "./options-sites.js";
import { initializeCaptionOptions } from "./options-captions.js";
import { initializeNavigation, watchDraft } from "./options-nav.js";
import { renderShortcuts } from "./shortcuts.js";
import type {
  HostStatus,
  SaveSettings,
} from "../shared/protocol.js";
import {
  REASONING_CHOICES,
  normalizeReasoningChoice,
} from "../shared/reasoning.js";
import { LANGUAGES, isTargetLanguage } from "../shared/languages.js";
import { initializeTranslationStyle } from "./options-style.js";
import { initializeDisplaySettings } from "./options-display.js";
import { initializeTranslationCache } from "./options-cache.js";
import { initializeFloatingSettings } from "./floating-settings.js";

const targetLanguage = required<HTMLSelectElement>("target-language");
const terms = glossaryEditor();
const parallelism = required<HTMLSelectElement>("parallelism");
const displaySettings = initializeDisplaySettings();
initializeFloatingSettings();
for (const [value, language] of Object.entries(LANGUAGES)) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = language.label;
  targetLanguage.append(option);
}
const hostHelp = required<HTMLDivElement>("host-help");
const hostControls = required<HTMLFieldSetElement>("host-controls");
const retryHostButton = required<HTMLButtonElement>("retry-host");
const catalog = modelCatalog(() => currentStatus, () => lock.busy, handleHostFailure);
const { select:modelSelect, strength:chatgptReasoningSelect, refreshButton:refreshModelsButton,
  status:modelStatus, refresh:refreshModels } = catalog;
const customReasoningSelect = required<HTMLSelectElement>("custom-reasoning");
const baseUrlInput = required<HTMLInputElement>("custom-base-url");
const apiKeyInput = required<HTMLInputElement>("api-key");
const customModelInput = required<HTMLInputElement>("custom-model");
const keySummary = required<HTMLSpanElement>("key-summary");
const cancelLoginButton = required<HTMLButtonElement>("cancel-login");
const testButton = required<HTMLButtonElement>("test");
const endpointPreview = required<HTMLElement>("custom-endpoint");

const navigate = initializeNavigation(hostControls);
const draft = watchDraft(hostControls, () => clearSavedKey, () => {
  if (!currentStatus || lock.busy) return;
  const refresh = endpointChanged;
  render(currentStatus);
  showError();
  showNotice();
  if (refresh) void refreshStatus();
  else void syncLatest();
});

let currentStatus: HostStatus | undefined;
let clearSavedKey = false;
let endpointChanged = false;
let retryPending = false;
const lock = connectionLock(hostControls, cancelLoginButton, syncControlAvailability);
const account = initializeAccount({
  lock, cancelLoginButton, status: () => currentStatus, showError, showNotice, handleHostFailure,
  async accept(status) {
    // Switching account is independent of unsaved connection and terminology edits.
    currentStatus = status;
    account.present(status);
    catalog.render(status);
    await refreshModels();
  },
});

function syncControlAvailability(): void {
  if (!currentStatus || lock.busy) return;
  const signedIn = currentStatus.auth.state === "signed_in";
  const canUsePlan = signedIn && currentStatus.auth.planEnabled;
  account.enable(currentStatus);
  refreshModelsButton.disabled = !canUsePlan;
  modelSelect.disabled = !canUsePlan;
  chatgptReasoningSelect.disabled = !canUsePlan;
}

function setSingleOption(select: HTMLSelectElement, label: string): void {
  select.replaceChildren(new Option(label, ""));
}

function setDisconnected(message: string, showInstallHelp = true): void {
  currentStatus = undefined;
  document.body.classList.remove("direct");
  endpointChanged = false;
  renderedRoute(false);
  catalog.disconnect();
  showNotice();
  account.offline();
  hostControls.disabled = true;
  hostHelp.hidden = !showInstallHelp;
  setHostState("offline", "本地程序未连接");
  setSingleOption(modelSelect, "等待本地程序");
  setReasoningOptions(chatgptReasoningSelect, ["auto"], "auto");
  modelStatus.textContent = "连接本地辅助程序后读取模型。";
  showError(message);
}

function handleHostFailure(error: { code: string; message: string }): void {
  const message = chineseError(error);
  if (error.code === "HOST_UNAVAILABLE" || error.code === "HOST_OUTDATED") setDisconnected(message);
  else showError(message);
}

function updateEndpointPreview(): void {
  const base = baseUrlInput.value.trim().replace(/\/+$/, "");
  endpointPreview.textContent = base ? `${base}/chat/completions` : "请先填写基础地址";
}

function render(status: HostStatus): void {
  currentStatus = status;
  renderedRoute(!!status.direct);
  endpointChanged = false;
  document.body.classList.toggle("direct", !!status.direct);
  baseUrlInput.readOnly = !!status.direct;
  targetLanguage.value = status.settings.targetLanguage ?? "zh-CN";
  terms.load(status.settings.glossary ?? "");
  parallelism.value = String(status.settings.parallelism ?? 0);
  required("throughput").hidden = !status.capabilities?.includes("adaptive-queue");
  displaySettings.migrateLegacy(status.settings.displayMode);
  hostControls.disabled = false;
  hostHelp.hidden = true;
  if (status.needsLocalAccess) setHostState("offline", "重新授权");
  else setHostState("connected", status.direct ? "本机直连" : "本机已连接");

  const provider = document.querySelector<HTMLInputElement>(`input[name='provider'][value='${status.settings.provider}']`);
  if (provider) provider.checked = true;
  required<HTMLElement>("chatgpt-section").hidden = status.settings.provider !== "chatgpt";
  required<HTMLElement>("custom-section").hidden = status.settings.provider !== "custom";

  baseUrlInput.value = status.settings.customBaseUrl;
  customModelInput.value = status.settings.customModel;
  setReasoningOptions(customReasoningSelect, REASONING_CHOICES, status.settings.customReasoningEffort);
  updateEndpointPreview();
  catalog.render(status);
  clearSavedKey = false;
  apiKeyInput.value = "";
  apiKeyInput.placeholder = status.settings.hasApiKey ? "已保存" : "可选";
  required("clear-key").hidden = !status.settings.hasApiKey;
  keySummary.textContent = status.settings.hasApiKey ? "已保存 Key" : "未保存 Key";
  syncControlAvailability();
  draft.reset();
  account.present(status);
}

async function refreshStatus(): Promise<boolean> {
  showError();
  hostHelp.hidden = true;
  setHostState("pending", "正在连接");
  const response = await host<HostStatus>({ type: "status" });
  if (!response.ok) {
    const missing = response.error.code === "HOST_UNAVAILABLE";
    const reason = missing ? (retryPending ? "仍未检测到辅助程序" : "") : chineseError(response.error);
    setDisconnected(reason, missing || response.error.code === "HOST_OUTDATED");
    return false;
  }
  render(response.result);
  await refreshModels();
  return currentStatus !== undefined;
}

function settingsSnapshot(): SaveSettings | undefined {
  if (endpointChanged) {
    showError(switched);
    return undefined;
  }
  if (!currentStatus) {
    setDisconnected("本地辅助程序未连接，请完成安装后重新检测。");
    return undefined;
  }
  const selectedProvider = document.querySelector<HTMLInputElement>("input[name='provider']:checked")?.value;
  if (selectedProvider !== "custom" && !modelSelect.value) {
    navigate("connection-settings");
    showError("请先登录并选择一个翻译模型。");
    return undefined;
  }
  const glossary = terms.normalized();
  if (glossary === undefined) {
    navigate("reading-settings");
    terms.value.focus();
    return;
  }
  const keep = currentStatus.capabilities?.includes("model") &&
    !Array.from(required("connection-settings").querySelectorAll(".model-sheet input,.model-sheet select")).some(draft.edited) &&
    !clearSavedKey && !apiKeyInput.value;
  const settings: SaveSettings = {
    ...(keep ? {keepConnection:true as const} : {}),
    ...(draft.edited(terms.value) ? {glossary,glossaryBase:currentStatus.settings.glossary ?? ""} : {}),
    ...(draft.edited(parallelism) ? {parallelism:Number(parallelism.value)} : {}),
    // A popup may have changed the language while this tab held a draft.
    // Omit an untouched field so the Host keeps its latest value.
    targetLanguage: isTargetLanguage(targetLanguage.value) && targetLanguage.value !== (currentStatus.settings.targetLanguage ?? "zh-CN")
      ? targetLanguage.value : undefined,
    provider: selectedProvider === "custom" ? "custom" : "chatgpt",
    chatgptModel: modelSelect.value,
    chatgptReasoningEffort: normalizeReasoningChoice(chatgptReasoningSelect.value),
    customBaseUrl: baseUrlInput.value.trim(),
    customModel: customModelInput.value.trim(),
    customReasoningEffort: normalizeReasoningChoice(customReasoningSelect.value),
  };
  if (clearSavedKey) settings.apiKey = "";
  else if (apiKeyInput.value) settings.apiKey = apiKeyInput.value;
  return settings;
}

async function saveSnapshot(settings: SaveSettings): Promise<boolean> {
  const response = await saveWithTerms(settings,currentStatus);
  if (!response) return false;
  if (!response.ok) {
    if (response.error.code === "GLOSSARY_CHANGED") navigate("reading-settings");
    if (response.error.code === "INVALID_CONFIG") navigate("connection-settings");
    handleHostFailure(response.error);
    return false;
  }
  render(response.result);
  return true;
}

async function submit(action: "save" | "test") {
  draft.syncKey();
  const settings = settingsSnapshot();
  if (!settings) return;
  const mutation = lock.begin(action);
  if (!mutation) return;
  showError();
  showNotice();
  try {
    if (draft.dirty && !(await saveSnapshot(settings))) return;
    if (action === "save") return showNotice("设置已保存", "brief");

    draft.setTesting(true);
    const response = await host<{ text: string }>({ type: "connection.test" });
    if (!response.ok) return handleHostFailure(response.error);
    const sample = response.result.text.trim();
    showNotice(sample && sample.length <= 100 ? `连接正常 · ${sample}` : "连接正常", "sample");
  } finally {
    if (action === "test") draft.setTesting(false);
    lock.finish(mutation);
  }
}

for (const radio of document.querySelectorAll<HTMLInputElement>("input[name='provider']")) {
  radio.addEventListener("change", () => {
    if (lock.busy) return;
    required<HTMLElement>("chatgpt-section").hidden = radio.value !== "chatgpt";
    required<HTMLElement>("custom-section").hidden = radio.value !== "custom";
    if (radio.value === "chatgpt") void refreshModels();
  });
}
required<HTMLButtonElement>("save").addEventListener("click", () => void submit("save"));
testButton.addEventListener("click", () => void submit("test"));
retryHostButton.addEventListener("click", async () => {
  if (retryPending) return;
  retryPending = true;
  retryHostButton.disabled = true;
  retryHostButton.textContent = "检测中…";
  showNotice();
  try {
    if (await refreshStatus()) showNotice("本地程序已连接", "brief");
    else showNotice();
  } finally {
    retryPending = false;
    retryHostButton.disabled = false;
    retryHostButton.textContent = "重新检测";
  }
});
required<HTMLButtonElement>("clear-key").addEventListener("click", () => {
  clearSavedKey = true;
  apiKeyInput.value = "";
  apiKeyInput.placeholder = "保存后删除已存 Key";
  keySummary.textContent = "保存后清除";
  draft.syncKey();
});
apiKeyInput.addEventListener("input", () => {
  if (apiKeyInput.value) { clearSavedKey = false; apiKeyInput.placeholder = currentStatus?.settings.hasApiKey ? "已保存" : "可选"; }
  keySummary.textContent = apiKeyInput.value ? "将保存新 Key"
    : currentStatus?.settings.hasApiKey ? "已保存 Key" : "未保存 Key";
});
baseUrlInput.addEventListener("input", updateEndpointPreview);

const switched = "连接已切换，请撤销旧连接的修改。";
watchEndpoint(syncLatest);
async function syncLatest() {
  if (lock.busy || retryPending || document.querySelector("dialog[open]")) return;
  const previous = currentStatus;
  const latest = await host<HostStatus>({ type: "status" });
  if (previous !== currentStatus || lock.busy || retryPending) return;

  if (!previous) {
    if (latest.ok) render(latest.result);
    return;
  }
  if (!latest.ok && !previous.direct) return;
  const changed = !latest.ok || changedEndpoint(previous, latest.result);
  if (changed && draft.dirty) {
    endpointChanged = true;
    showError(switched);
    return;
  }
  if (changed) {
    await refreshStatus();
    return;
  }
  if (endpointChanged) showError();
  endpointChanged = false;
  if (latest.ok) syncModelFields(previous, latest.result.settings, draft, catalog, terms);
}

window.addEventListener("keydown", event => {
  if ((!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() !== "s" || event.altKey
    || event.isComposing || hostControls.hidden || hostControls.disabled || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  if (draft.dirty && !lock.busy && !event.repeat) void submit("save");
});
hostControls.addEventListener("input", () => {
  if (lock.busy) return;
  showNotice();
  if (endpointChanged && !draft.dirty) void refreshStatus();
  else showError(endpointChanged ? switched : "");
});
required("quick-key").textContent = /Mac/.test(navigator.platform) ? "⌥ T" : "Alt + T";
localOptions(() => lock.busy || draft.dirty, showError, async () => {
  navigate("connection-settings");
  document.body.classList.remove("direct");
  await refreshStatus();
});
initializeSiteList();
initializeCaptionOptions();
void renderShortcuts();
initializeTranslationStyle();
initializeTranslationCache();
void refreshStatus().then(ready => { if (ready) void terms.receive(() => draft.dirty || lock.busy); });
