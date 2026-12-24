import type { ExtensionRequest, HostCommand, Result } from "../shared/protocol.js";

export function chineseError(error: { code: string; message: string }): string {
  if (/[㐀-鿿]/u.test(error.message)) return error.message;
  const known: Record<string, string> = {
    HOST_UNAVAILABLE: "未检测到本地辅助程序，请按安装说明完成注册后重新检测。",
    LOGIN_CANCELLED: "登录已取消。",
    AUTH_REQUIRED: "请先登录 ChatGPT。",
    PLAN_DISABLED: "当前账号尚未允许使用 ChatGPT 计划。",
    INVALID_SETTINGS: "连接设置不完整，请检查后重试。",
  };
  return known[error.code] ?? `操作失败（${error.code}），请重试。`;
}

let direct = false;
export function renderedRoute(value: boolean) { direct = value; }

export async function host<T>(command: HostCommand): Promise<Result<T>> {
  try {
    return (await chrome.runtime.sendMessage({ type: "host.request", command, direct } satisfies ExtensionRequest)) as Result<T>;
  } catch {
    return { ok: false, error: { code: "HOST_UNAVAILABLE", message: "本地辅助程序不可用。" } };
  }
}
