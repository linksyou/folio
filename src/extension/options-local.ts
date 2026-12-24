import type { ExtensionRequest, LocalRoute } from "../shared/protocol.js";
import { LOCAL_ACCESS, localModel, loopbackBase } from "./loopback.js";
import { required, send } from "./ui.js";

export function localOptions(blocked: () => boolean, warn: (message: string) => void, refresh: () => Promise<void>) {
  const guide = required<HTMLDialogElement>("guide-dialog");
  const command = required("guide-command");
  const copy = required("copy-install");
  if (/Edg\//u.test(navigator.userAgent)) command.textContent = command.textContent!.replace("chrome","edge");
  required("host-guide").onclick = () => { copy.textContent = "复制命令"; guide.showModal(); };
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(command.textContent!); copy.textContent = "已复制"; }
    catch { copy.textContent = "请选择上方命令"; }
  };
  const dialog = required<HTMLDialogElement>("local-dialog");
  const form = required<HTMLFormElement>("local-form");
  const close = required<HTMLButtonElement>("local-close");
  const port = required<HTMLInputElement>("local-port");
  const model = required<HTMLInputElement>("local-model");
  const native = required<HTMLButtonElement>("use-host");
  const connect = required<HTMLButtonElement>("use-local");
  const error = required("local-error");
  let current: LocalRoute | undefined;
  const message = (text = "") => {
    error.textContent = text;
    error.hidden = !text;
  };

  async function open() {
    if (blocked()) return warn("请先保存或撤销修改。");
    const result = await send<LocalRoute>({ type:"local.status" });
    if (!result.ok) return warn(result.error.message);
    current = result.result;
    native.hidden = !current.active;
    connect.textContent = !current.active ? "使用直连" : current.access ? "保存" : "重新授权";
    port.value = String(current.port);
    model.value = current.model;
    message();
    dialog.showModal();
    (current.model ? port : model).focus();
  }

  async function change(request: Extract<ExtensionRequest, { type:"local.change" }>) {
    if (!current || connect.disabled) return;
    native.disabled = connect.disabled = close.disabled = true;
    try {
      if (request.active) {
        // Call directly from submit so the optional grant has a user gesture.
        const granted = await chrome.permissions.request({ origins:[LOCAL_ACCESS] });
        if (!granted) return message("未授权，已保留原连接。");
      }
      const result = await send<LocalRoute>(request);
      if (!result.ok) return message(result.error.message);
      dialog.close();
      await refresh();
    } catch { message("连接未切换，请重试。"); }
    finally { native.disabled = connect.disabled = close.disabled = false; }
  }

  dialog.oncancel = event => { if (connect.disabled) event.preventDefault(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (!current || !form.reportValidity()) return;
    const value = Number(port.value);
    try {
      loopbackBase(value);
      void change({ type:"local.change", active:true, port:value, model:localModel(model.value), acquired:!current.access });
    } catch (error) { message(error instanceof Error ? error.message : "请核对模型和端口。"); }
  };
  native.onclick = () => void change({ type:"local.change", active:false });
  close.onclick = () => dialog.close();
  required("connection-switch").onclick = open;
  required("local-start").onclick = open;
}
