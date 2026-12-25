import type { HostStatus } from "../shared/protocol.js";
import { host } from "./options-api.js";
import type { connectionLock } from "./options-lock.js";
import { setOptions } from "./options-models.js";
import { required } from "./ui.js";

interface Actions {
  lock: ReturnType<typeof connectionLock>;
  cancelLoginButton: HTMLButtonElement;
  status(): HostStatus | undefined;
  accept(status:HostStatus): Promise<void>;
  showError(message?:string): void;
  showNotice(message?: string, kind?: "brief"): void;
  handleHostFailure(error:{code:string;message:string}): void;
}

export function initializeAccount(actions: Actions) {
  const {lock, cancelLoginButton, status, accept, showError, showNotice, handleHostFailure} = actions;
  const profileSelect = required<HTMLSelectElement>("profile");
  const chatgpt = required("chatgpt-section");
  const authSummary = required<HTMLElement>("auth-summary");
  const loginButton = required<HTMLButtonElement>("login");
  const loginNewButton = required<HTMLButtonElement>("login-new");
  const logoutButton = required<HTMLButtonElement>("logout");
  const usageLink = required<HTMLAnchorElement>("usage-link");
  const planWelcome = required<HTMLDialogElement>("plan-welcome");
  let loginAttempt = 0;
  let planWelcomeChecking = false;
  let planWelcomeAcknowledged = false;

  async function maybeShowPlanWelcome(active: HostStatus): Promise<void> {
    const eligible = active.auth.state === "signed_in" && active.auth.planEnabled;
    if (!eligible) {
      if (planWelcome.open) planWelcome.close();
      return;
    }
    if (planWelcomeAcknowledged || planWelcomeChecking || planWelcome.open) return;
    planWelcomeChecking = true;
    try {
      const stored = await chrome.storage.local.get("planUsageNoticeAcknowledged");
      planWelcomeAcknowledged = stored.planUsageNoticeAcknowledged === true;
      const latest = status();
      if (!planWelcomeAcknowledged && latest?.auth.state === "signed_in" && latest.auth.planEnabled) planWelcome.showModal();
    } finally {
      planWelcomeChecking = false;
    }
  }

  async function login(newAccount: boolean): Promise<void> {
    const mutation = lock.begin("login", true);
    if (!mutation) return;
    const attempt = ++loginAttempt;
    cancelLoginButton.hidden = false;
    showError();
    showNotice("请在浏览器中登录");
    try {
      const response = await host<HostStatus>({ type: "auth.login", newAccount });
      if (attempt !== loginAttempt) return;
      cancelLoginButton.hidden = true;
      if (!response.ok) {
        showNotice();
        handleHostFailure(response.error);
        return;
      }
      await accept(response.result);
      if (status()) showNotice("已登录 ChatGPT", "brief");
    } finally {
      lock.finish(mutation);
    }
  }

  loginButton.addEventListener("click", () => void login(false));
  loginNewButton.addEventListener("click", () => void login(true));
  cancelLoginButton.addEventListener("click", async () => {
    const mutation = lock.cancelLogin();
    if (!mutation) return;
    loginAttempt += 1;
    cancelLoginButton.hidden = true;
    try {
      const response = await host<unknown>({ type: "auth.cancel" });
      if (!response.ok) handleHostFailure(response.error);
      else if (await reload()) showNotice("已取消登录", "brief");
    } finally {
      lock.finish(mutation);
    }
  });
  logoutButton.addEventListener("click", async () => {
    const mutation = lock.begin("logout");
    if (!mutation) return;
    try {
      const response = await host<{ revoked: boolean }>({ type: "auth.logout" });
      if (!response.ok) handleHostFailure(response.error);
      else if (await reload()) {
        if (response.result.revoked) showNotice("已退出登录", "brief");
        else showNotice("本地凭证已清除，远端撤销状态未确认。");
      }
    } finally {
      lock.finish(mutation);
    }
  });
  profileSelect.addEventListener("change", async () => {
    const selected = profileSelect.value;
    const previous = status()?.auth.profile?.id ?? "";
    if (!selected) return;
    const mutation = lock.begin("profile");
    if (!mutation) {
      profileSelect.value = previous;
      return;
    }
    try {
      const response = await host<HostStatus>({ type: "auth.select", profileId: selected });
      if (!response.ok) {
        profileSelect.value = previous;
        handleHostFailure(response.error);
      } else {
        await accept(response.result);
      }
    } finally {
      lock.finish(mutation);
    }
  });

  required<HTMLButtonElement>("ack-plan-welcome").addEventListener("click", async () => {
    planWelcomeAcknowledged = true;
    await chrome.storage.local.set({ planUsageNoticeAcknowledged: true }).catch(() => undefined);
    planWelcome.close();
  });

  async function reload() {
    const result = await host<HostStatus>({type:"status"});
    if (result.ok) await accept(result.result);
    else handleHostFailure(result.error);
    return result.ok;
  }
  function present(status: HostStatus) {
    const auth = status.auth;
    const signedIn = auth.state === "signed_in";
    const canUsePlan = signedIn && auth.planEnabled;
    chatgpt.toggleAttribute("data-unavailable", !canUsePlan);
    const label = auth.profiles.length > 1 ? "" : auth.profile?.label ?? "已登录";
    authSummary.textContent = signedIn ? [label, !canUsePlan && "计划暂不可用"].filter(Boolean).join(" · ") : "";
    usageLink.hidden = !canUsePlan;
    loginButton.hidden = signedIn;
    logoutButton.hidden = !signedIn;
    profileSelect.hidden = !signedIn || auth.profiles.length < 2;
    loginNewButton.textContent = signedIn ? "登录其他账号" : "换个账号登录";
    setOptions(profileSelect, auth.profiles.map((profile) => ({ id: profile.id, label: profile.email ? `${profile.label} · ${profile.email}` : profile.label })), auth.profile?.id, signedIn ? "当前账号" : "尚未登录");
    void maybeShowPlanWelcome(status);
  }
  function enable(status: HostStatus) {
    const signedIn = status.auth.state === "signed_in";
    logoutButton.disabled = !signedIn;
    profileSelect.disabled = !signedIn || status.auth.profiles.length < 2;
  }
  function offline() {
    ++loginAttempt;
    cancelLoginButton.hidden = true;
    authSummary.textContent = "本地辅助程序未连接";
    usageLink.hidden = true;
    if (planWelcome.open) planWelcome.close();
    profileSelect.replaceChildren(new Option("等待本地程序",""));
  }
  return {present,enable,offline};
}
