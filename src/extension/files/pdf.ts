import { checked, FileError, passage, type PdfSource, type ReadingFile } from "./document.js";
import { pageOrder, type Glyph } from "./pdf-order.js";

function appendText(file: ReadingFile, items: Glyph[], page: number, width: number, height: number) {
  let first = true;
  for (const area of pageOrder(items, width, height)) {
    const source = area.text;
    if (file.passages.length >= 12_000 || file.raw.length + source.length > 2_000_000) {
      throw new FileError("PDF 文字过多，请分段导入。");
    }
    if (file.raw) file.raw += "\n\n";
    const start = file.raw.length;
    file.raw += source;
    const item = passage(source, 0, source.length);
    item.start = start;
    item.end = file.raw.length;
    item.page = page;
    item.boxes = area.continuation ? [area.box, area.continuation] : [area.box];
    if (area.math) { item.code = true; item.input = ""; }
    if (area.heading) item.heading = true;
    if (first) item.label = `第 ${page + 1} 页`;
    file.passages.push(item);
    first = false;
  }
  return !first;
}

/** Use the local PDF worker for the text layer and original page rendering.
 * No scripting or external viewer. Keep the document only while it is open. */
export async function pdfFile(bytes: Uint8Array, signal: AbortSignal, onPage: (n: number, total: number) => void) {
  const pdf: typeof import("pdfjs-dist/legacy/build/pdf.mjs") = await import(chrome.runtime.getURL("pdf.mjs"));
  signal.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
  const task = pdf.getDocument({ data: bytes, isEvalSupported: false, useWasm: false, disableFontFace: true,
    standardFontDataUrl: chrome.runtime.getURL("standard_fonts/"),
    cMapUrl: chrome.runtime.getURL("cmaps/"), cMapPacked: true, useSystemFonts: false });
  const close = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > 500) throw new FileError("PDF 超过 500 页，请分段导入。");
    const pages: PdfSource["pages"] = [];
    const file: ReadingFile = { format: "txt", raw: "", passages: [] };
    let empty = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      onPage(n, doc.numPages);
      const page = await doc.getPage(n);
      const viewport = page.getViewport({scale: 1});
      const {width, height} = viewport;
      pages.push({width, height});
      const content = await page.getTextContent();
      const glyphs: Glyph[] = [];
      let count = 0;
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        count += item.str.length;
        if (count > 2_000_000) throw new FileError("PDF 文字过多，请分段导入。");
        const [a,b,,,x,y] = pdf.Util.transform(viewport.transform, item.transform);
        // Set aside vertical marginalia, e.g. rotated paper identifiers.
        if (Math.abs(b) > Math.abs(a) && (x < width * .06 || x > width * .94)) continue;
        glyphs.push({x, y, width: item.width, height: item.height || 10, text: item.str, rtl: item.dir === "rtl"});
      }
      if (!appendText(file, glyphs, n - 1, width, height)) empty++;
      page.cleanup();
    }
    signal.throwIfAborted();
    if (!file.passages.some(p => p.input)) throw new FileError("没有找到 PDF 文字层。扫描件需要先做文字识别。");
    if (empty) file.note = `${empty} 页无文字`;
    file.pdf = {
      pages, close,
      async draw(index, canvas, pixels, request) {
        request.throwIfAborted();
        const page = await doc.getPage(index + 1);
        request.throwIfAborted();
        const {width, height} = pages[index];
        const scale = Math.min(pixels / width, 3200 / Math.max(width,height));
        const viewport = page.getViewport({scale});
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const render = page.render({canvas, viewport, annotationMode: pdf.AnnotationMode.DISABLE});
        const abort = () => render.cancel();
        request.addEventListener("abort", abort, {once: true});
        try { await render.promise; }
        finally { request.removeEventListener("abort", abort); page.cleanup(); }
      },
    };
    return checked(file);
  } catch (error) {
    if (!signal.aborted) close();
    if (error instanceof FileError || signal.aborted) throw error;
    if (error instanceof Error && error.name === "PasswordException") throw new FileError("请先在本地解锁 PDF 再导入。");
    throw new FileError("无法读取 PDF，请检查文件是否完整。");
  } finally { signal.removeEventListener("abort", close); }
}
