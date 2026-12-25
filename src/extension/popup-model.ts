import { type HostStatus, type Model } from "../shared/protocol.js";
import { required, send } from "./ui.js";
import { pageError } from "../shared/page-feedback.js";

export function modelChoice(refresh: () => void) {
  const trigger = required<HTMLButtonElement>("model-trigger");
  const name = required("model-name");
  const provider = required("model-provider");
  const usage = required("usage-row");
  const form = required<HTMLFormElement>("model-form");
  const dialog = required<HTMLDialogElement>("model-dialog");
  const field = required<HTMLInputElement>("model-input");
  const select = required<HTMLSelectElement>("model-select");
  const apply = required<HTMLButtonElement>("model-save");
  const error = required("model-error");
  let current: HostStatus | undefined;
  let opened: HostStatus | undefined;
  let loading = false;
  const showError = (message: string) => { error.hidden = !message; error.textContent = message; };
  const openSettings = () => void chrome.runtime.openOptionsPage();
  required("model-settings").onclick = openSettings;
  required("model-close").onclick = () => dialog.close();
  dialog.onclose = () => { opened = undefined; };
  trigger.onclick = async () => {
    const status = current;
    if (!status?.capabilities?.includes("model")) return openSettings();
    const custom = status.settings.provider === "custom";
    if (!custom && status.auth.state !== "signed_in") return openSettings();
    opened = status;
    field.hidden = !custom;
    select.hidden = custom;
    showError("");
    field.value = status.settings.customModel;
    select.replaceChildren(new Option("正在读取…", ""));
    select.disabled = true;
    apply.disabled = !custom;
    dialog.showModal();
    if (custom) { field.select(); return; }
    const catalog = await send<Model[]>({type:"host.request",command:{type:"models.list"}});
    if (opened !== status) return;
    if (!catalog.ok) return showError(pageError(catalog.error).message);
    select.replaceChildren(...catalog.result.map(model => new Option(model.name, model.id)));
    select.value = status.settings.chatgptModel;
    if (!select.value) select.selectedIndex = 0;
    select.disabled = apply.disabled = !catalog.result.length;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!opened || loading) return;
    const { settings, settingsRevision } = opened;
    const custom = settings.provider === "custom";
    const model = (custom ? field : select).value.trim();
    if (!model) return showError("请选择模型");
    if (model === (custom ? settings.customModel : settings.chatgptModel)) return dialog.close();
    loading = apply.disabled = true;
    const result = await send<HostStatus>({type:"host.request",direct:opened.direct,command:{
      type:"settings.model", provider: settings.provider, model, revision: settingsRevision,
    }});
    loading = apply.disabled = false;
    if (result.ok) dialog.close();
    else showError(pageError(result.error).message);
    refresh();
  };
  return {
    render(status?: HostStatus) {
      current = status;
      const settings = status?.settings;
      const model = settings?.provider === "custom" ? settings.customModel : settings?.chatgptModel;
      name.textContent = model || (status ? "选择模型" : "连接设置");
      provider.textContent = !status ? "" : settings?.provider === "custom"
        ? status.direct ? "本机直连 · " : "自定义 API · "
        : `ChatGPT · ${status.auth.profile?.label ?? "未登录"} · `;
      usage.hidden = !(settings?.provider === "chatgpt" && status?.auth.state === "signed_in" && status.auth.planEnabled);
    },
    busy(pending: boolean) {
      trigger.disabled = pending;
      if (pending && dialog.open) dialog.close();
    },
  };
}
