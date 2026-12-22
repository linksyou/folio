import { FileError, plainPages } from "./document.js";

/** Loaded only after the user picks a PDF. No PDF JavaScript, remote viewer or OCR. */
export async function pdfFile(bytes: Uint8Array, signal: AbortSignal, onPage: (n: number, total: number) => void) {
  const pdf: typeof import("pdfjs-dist/legacy/build/pdf.mjs") = await import(chrome.runtime.getURL("pdf.mjs"));
  signal.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
  const task = pdf.getDocument({ data: bytes, isEvalSupported: false, useWasm: false, disableFontFace: true,
    cMapUrl: chrome.runtime.getURL("cmaps/"), cMapPacked: true, useSystemFonts: false });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > 500) throw new FileError("PDF 超过 500 页，请分段导入。");
    const pages = [];
    let count = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      onPage(n, doc.numPages);
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "", lastY: number | undefined, lastX = 0, height = 0;
      for (const item of content.items) {
        if (!("str" in item) || !item.str) continue;
        const x = item.transform[4], y = item.transform[5];
        if (lastY !== undefined) {
          const delta = Math.abs(y - lastY);
          const newLine = delta > Math.max(2, height * 0.6);
          const end = /[.!?。！？：:]\s*$/u.test(text);
          if (newLine && (end || delta > height * 1.75 || y > lastY)) text += "\n";
          else if ((newLine || x - lastX > height * 0.2) && !/\s$/u.test(text) && !/^\s/u.test(item.str)) {
            if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(text)) text += " ";
          }
        }
        text += item.str;
        lastX = x + item.width;
        lastY = y;
        height = item.height || height || 12;
        if (count + text.length > 2_000_000) throw new FileError("PDF 文字过多，请分段导入。");
      }
      pages.push(text.trim());
      count += text.length;
      page.cleanup();
    }
    if (!pages.some(text => /\p{L}/u.test(text))) throw new FileError("没有找到 PDF 文字层。扫描件需要先做文字识别。");
    const empty = pages.filter(page => !page).length;
    return plainPages(pages, "页", `按文字层读取，导出为纯文本。${empty ? `其中 ${empty} 页没有可读文字。` : ""}`);
  } catch (error) {
    if (error instanceof FileError || signal.aborted) throw error;
    if (error instanceof Error && error.name === "PasswordException") throw new FileError("请先在本地解锁 PDF 再导入。");
    throw new FileError("无法读取 PDF，请检查文件是否完整。");
  } finally {
    signal.removeEventListener("abort", abort);
    if (!signal.aborted) await task.destroy();
  }
}
