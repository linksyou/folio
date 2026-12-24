import type { ExtensionRequest, Result } from "../shared/protocol.js";

/** Resolve component controls once at mount. A missing id is a build error, not a silent no-op. */
export function required<T extends HTMLElement>(id: string, root: ParentNode = document): T {
  const control = root.querySelector<T>("#" + CSS.escape(id));
  if (!control) throw new Error(`Missing UI control #${id}`);
  return control;
}

export async function send<T>(request: ExtensionRequest): Promise<Result<T>> {
  try { return await chrome.runtime.sendMessage(request); }
  catch { return { ok: false, error: { code:"EXTENSION_ERROR", message:"连接中断，请重试。" } }; }
}

/** Native close events arrive later. A new click or shortcut may already
 * have placed focus in another control by the time the callback runs. */
export function restoreDialogFocus(dialog: HTMLDialogElement, fallback?: HTMLElement) {
  const active = document.activeElement;
  if (active && active !== document.body && !dialog.contains(active) && active.getClientRects().length) return;
  if (fallback?.isConnected) fallback.focus({ preventScroll: true });
}

export function announce(node: HTMLElement, message: string) {
  if (node.textContent !== message) node.textContent = message;
}
