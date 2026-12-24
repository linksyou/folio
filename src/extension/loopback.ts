import { AppError } from "../shared/errors.js";

export const LOCAL_ACCESS = "http://127.0.0.1/*";
export const LOCAL_ROUTE = "folioLocalRoute";

export function loopbackBase(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError("INVALID_CONFIG", "端口应为 1 到 65535。");
  }
  return `http://127.0.0.1${port === 80 ? "" : ":" + port}/v1`;
}

export function loopbackPort(url: string) {
  const match = /^http:\/\/127\.0\.0\.1(?::([1-9]\d{0,4}))?\/v1$/u.exec(url);
  const port = match ? Number(match[1] ?? "80") : NaN;
  if (!match || url !== loopbackBase(port)) throw new AppError("INVALID_CONFIG", "请使用本机地址 127.0.0.1。");
  return port;
}

export function localModel(value: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || /[\u0000-\u001f]/u.test(value)) {
    throw new AppError("INVALID_CONFIG", "请填写模型 ID。");
  }
  return value.trim();
}

export function localAccess() {
  return chrome.permissions.contains({ origins: [LOCAL_ACCESS] });
}
