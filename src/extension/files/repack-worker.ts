import { FileError } from "./document.js";
import { repack } from "./repack.js";

self.onmessage = ({ data }: MessageEvent<{ bytes: Uint8Array; changes: Map<string, string>; epub: boolean }>) => {
  try {
    const result = repack(data.bytes, data.changes, data.epub);
    self.postMessage({result}, {transfer: [result.buffer]});
  } catch (error) {
    self.postMessage({error: error instanceof FileError ? error.message : "无法写回此文档，可下载纯文本。"});
  }
};
