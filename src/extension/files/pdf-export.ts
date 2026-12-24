import { crop } from "./pdf-figures.js";
import { displayText, FileError, type ReadingFile } from "./document.js";

const style = `
* { box-sizing: border-box }
body { margin: 0 auto; color: #172923; background: #fbfcf9; max-width: 1440px; font: 18px/1.78 Georgia, "Songti SC", serif }
header, h2 { font: 500 14px/1.5 system-ui, sans-serif; color: #356156; border-bottom: 1px solid #cad7d3; padding: 16px 0 }
header, section { margin: 0 4%; overflow-wrap: anywhere }
header b { font: 600 22px Georgia, serif; margin-right: 14px; letter-spacing: -.04em }
h2 { margin: 0 0 16px }
section { padding-bottom: 36px }
img { width: 100%; box-shadow: 0 1px 8px #17292323; background: white }
article { max-width: 760px; margin: auto }
div { margin-bottom: 1.32em }
p { white-space: pre-wrap; margin: 0; orphans: 2; widows: 2 }
p+p { margin-top: .24em }
.original { color: #566861; font-size: .94em }
.formula { display: block; width: auto; max-width: 100%; margin: 0 auto }
.heading { font-size: 1.3em; line-height: 1.45; margin: 0 0 .84em }
code { white-space: pre-wrap; font: .88em/1.5 monospace }
@media screen and (min-width: 920px) {
  section:has(> img) { display: grid; grid-template-columns: 1.12fr 1fr; gap: 3vw }
  section > img { position: sticky; top: 18px; margin-top: 18px; max-height: calc(100vh - 36px); object-fit: contain }
  article { width: 100%; margin-top: 0 }
}
@media print {
  body { font-size: 11pt; background: white; color: black }
  header { display: none }
  section { margin: 0; break-before: page; padding: 0 }
  section:first-of-type { break-before: auto }
  section > img { display: block; max-height: 94vh; object-fit: contain; box-shadow: none; break-after: page }
  article { max-width: none }
  h2, .heading { break-after: avoid }
  h2 { padding-top: 0 }
  div { break-inside: avoid }
}`;

// User data only appears in text nodes. There is no link, script, or remote asset.
const escapeText = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function printable(file: ReadingFile, translations: Map<number, string>,
  bilingual: boolean, name: string, signal: AbortSignal, progress?: (n: number, total: number) => void) {
  const pdf = file.pdf!;
  const title = escapeText(name);
  const parts: BlobPart[] = [`<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${style}</style></head><body><header><b>Folio</b>${title}</header>`];
  const canvas = document.createElement("canvas");
  const diagrams = new Set(file.passages.filter(p => p.code && p.boxes).map(p => p.page));
  let i = 0;
  for (let page = 0; page < pdf.pages.length; page++) {
    signal.throwIfAborted();
    progress?.(page + 1, pdf.pages.length);
    parts.push("<section>");
    if (bilingual || diagrams.has(page)) {
      try {
        await pdf.draw(page, canvas, 1300, signal);
        signal.throwIfAborted();
        if (bilingual) {
          const image = canvas.toDataURL("image/jpeg", .88);
          if (!image.startsWith("data:image/jpeg;base64,")) throw new Error();
          parts.push(new Blob([`<img alt="原版第 ${page + 1} 页" src="${image}">`]));
        }
      } catch {
        signal.throwIfAborted();
        throw new FileError(`第 ${page + 1} 页无法绘制，可下载纯文本。`);
      }
    }
    parts.push(`<article><h2>第 ${page + 1} 页</h2>`);
    while (file.passages[i]?.page === page) {
      const p = file.passages[i];
      const value = translations.get(i++);
      const source = escapeText(p.source);
      if (p.code && p.boxes) {
        const image = crop(canvas, p.boxes[0]);
        parts.push(new Blob([`<div><img class="formula" alt="第 ${page + 1} 页公式" src="${image.toDataURL()}"></div>`]));
        continue;
      }
      const output = value ? escapeText(displayText(p, value)) : source;
      const both = bilingual && source !== output;
      parts.push(p.heading ? '<div class="heading">' : "<div>");
      if (both) parts.push(`<p dir="auto" class="original">${source}</p>`);
      parts.push(`<p dir="auto">${output}</p></div>`);
    }
    canvas.width = canvas.height = 1;
    parts.push("</article></section>");
  }
  parts.push("</body></html>");
  return new Blob(parts, {type: "text/html;charset=utf-8"});
}
