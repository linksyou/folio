import { checked, FileError, plainFile, type ReadingFile } from "./document.js";
import { subtitles } from "./subtitles.js";
import { simpleMarkdown } from "./simple-markdown.js";

/** Small notes avoid worker startup. Parsing a book must not block file switching. */
async function markdown(raw: string, signal: AbortSignal): Promise<ReadingFile> {
  if (raw.length < 64 * 1024 || typeof Worker === "undefined") {
    return simpleMarkdown(raw) ?? (await import("./markdown.js")).markdownFile(raw);
  }
  const worker = new Worker(chrome.runtime.getURL("markdown-worker.js"), { type: "module" });
  return new Promise((resolve, reject) => {
    const finish = (file?: ReadingFile, error?: Error) => {
      signal.removeEventListener("abort", cancel);
      worker.terminate();
      if (file) resolve(file);
      else reject(error);
    };
    const cancel = () => finish(undefined, signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = event => finish(event.data.file, new FileError(event.data.error));
    worker.onerror = worker.onmessageerror = () => finish(undefined, new FileError("Markdown 解析失败，请拆分文件再试。"));
    worker.postMessage(raw);
  });
}

export async function openFile(file: File, signal: AbortSignal,
  onPage: (page: number, total: number) => void): Promise<ReadingFile> {
  const format = file.name.split(".").at(-1)?.toLowerCase();
  if (!format || !["pdf", "docx", "epub", "txt", "md", "markdown", "srt", "vtt"].includes(format)) {
    throw new FileError("请选择 PDF、DOCX、EPUB、TXT、Markdown、SRT 或 VTT 文件。");
  }
  if (file.size > 32 * 1024 * 1024) throw new FileError("请选择不超过 32 MB 的文件。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  if (format === "pdf") {
    const { pdfFile } = await import("./pdf.js");
    return checked(await pdfFile(bytes, signal, onPage));
  }
  if (format === "docx" || format === "epub") {
    const { wordFile, epubFile } = await import("./archive.js");
    signal.throwIfAborted();
    try { return checked(format === "docx" ? wordFile(bytes) : epubFile(bytes)); }
    catch (error) {
      if (error instanceof FileError) throw error;
      throw new FileError("无法读取这份文档，请确认文件完整，且未加密。");
    }
  }
  const utf16 = (bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 254 && bytes[1] === 255);
  const encoding = utf16 ? bytes[0] === 255 ? "utf-16le" : "utf-16be" : "utf-8";
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new FileError("无法识别文字编码，请转存为 UTF-8 后再试。"); }
  if (text.includes("\0")) throw new FileError("文件中包含无法读取的二进制内容。");
  if (text.length > 2_000_000) throw new FileError("文字超过 200 万个字符，请拆成较小的文件再试。");
  const raw = text.replace(/\r\n?/gu, "\n");
  const result = format === "srt" || format === "vtt" ? subtitles(raw, format)
    : format === "txt" ? plainFile(raw) : await markdown(raw, signal);
  signal.throwIfAborted();
  return checked({ ...result, newline: text.match(/\r\n?|\n/u)?.[0], bom: bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191 });
}
