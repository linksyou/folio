import { checked, FileError } from "./document.js";
import { markdownFile } from "./markdown.js";

globalThis.onmessage = (event: MessageEvent<string>) => {
  try {
    const file = checked(markdownFile(event.data));
    globalThis.postMessage({ file });
  } catch (error) {
    globalThis.postMessage({ error: error instanceof FileError ? error.message : "Markdown 解析失败，请检查格式。" });
  }
};
