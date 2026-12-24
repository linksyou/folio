import type { HostStatus, Model, ReasoningChoice } from "../shared/protocol.js";
import { REASONING_LABELS, normalizeReasoningChoice, reasoningChoicesForModel } from "../shared/reasoning.js";
import { host } from "./options-api.js";
import { required } from "./ui.js";

export function setOptions(select: HTMLSelectElement, values: Array<{ id: string; label: string }>, selected = "", empty = "暂无可选项"): void {
  select.replaceChildren();
  for (const value of values) select.append(new Option(value.label, value.id, false, value.id === selected));
  if (!values.length) select.append(new Option(empty, ""));
  select.value = values.some((value) => value.id === selected) ? selected : "";
}

export function setReasoningOptions(select: HTMLSelectElement, choices: readonly ReasoningChoice[], selectedValue: unknown): void {
  const selected = normalizeReasoningChoice(selectedValue);
  const available = [...choices];
  if (!available.includes(selected)) available.push(selected);
  select.replaceChildren(...available.map((choice) => {
    const unsupportedSaved = !choices.includes(choice);
    const suffix = unsupportedSaved ? "（当前已保存，模型目录未声明支持）" : "";
    return new Option(`${REASONING_LABELS[choice]}${suffix}`, choice, false, choice === selected);
  }));
  select.value = selected;
}

export function modelCatalog(statusNow: () => HostStatus | undefined, busy: () => boolean,
  failure: (error: {code:string;message:string}) => void) {
  const section = required("chatgpt-section");
  const modelSelect = required<HTMLSelectElement>("chatgpt-model");
  const modelStatus = required<HTMLParagraphElement>("model-status");
  const refreshModelsButton = required<HTMLButtonElement>("refresh-models");
  const chatgptReasoningSelect = required<HTMLSelectElement>("chatgpt-reasoning");
  const modelCatalogs = new Map<string, Model[]>();
  const latestModelRequest = new Map<string, number>();
  let modelRequestSequence = 0;
  let activeProfileKey = "signed-out";
  function statusProfileKey(status: HostStatus): string {
    if (status.auth.state !== "signed_in") return "signed-out";
    return status.auth.profile?.id ?? "signed-in-default";
  }

  function selectedModel(): Model | undefined {
    return modelCatalogs.get(activeProfileKey)?.find((model) => model.id === modelSelect.value);
  }

  function updateChatgptReasoning(selectedValue: unknown): void {
    setReasoningOptions(chatgptReasoningSelect, reasoningChoicesForModel(selectedModel()), selectedValue);
  }

  function renderModelCatalog(selected: string, preserveDomSelection = false, preserveReasoning = false): void {
    const catalog = modelCatalogs.get(activeProfileKey) ?? [];
    const wanted = preserveDomSelection && modelSelect.value ? modelSelect.value : selected;
    const options = catalog.map((model) => ({ id: model.id, label: model.name || model.id }));
    if (wanted && !catalog.some((model) => model.id === wanted)) options.unshift({ id: wanted, label: `${wanted}（当前选择）` });
    setOptions(modelSelect, options, wanted, statusNow()?.auth.state === "signed_in" ? "目录暂无模型" : "登录后选择模型");
    updateChatgptReasoning(preserveReasoning ? chatgptReasoningSelect.value : statusNow()?.settings.chatgptReasoningEffort);
  }
  async function refreshModels(): Promise<void> {
    const status = statusNow();
    if (section.hidden || !status || status.auth.state !== "signed_in" || !status.auth.planEnabled) return;
    const profileKey = activeProfileKey;
    const request = ++modelRequestSequence;
    latestModelRequest.set(profileKey, request);
    refreshModelsButton.disabled = true;
    modelStatus.textContent = modelCatalogs.has(profileKey) ? "正在更新模型目录…" : "正在读取模型目录…";
    const response = await host<Model[]>({ type: "models.list" });
    if (activeProfileKey !== profileKey || latestModelRequest.get(profileKey) !== request) return;
    if (!busy()) refreshModelsButton.disabled = false;
    if (!response.ok) {
      if (response.error.code === "HOST_UNAVAILABLE") failure(response.error);
      else {
        modelStatus.textContent = modelCatalogs.has(profileKey) ? "刷新失败，继续使用上次读取的模型。" : "模型目录读取失败，请重试。";
        if (statusNow()?.settings.provider === "chatgpt") failure(response.error);
      }
      renderModelCatalog(statusNow()?.settings.chatgptModel ?? "", true, true);
      return;
    }
    modelCatalogs.set(profileKey, response.result);
    renderModelCatalog(statusNow()?.settings.chatgptModel ?? "", true, true);
    modelStatus.textContent = response.result.length ? `已读取 ${response.result.length} 个模型。` : "账号未返回可用模型。";
  }
  modelSelect.addEventListener("change", () => {
    if (busy()) return;
    updateChatgptReasoning("auto");
    modelStatus.textContent = "已恢复自动思考强度。";
  });
  refreshModelsButton.addEventListener("click", () => void refreshModels());
  function render(status: HostStatus) {
    activeProfileKey = statusProfileKey(status);
    const signedIn = status.auth.state === "signed_in";
    const canUsePlan = signedIn && status.auth.planEnabled;
    renderModelCatalog(status.settings.chatgptModel);
    modelStatus.textContent = canUsePlan
      ? modelCatalogs.has(activeProfileKey) ? `已读取 ${modelCatalogs.get(activeProfileKey)!.length} 个模型。` : "正在读取模型目录…"
      : signedIn ? "当前账号的 ChatGPT 计划暂不可用。" : "登录后读取可用模型。";
  }
  return { disconnect() { activeProfileKey = "signed-out"; }, render, refresh: refreshModels, select:modelSelect, strength:chatgptReasoningSelect,
    refreshButton:refreshModelsButton, status:modelStatus, show:renderModelCatalog };
}
