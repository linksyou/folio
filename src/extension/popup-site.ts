import type { SiteStatus } from "./site-rules.js";
import { validSelector } from "./site-preferences.js";
import { required, send } from "./ui.js";
import { pageError } from "../shared/page-feedback.js";

type Edit = { quick?: boolean; mode?: "manual" | "auto" | "never"; selector?: string };

export function siteControls(changed: (site: SiteStatus) => void, notify: (message: string) => void,
  action: (name: "start" | "status") => Promise<void>) {
  const mode = required<HTMLSelectElement>("site-mode");
  const quick = required<HTMLInputElement>("quick");
  const scope = required<HTMLInputElement>("scope");
  const form = required<HTMLFormElement>("scope-form");
  const summary = required("site-summary");
  const error = required("scope-error");
  let state: SiteStatus | undefined;
  let pending = false, sequence = 0;
  const render = (value: SiteStatus) => {
    state = value;
    summary.textContent = value.origin ? new URL(value.origin).host : "当前页面";
    summary.title = value.origin || "";
    mode.value = value.blocked ? "never" : value.enabled ? "auto" : "manual";
    mode.disabled = pending || !value.supported;
    quick.checked = !!value.quick;
    quick.disabled = pending || !value.supported || !!value.blocked;
    form.hidden = !value.supported;
    if (scope !== document.activeElement) scope.value = value.selector ?? "";
    scope.disabled = pending;
    changed(value);
  };
  async function load(clear = true) {
    if (pending) return;
    const revision = ++sequence;
    const reply = await send<SiteStatus>({ type:"site.status" });
    if (sequence !== revision) return;
    if (!reply.ok) return notify(pageError(reply.error).message);
    if (clear) notify("");
    render(reply.result);
  }
  async function update(delta: Edit) {
    const site = state;
    if (pending || !site?.pattern || !site.origin) return;
    pending = true;
    ++sequence;
    mode.disabled = quick.disabled = true;
    notify("");
    try {
      // Browser permission prompts must stay attached to the user's gesture.
      if (!site.permission && (delta.mode === "auto" || delta.quick) &&
        !await chrome.permissions.request({ origins:[site.pattern] })) {
        notify("未授权，已保留原设置。");
        return;
      }
      const reply = await send<SiteStatus>({ type:"site.update", origin:site.origin, ...delta });
      if (!reply.ok) {
        notify(pageError(reply.error).message);
        const fresh = await send<SiteStatus>({type:"site.status"});
        if (fresh.ok) state = fresh.result;
        return;
      }
      render(reply.result);
      if (delta.mode || delta.selector !== undefined) await action(delta.mode === "auto" ? "start" : "status");
    } catch { notify("无法更新网站权限。"); }
    finally { pending = false; render(state ?? site); }
  }
  mode.onchange = () => void update({mode:mode.value as Edit["mode"]});
  quick.onchange = () => void update({quick:quick.checked});
  scope.oninput = () => {
    scope.setCustomValidity("");
    scope.removeAttribute("aria-invalid");
    error.hidden = true;
  };
  form.onsubmit = event => {
    event.preventDefault();
    const value = scope.value.trim();
    try {
      if (!validSelector(value)) throw Error();
      if (value) document.createDocumentFragment().querySelector(value);
      void update({ selector: value });
    } catch {
      scope.setAttribute("aria-invalid", "true");
      error.textContent = "CSS 选择器无效";
      scope.setCustomValidity(error.textContent);
      error.hidden = false;
      scope.focus();
    }
  };
  return {load};
}
