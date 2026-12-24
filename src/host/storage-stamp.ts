import { lstatSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../shared/errors.js";

/** Both stores commit via atomic rename. Check identity and timestamps, not
 * contents or tokens. A watcher alone can lag another browser's Host. */
export function storageStamp(directory: string) {
  const paths = ["settings.json", "chatgpt-auth.json"].map(name => join(directory, name));
  return () => paths.map(file => {
    try {
      const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!info) return "-";
      if (info.isFile()) return [info.dev, info.ino, info.mtimeNs, info.ctimeNs, info.size].join(".");
    } catch { /* A failed identity check cannot authorize a stale snapshot. */ }
    throw new AppError("STORAGE_ERROR", "无法核对本地配置，请检查文件。");
  }).join("/");
}
