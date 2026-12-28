import { readerComparison } from "./files/reader-comparison.js";
import { FileRevision } from "./files/file-revision.js";
import { readerPicker } from "./files/reader-picker.js";
import { restoreLines, showSavedPage } from "./files/reader-restore.js";
import { readerSpot } from "./files/reader-spot.js";
import { readerShelf, type SavedBook } from "./files/reader-shelf.js";
import type { TargetLanguage } from "../shared/languages.js";
import { pageError, settingsAction } from "../shared/page-feedback.js";
import { publicError } from "../shared/errors.js";
import { readerDisplay } from "./files/reader-display.js";
import { readerTypography } from "./files/reader-typography.js";
import { readerExport } from "./files/reader-export.js";
import { FileError, type ReadingFile } from "./files/document.js";
import { readingPassages } from "./files/reader-passages.js";
import { readerPdf } from "./files/reader-pdf.js";
import { readerNavigation } from "./files/reader-navigation.js";
import { readerSearch } from "./files/reader-search.js";
import { readerTerms } from "./files/reader-terms.js";
import { readerEditor } from "./files/reader-editor.js";
import { initializeCaptionOptions } from "./options-captions.js";
import { LocalPlayer } from "./files/local-player.js";
import { openFile } from "./files/open.js";
import { translateFile } from "./files/translate.js";
import { FILE_PORT, ReadingSession } from "./reading-channel.js";

import { required as el } from "./ui.js";
import { readerToolbar } from "./files/reader-toolbar.js";

const article = el("passages");
const errorBox = el("file-error");
const video = document.querySelector("video")!;
const view = readingPassages(article, i => player.seek(i));
const nav = readerNavigation(view);
const search = readerSearch(view, (row, match) => { nav.reveal(row, false, match); proof.focus(row); });
const player: LocalPlayer = new LocalPlayer(video, nav.highlight, updatePlayer);
initializeCaptionOptions();
const tools = readerToolbar();
const display = readerDisplay(view, nav.arrange, () => {
  render();
  search.refresh();
  updatePlayer();
}, () => proof.hide());
const proof = readerPdf(view, nav.reveal, nav.arrange, () => display.showPdf());
let review = false;
let polish = false;
let lastEdit: number | undefined;
let unsavedEdits = false;
let file: ReadingFile | undefined;
let name = "";
let opening: AbortController | undefined;
const output = readerExport(tools.save, error);
let current: ReadingSession | undefined;
let replacement: FileRevision | undefined;
let revision: string | undefined;
let target: TargetLanguage | undefined;
let count = 0;
let attempted = false;
let firstMs: number | undefined;
const completed = new Map<number, string>();
const failed = view.failures;
const shelf = readerShelf({
  open: load, error, document: () => file, forgetPosition: () => spot.reset(),
  state: () => ({ revision, target, polish, review }),
  rows: indices => Array.from(indices ?? completed.keys(), index => ({
    index, text: completed.get(index)!, initial: editor.originals.get(index),
    skipped: view.rows[index].dataset.state === "skipped",
  })),
});
readerTypography(nav.arrange, shelf.available);
const picker = readerPicker({
  load: (next, clip) => load(next, undefined, clip),
  pair: pairClip, format: () => file?.format,
  blocked: () => reviewOpen() || editor.dialog.open,
  error, busy: () => !!current, saved: () => shelf.saved,
});
const spot = readerSpot(view, nav.inset, () => opening ? undefined : shelf.book, () => file, shelf.positionChanged);
const editor = readerEditor(view, completed,
  () => opening || replacement ? undefined : file,
  () => review && revision && target ? { revision, target } : undefined,
  changes => {
    for (const {index, after} of changes) {
      const part = file!.passages[index];
      if (part.cue) player.update(index, part, display.sourceOnly ? undefined : after, display.bilingual);
      shelf.changed(index);
    }
    unsavedEdits = true;
    search.refresh();
    render();
  }, nav.pin);
const reviewFile = () => current || opening || output.busy || shelf.busy ? undefined : file;
const comparison = readerComparison(view, completed, reviewFile, nav.reveal);
const reviewOpen = () => terms.dialog.open || comparison.dialog.open || shelf.open;
const terms = readerTerms(
  reviewFile,
  index => view.outputs[index] ? completed.get(index) : undefined, editor.apply);

function buildRows(doc: ReadingFile) {
  search.close();
  comparison.reset();
  lastEdit = undefined;
  editor.originals.clear();
  terms.reset();
  unsavedEdits = false;
  view.build(doc);
}

function error(message = "") {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

let renderFrame = 0;
function scheduleRender() {
  if (!renderFrame) renderFrame = requestAnimationFrame(render);
}

function render() {
  if (renderFrame) cancelAnimationFrame(renderFrame);
  renderFrame = 0;
  if (!file) return;
  comparison.render();
  article.toggleAttribute("data-translating", !!current);
  display.render(!!completed.size, file.format === "srt" || file.format === "vtt");
  tools.render({
    file, total: count, completed: completed.size, edited: editor.originals.size,
    revising: replacement?.completed.size,
    target, firstMs, busy: !!current, opening: !!opening, attempted, bilingual: display.bilingual, playing: player.attached, review,
  });
}

function stop() {
  const old = current;
  current = undefined;
  replacement = undefined;
  article.removeAttribute("data-revising");
  old?.close();
  nav.pin(view.discardPreviews);
  render();
}

function updatePlayer() {
  if (!file || !player.attached) return;
  for (const [i, part] of file.passages.entries()) {
    if (part.cue) player.update(i, part, display.sourceOnly ? undefined : completed.get(i), display.bilingual);
  }
}

function resetMedia() {
  el("caption-panel").hidePopover();
  player.reset();
  view.setSeekable(false);
  render();
}

async function load(next: File, reopen?: SavedBook, clip?: File) {
  if (!reopen) shelf.cancelOpen();
  if (editor.dialog.open) { el("edit-text").focus(); return; }
  if (reviewOpen() || picker.warning || shelf.busy || output.busy) return;
  if ((current || completed.size && !shelf.saved) && !await picker.confirm()) return;
  if (reopen && !reopen.book) return;
  if (file && shelf.book) spot.remember();
  stop();
  opening?.abort();
  const controller = opening = new AbortController();
  let mounted = false;
  error();
  el("welcome").hidden = true;
  el("opening").hidden = false;
  el("opening").textContent = "读取中…";
  render();
  try {
    if (reopen && !file) showSavedPage(reopen, view, spot);
    const result = await openFile(next, controller.signal, (page, total) => {
      if (opening === controller) el("opening").textContent = `读取 PDF · ${page} / ${total} 页`;
    });
    if (opening !== controller) { result.pdf?.close(); return; }
    if (reopen) performance.mark("folio.reader.parsed");
    const saved = reopen ?? await shelf.match(next);
    if (opening !== controller) { result.pdf?.close(); return; }
    player.reset();
    proof.close();
    file = result;
    count = result.passages.filter(part => part.input).length;
    name = next.name;
    completed.clear();
    attempted = false;
    revision = undefined;
    firstMs = undefined;
    display.reset();
    tools.open(name);
    el("reading").inert = false;
    polish = review = false;
    buildRows(result);
    proof.open(result, spot.savedPosition(saved?.book)?.index);
    if (reopen) performance.mark("folio.reader.mounted");
    shelf.attach(next, saved);
    if (saved?.book) {
      polish = !!saved.book.polish;
      review = !!saved.book.review;
      revision = saved.book.revision;
      if (saved.book.target) target = saved.book.target;
      await restoreLines(saved, result, view, completed, editor.originals, controller.signal);
      if (opening !== controller) return;
      attempted = !!completed.size;
    }
    mounted = true;
  } catch (e) {
    if (opening !== controller) return;
    error(e instanceof FileError ? e.message : "文件读取失败，请换一份文件再试。");
  } finally {
    if (opening === controller) {
      opening = undefined;
      el("opening").hidden = true;
      el("welcome").hidden = !!file;
      el("reading").hidden = !file;
      el("reading").inert = false;
      if (!attempted && file) void refreshTarget();
      render();
      if (mounted) {
        picker.clear();
        if (clip) pairClip(clip);
        spot.resume(shelf.book);
      }
    }
  }
}

async function translate(refine = false) {
  if (!file || opening || output.busy || reviewOpen() || current || (!refine && count === completed.size)) return;
  const doc = file;
  const began = performance.now();
  const subtitle = doc.format === "srt" || doc.format === "vtt";
  const session = current = new ReadingSession(subtitle ? FILE_PORT + ":subtitle" : FILE_PORT);
  error();
  render();
  try {
    const preferences = await session.ready;
    if (current !== session) return;
    if (refine && !preferences.useContext) { error("请更新本地程序"); return; }
    const replacing = refine || !!(revision && revision !== preferences.revision && completed.size);
    if (replacing) {
      const sameLanguage = target === preferences.target;
      const edits = !editor.originals.size ? "none" : sameLanguage ? "keep" : "replace";
      if (edits === "keep" && editor.originals.size === count) { error("所有段落都已校对"); return; }
      if (editor.dialog.open || !await picker.confirm(true, refine, edits) || current !== session) return;
      const draft = replacement = new FileRevision(completed,editor.originals,sameLanguage);
      article.setAttribute("data-revising", "");
      render();
      await draft.translate(doc,session,refine,view.visible,()=>current===session,scheduleRender);
      if (current !== session) return;
      if (draft.completed.size !== count) { error("已保留原稿"); return; }
      nav.pin(() => draft.apply(view,preferences.target,completed,editor.originals));
      terms.reset();
      if (!sameLanguage) unsavedEdits = false;
      failed.clear();
      lastEdit = undefined;
      firstMs = draft.firstMs;
      polish = refine;
      review = !!preferences.useContext;
      target = preferences.target;
      revision = preferences.revision;
      shelf.replace();
      updatePlayer();
      search.refresh();
      return;
    }
    review = !!preferences.useContext;
    target = preferences.target;
    revision = preferences.revision;
    attempted = true;
    const retryMath = preferences.retryMath && failed.size ? new Set(failed.keys()) : undefined;
    render();
    await translateFile(doc, session, { completed, polish, visible: view.visible, retryMath,
      retrySingles: failed.size > 0, current: () => current === session,
      update(i, text, state) {
        if (current !== session) return;
        const part = doc.passages[i];
        const value = nav.pin(() => view.update(i, text, state, target ?? ""), i);
        if (state === "done" || state === "skipped") shelf.changed(i);
        if (value && (state === "done" || state === "preview")) firstMs ??= Math.round(performance.now() - began);
        if (state === "done") {
          search.changed(i);
          if (part.cue) player.update(i, part, display.sourceOnly ? undefined : text, display.bilingual);
        }
        if (state === "done" || state === "failed") scheduleRender();
      },
    });
  } catch (e) {
    if (current !== session) return;
    const reason = pageError(publicError(e));
    if (settingsAction(reason)) error(reason.message);
    else if (replacement) error("已保留原稿");
  } finally {
    if (current === session) stop();
  }
}

async function download(partial = false, textOnly = false) {
  if (reviewOpen() || output.busy || opening || replacement || !file || !completed.size || (!partial && completed.size !== count)) return;
  if (editor.dialog.open) { el("edit-text").focus(); return; }
  const edited = unsavedEdits;
  unsavedEdits = false;
  if (!await output.write({file, translations: completed, bilingual: display.bilingual, partial, textOnly, name, target})) unsavedEdits ||= edited;
}

el("polish-file").onclick = () => void translate(true);
el("edits").onclick = () => { lastEdit = nav.jump(editor.originals.keys(), lastEdit); };
tools.start.onclick = () => current ? stop() : void translate();
tools.save.onclick = () => void download();
el("download-text").onclick = () => void download(completed.size !== count, true);
el("download-partial").onclick = () => download(true);
function pairClip(clip: File) {
  if (!file || !["srt", "vtt"].includes(file.format)) return;
  error();
  player.open(clip, file.passages);
  view.setSeekable(true);
  nav.setFollowing(true);
  updatePlayer();
  render();
}
el("remove-media").onclick = () => { resetMedia(); error(); };
video.onerror = () => {
  if (!player.attached) return;
  resetMedia();
  error("无法播放，请检查视频格式");
};
window.addEventListener("beforeunload", event => {
  if (!terms.busy && !output.busy && !editor.dirty() && !shelf.saving && (!unsavedEdits || shelf.saved)) return;
  event.preventDefault();
  event.returnValue = true;
});
window.addEventListener("pagehide", event => {
  stop();
  player.reset();
  opening?.abort();
  output.abort();
  if (!event.persisted) proof.close();
});
void shelf.initialize();
async function refreshTarget() {
  if (current || attempted || opening) return;
  const reply = await chrome.runtime.sendMessage({ type: "reader.status" }).catch(() => undefined);
  if (reply?.ok && !current && !attempted && !opening) { target = reply.result.target; render(); }
}
window.addEventListener("focus", refreshTarget);
void refreshTarget();
