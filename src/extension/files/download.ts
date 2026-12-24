import { exportFile, FileError, type ArchiveContent, type ReadingFile } from "./document.js";

const mime = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  epub: "application/epub+zip", md: "text/markdown;charset=utf-8", txt: "text/plain;charset=utf-8",
  srt: "application/x-subrip;charset=utf-8", vtt: "text/vtt;charset=utf-8",
};

function pack(archive: ArchiveContent, changes: Map<string, string>, signal: AbortSignal) {
  const worker = new Worker(chrome.runtime.getURL("repack-worker.js"), {type: "module"});
  let cancel: () => void;
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    worker.onmessage = ({data}) => data.error ? reject(new FileError(data.error)) : resolve(data.result);
    worker.onerror = worker.onmessageerror = () => reject(new FileError("写回失败，可下载纯文本。"));
    signal.addEventListener("abort", cancel, {once: true});
    signal.throwIfAborted();
    worker.postMessage({bytes: archive.bytes, changes, epub: archive.format === "epub"});
  }).finally(() => {
    signal.removeEventListener("abort", cancel);
    worker.terminate();
  });
}

interface Output {
  file: ReadingFile;
  translations: Map<number,string>;
  bilingual: boolean;
  partial: boolean;
  textOnly: boolean;
  name: string;
  target?: string;
  signal: AbortSignal;
  progress?: (n: number, total: number) => void;
}

export async function downloadFile(output: Output) {
  const {file, translations, bilingual, partial, textOnly, name, target, signal} = output;
  const archive = textOnly ? undefined : file.archive;
  const print = file.pdf && !textOnly;
  const format = archive?.format ?? file.format;
  let blob: Blob;
  if (print) {
    const { printable } = await import("./pdf-export.js");
    blob = await printable(file, translations, bilingual, name, signal, output.progress);
  } else {
    const data = archive
      ? await pack(archive, archive.changes(translations, bilingual, partial), signal)
      : exportFile(file, translations, bilingual, partial);
    blob = new Blob([data], {type: mime[format]});
  }
  signal.throwIfAborted();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  const suffix = (partial ? "未完." : "") + (bilingual ? "双语" : target ?? "译文");
  link.download = `${name.replace(/\.[^.]+$/u, "")}.${suffix}.${print ? "html" : format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
