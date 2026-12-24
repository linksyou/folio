import { checked, FileError } from "./document.js";
import { simpleMarkdown } from "./simple-markdown.js";

globalThis.onmessage = async (event: MessageEvent<string>) => {
  try {
    const file = checked(simpleMarkdown(event.data) ?? (await import("./markdown.js")).markdownFile(event.data));
    globalThis.postMessage({ file });
  } catch (error) {
    globalThis.postMessage({ error: error instanceof FileError ? error.message : "Markdown 解析失败，请检查格式。" });
  }
};
