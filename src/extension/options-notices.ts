import { required } from "./ui.js";

const notice = required<HTMLParagraphElement>("notice");
const sample = required("test-result");
const hostState = required<HTMLSpanElement>("host-state");
const errorBox = required<HTMLParagraphElement>("host-error");
export function showError(message = ""): void {
  errorBox.hidden = !message;
  errorBox.textContent = message;
  if (message) errorBox.scrollIntoView?.({ block: "nearest" });
}

let noticeTimer = 0;
export function showNotice(message = "", kind: "inline" | "brief" | "sample" = "inline"): void {
  window.clearTimeout(noticeTimer);
  const testing = kind === "sample";
  notice.toggleAttribute("data-short", kind === "brief");
  notice.hidden = testing || !message;
  notice.textContent = testing ? "" : message;
  sample.hidden = !testing;
  sample.textContent = sample.title = testing ? message : "";
  if (kind !== "inline") noticeTimer = window.setTimeout(() => showNotice(), testing ? 4500 : 2000);
}

export function setHostState(state: "connected" | "pending" | "offline", text: string): void {
  hostState.className = `connection-pill ${state}`;
  hostState.textContent = hostState.title = text;
}
