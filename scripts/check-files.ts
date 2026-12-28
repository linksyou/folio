import assert from "node:assert/strict";
import type { Page, Worker } from "playwright";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { eventually, fits, output, pass, snap } from "./reading-checks.js";
import { docx, epub, markdown, story } from "../tests/fixtures/reading.js";
import { verifyExport, verifyPages } from "./test-pdf.js";
import { checkReaderTerms } from "./check-reader-terms.js";
import { checkReaderPreferences } from "./check-reader-preferences.js";
import { checkPassageSuggestion } from "./check-passage-suggestion.js";
import { checkFileCaptions } from "./check-file-captions.js";
import { checkProofreading } from "./check-proofreading.js";
import { checkReaderInline } from "./check-reader-inline.js";
import { checkComparison } from "./check-comparison.js";
import { exerciseShelf } from "./test-shelf.js";

function fileActions(reader: Page, worker: Worker, calls: () => Promise<string[]>) {
  const pick = async (name: string, data: string | Uint8Array, confirm = true) => {
    const n = (await calls()).length;
    const replaces = await reader.locator("#download").isVisible();
    await reader.locator("#file").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) });
    if (replaces) await reader.locator(confirm ? "#confirm" : "[value=cancel]").click();
    if (!confirm) return;
    await reader.waitForFunction(n => document.querySelector("#filename")?.textContent === n ||
      !document.querySelector<HTMLElement>("#file-error")?.hidden, name);
    assert.equal(await reader.locator("#file-error").isVisible(), false, await reader.locator("#file-error").textContent() ?? name);
    assert.equal((await calls()).length, n, "preview must not call translate");
  };
  const translate = async () => {
    await reader.locator("#translate").click();
    await reader.waitForFunction(() => !document.querySelector<HTMLElement>("#download")?.hidden ||
      !document.querySelector<HTMLElement>("#file-error")?.hidden);
    assert(await reader.locator("#download").isVisible(), await reader.locator("#file-error").textContent() ?? "translation");
  };
  const download = async () => {
    const file = reader.waitForEvent("download");
    await reader.locator("#download").click();
    return readFile(await (await file).path(), "utf8");
  };
  return { reader, worker, calls, pick, translate, download };
}

export type FileActions = ReturnType<typeof fileActions>;

export async function checkFiles(reader: Page, worker: Worker, calls: () => Promise<string[]>) {
  const actions = fileActions(reader, worker, calls);
  await checkMarkdown(actions);
  await checkReaderInline(actions);
  await checkProofreading(actions);
  await checkComparison(actions);
  await checkDocuments(actions);
  await checkFileCaptions(actions);
  await checkRecovery(actions);
  await exerciseShelf({ reader, worker, pass, snap });
}

async function checkMarkdown({ reader, worker, calls, pick, translate, download }: FileActions) {
  const demoCalls = (await calls()).length;
  await reader.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["Draft on this device."], "First.txt"));
    document.dispatchEvent(new DragEvent("dragover", { dataTransfer, bubbles: true, cancelable: true }));
    if (!document.body.classList.contains("dragging")) throw new Error("Drag indicator missing");
    document.dispatchEvent(new DragEvent("dragleave"));
  });
  await reader.locator("#sample").click();
  await reader.locator(".passage").first().waitFor();
  assert.equal(await reader.locator(".passage").count(), 3);
  assert.equal((await calls()).length, demoCalls);
  await reader.screenshot({ path: snap("example") });
  pass("file sample · preview on this device only");
  await reader.evaluate(body => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([body], "The Lake.md", { type: "text/markdown" }));
    document.dispatchEvent(new DragEvent("drop", { dataTransfer, cancelable: true, bubbles: true }));
  }, markdown);
  await reader.waitForFunction(() => document.querySelectorAll(".passage").length === 6);
  assert.equal((await calls()).length, demoCalls, "a dropped file preview must stay local");
  assert.equal(await reader.locator("#passages h2").innerText(), story[0][0]);
  await translate();
  const md = await download();
  assert(md.startsWith("---\nauthor: keep-local\n---\n# A morning on the lake\n\n湖上的清晨"));
  assert(md.includes("const secret") && md.includes("https://example.org/keep-local") && md.includes("ferry.keep-local()"));
  await reader.screenshot({ path: snap("reading") });
  const actionsBefore = (await calls()).length;
  const columns = reader.locator("#columns");
  const find = reader.locator("#find-text");
  const match = reader.locator("#passages [data-match]");
  await columns.click();
  assert(await reader.locator(".heading").evaluate(row =>
    row.querySelector(".source")!.getBoundingClientRect().right < row.querySelector(".result")!.getBoundingClientRect().left));
  await reader.screenshot({ path: snap("columns") });
  await checkReaderPreferences(reader);
  await checkReaderTerms({reader,worker,calls,download,translate,pick});
  assert.equal((await calls()).length, actionsBefore);
  pass("reader · zoom follows new tabs while proofreading stays with the current document");
  await reader.keyboard.press("/");
  assert(await find.evaluate(el => document.activeElement === el));
  await find.fill("湖");
  assert.equal(await reader.locator("#find-count").innerText(), "1 / 4");
  await find.press("Shift+Enter");
  assert.equal(await match.getAttribute("data-index"), "2");
  await find.press("Enter");
  assert.equal(await match.getAttribute("data-index"), "0");
  await find.fill("lAkE");
  assert.equal(await reader.locator("#find-count").innerText(), "1 / 2");
  assert(await reader.evaluate(() => CSS.highlights.get("found")!.size > 0));
  await reader.locator("#translation-only").click();
  assert.equal(await match.count(), 0);
  assert.equal(await reader.locator("#find-count").innerText(), "无匹配");
  assert.equal(await columns.getAttribute("aria-pressed"), "false");
  assert(await columns.isVisible());
  await reader.locator("#bilingual").click();
  assert.equal(await columns.getAttribute("aria-pressed"), "true");
  await find.fill(".*[");
  assert.equal(await match.count(), 0, "query must be literal");
  await find.fill("山脊");
  assert.deepEqual(await reader.evaluate(() => ["found", "matches"].map(k => CSS.highlights.get(k)?.size)), [1, 1]);
  assert.equal(await reader.locator("#find-close:visible").count(), 1);
  assert.equal(await find.getAttribute("type"), "text");
  assert(await reader.locator(".reader-tools").evaluate(el => el.getBoundingClientRect().top === 0 && el.clientHeight <= 56));
  await reader.screenshot({ path: snap("find") });
  await fits(reader, 320, 680, "dark", "find-320");
  assert(await columns.isHidden());
  await find.press("Escape");
  assert(await reader.locator("#find-open").evaluate(el => document.activeElement === el));
  assert.equal(await match.count(), 0);
  await reader.setViewportSize({ width: 1280, height: 900 });
  await columns.click();
  assert.equal(await download(), md);
  assert.equal((await calls()).length, actionsBefore);
  pass("reading · side by side, literal local find, wrapped selection, hidden source, Escape and no generation");
  await fits(reader, 390, 844, "dark", "reading-mobile");
  await fits(reader, 320, 680, "light", "reading-320");
  const edit = reader.locator("#edit-text");
  const noMoreRequests = (await calls()).length;
  await reader.locator(".edit-action").first().click();
  await edit.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 2));
  await reader.keyboard.insertText("畔");
  assert.equal(await edit.inputValue(), "湖畔的清晨");
  await edit.press("Control+Enter");
  await reader.locator("#file-menu summary").click();
  await reader.locator("#edits").click();
  await reader.locator("#find-open").click();
  await find.fill("湖畔的清晨");
  assert.equal(await match.count(), 1);
  await find.press("Escape");
  assert((await download()).includes("湖畔的清晨"));
  await reader.locator(".edit-action").first().click();
  await reader.locator("#undo-edit").click();
  await reader.locator("#save-edit").click();
  assert.equal(await download(), md);
  assert(await reader.locator("#edits").evaluate(el => el.hasAttribute("hidden")));
  await reader.locator(".edit-action").last().click();
  await edit.fill("没有链接");
  await reader.locator("#save-edit").click();
  await reader.locator("#edit-error").waitFor();
  assert(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await reader.keyboard.press("Escape");
  assert.equal((await calls()).length, noMoreRequests);
  pass("local correction · edit at the caret, download, undo, marker validation and escape");
  await checkPassageSuggestion({ reader, worker, calls, pick, translate, download });
  await fits(reader, 1440, 900, "dark", "reading-dark");
  await reader.locator("#translation-only").click();
  assert(!(await download()).includes(story[0][0]));
  await reader.locator("#bilingual").click();
  await pick("drop.txt", "Discard this file", false);
  assert.equal(await reader.locator("#filename").textContent(), "The Lake.md");
  await reader.setViewportSize({ width: 1280, height: 900 });
  await reader.emulateMedia({ colorScheme: "light" });
  pass("Markdown · local preview, bilingual and translation-only download, code, links, replace cancellation");
  const continuous = Array.from({ length: 96 }, (_, n) => story[1 + (n % 5)][0]).join("\n\n");
  await pick("long.txt", continuous);
  const beforeLong = (await calls()).length;
  const beforeRequests = await worker.evaluate(() => nativeFixture.requests.length);
  await translate();
  // The first occurrence has no reference. In subsequent cycles it follows
  // two sentences, unlike the other four passages whose context is stable.
  const translated = (await calls()).slice(beforeLong);
  assert.deepEqual(translated.sort(), [...story.slice(1).map(row => row[0]), story[1][0]].sort());
  const references = await worker.evaluate(({start, line}) => nativeFixture.requests.slice(start)
    .filter(batch => batch.texts.includes(line)).map(batch => batch.preceding ?? []), {start: beforeRequests, line: story[1][0]});
  assert.deepEqual(references.sort((a,b) => a.length-b.length), [[], [story[4][0], story[5][0]]]);
  const middle = reader.locator('[data-index="43"]');
  await middle.evaluate(row => window.scrollTo(0, row.getBoundingClientRect().top + scrollY - 74));
  await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const beforeTop = (await middle.boundingBox())!.y;
  await columns.click();
  const columnTop = (await middle.boundingBox())!.y;
  assert(Math.abs(columnTop - beforeTop) <= 2, "columns moved the current reading row");
  await reader.locator("#translation-only").click();
  const translatedTop = (await middle.boundingBox())!.y;
  assert(Math.abs(translatedTop - beforeTop) <= 2, "changing language view lost the reader's place");
  await reader.locator("#bilingual").click();
  await columns.click();
  assert.equal((await calls()).length - beforeLong, translated.length);
  const restoredTop = (await middle.boundingBox())!.y;
  assert(Math.abs(restoredTop - beforeTop) <= 2, "returning to dual mode lost the reader's place");
  console.log("reading anchor", { beforeTop, columnTop, translatedTop, restoredTop });
  pass("reader · keep position across columns and translation-only mode, reuse only passages with matching context");
}

async function checkDocuments({ reader, worker, calls, pick, translate, download }: FileActions) {
  const word = Buffer.from(docx);
  const book = Buffer.from(epub);
  for (const [name, bytes] of [["lake.docx", word], ["lake.epub", book]] as const) {
    await pick(name, bytes);
    assert.equal(await reader.locator(".source").first().innerText(), "A quiet morning");
    assert.equal(await reader.locator(".source").count(), 2);
    if (name.endsWith(".epub")) assert.deepEqual(await reader.locator(".location").allTextContents(), ["第 1 章", "第 2 章"]);
    await translate();
    const saved = reader.waitForEvent("download");
    await reader.locator("#download").click();
    const native = await saved;
    assert(native.suggestedFilename().endsWith("." + name.split(".").pop()));
    const data = await readFile(await native.path());
    const files = unzipSync(data);
    const xml = strFromU8(files[name.endsWith("epub") ? "Book/b.xhtml" : "word/document.xml"]);
    assert(xml.includes("静谧的清晨") && xml.includes("A quiet "));
    await reader.locator("#file-menu summary").click();
    const fallback = reader.waitForEvent("download");
    await reader.locator("#download-text").click();
    assert((await readFile(await (await fallback).path(), "utf8")).includes("静谧的清晨"));
    pass(name + " · native bilingual output and separate text export");
  }
  const styled = unzipSync(word);
  styled["word/document.xml"] = strToU8(strFromU8(styled["word/document.xml"])
    .replace("<w:t>morning", "<w:rPr><w:b/></w:rPr><w:t>morning"));
  const requestStart = await worker.evaluate(() => nativeFixture.requests.length);
  await pick("styled.docx",zipSync(styled));
  await translate();
  assert(await worker.evaluate(from => nativeFixture.requests.slice(from)
    .some(command => command.layouts?.includes("()")),requestStart), "native adapter lost the Word run boundaries");
  pass("Word · styled passage reaches the host with paired formatting metadata");
  const pdfPage = await reader.context().newPage();
  await pdfPage.setContent('<p style="page-break-after:always">A quiet morning</p><p>The ferry arrives at seven.</p>');
  const pdf = await pdfPage.pdf();
  await pdfPage.close();
  await pick("lake.pdf", pdf);
  assert.deepEqual(await reader.locator(".location").allTextContents(), ["第 1 页", "第 2 页"]);
  await verifyPages(reader);
  await translate();
  const pdfCalls = (await calls()).length;
  const pdfPane = reader.locator("#pdf-pane");
  const pdfColumns = reader.locator("#columns");
  await pdfPane.waitFor();
  await pdfColumns.click();
  assert(await pdfPane.isHidden());
  assert.equal(await pdfColumns.getAttribute("aria-pressed"), "true");
  await reader.setViewportSize({ width: 390, height: 844 });
  await pdfColumns.waitFor({ state: "hidden" });
  await reader.setViewportSize({ width: 1280, height: 900 });
  await pdfColumns.waitFor();
  assert.equal(await pdfColumns.getAttribute("aria-pressed"), "true");
  assert(await pdfPane.isHidden());
  await reader.locator("#original").click();
  await pdfPane.waitFor();
  assert.equal(await pdfColumns.getAttribute("aria-pressed"), "false");
  await verifyExport(reader, await download(), output);
  await reader.locator("#translation-only").click();
  const text = await download();
  assert(text.includes("静谧的清晨") && !text.includes("A quiet morning") && !text.includes("data:image"));
  await reader.locator("#bilingual").click();
  assert.equal((await calls()).length,pdfCalls);
  pass("PDF · two-way links, canvas, zoom, printable offline bilingual and translation-only export");
}

async function checkRecovery({ reader, worker, calls, pick, download }: FileActions) {
  const match = reader.locator("#passages [data-match]");
  const find = reader.locator("#find-text");
  assert(!(await calls()).some(text => text.includes("keep-local")));
  await pick("hello.txt", story.map(t => t[0]).join("\n\n"));
  await worker.evaluate(() => nativeFixture.delay = 360);
  await reader.locator("#translate").click();
  await eventually(async () => await worker.evaluate(() => nativeFixture.requests.at(-1)?.kind === "document"), "document calls");
  await reader.locator("#translate").click();
  await delay(430);
  assert.equal(await reader.locator('[data-state="done"]').count(), 0);
  assert(await worker.evaluate(() => nativeFixture.cancelled > 0));
  await worker.evaluate(() => { nativeFixture.delay = 10; nativeFixture.mode = "error:INVALID_RESPONSE"; });
  await reader.locator("#translate").click();
  await reader.getByRole("button", {name:"继续",exact:true}).waitFor();
  const blocked = reader.locator('[data-state="failed"]');
  const misses = await blocked.count();
  assert(misses > 1);
  assert.equal(await blocked.locator(".result").count(), 0);
  assert.equal(await reader.locator(".retry-action,#next-failed,#failed-count,#file-progress").count(), 0);
  assert(await reader.locator("#file-error").isHidden());
  assert(await reader.locator("#download").isHidden());
  await reader.setViewportSize({ width: 320, height: 844 });
  await reader.screenshot({path: snap("original-mobile")});
  // Reconnect once for one passage. Previously rejected peers can finish first.
  const start = (await calls()).length;
  await worker.evaluate(text => Object.assign(nativeFixture, {mode:"ok",failuresLeft:1,failText:text}), story[0][0]);
  await reader.locator("#translate").click();
  await reader.waitForFunction(n => document.querySelectorAll('[data-state="done"]').length >= n, misses - 1);
  await reader.locator("#download").waitFor();
  const retried = (await calls()).slice(start);
  assert.equal(retried.filter(t => t === story[0][0]).length, 2);
  assert.equal(retried.length, misses+1);
  assert.equal(await blocked.count(), 0);
  assert(await reader.locator("#file-error").isHidden());
  await worker.evaluate(() => { nativeFixture.failText = ""; });
  await reader.setViewportSize({ width: 1280, height: 900 });
  assert((await download()).includes(story[2][1]));
  await reader.screenshot({path: snap("file-recovered")});
  pass("reader · rejected text stays original on narrow screens without a retry list");
  pass("TXT · stop, discard late replies, recover one transient passage and download");
  const large = Array.from({ length: 1500 }, (_, i) => `This is paragraph ${i} in the **annotated** field guide beside the lake.`).join("\n\n");
  await pick("Long.md", large);
  const rows = reader.locator("#passages section");
  assert.equal(await rows.count(), 1500);
  await reader.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await eventually(async () => /paragraph 1499/u.test(await rows.last().innerText()), "last group must paint");
  assert(await rows.last().evaluate(r => r.getBoundingClientRect().top < innerHeight && r.getBoundingClientRect().bottom > 0));
  await reader.locator("#find-open").click();
  await find.fill("paragraph 713 ");
  assert.equal(await match.getAttribute("data-index"), "713");
  await eventually(async () => match.evaluate(r => {
    const box = r.getBoundingClientRect();
    return box.top >= document.querySelector(".reader-tools")!.getBoundingClientRect().bottom && box.bottom < innerHeight;
  }), "a distant match in a large document must be visible");
  await find.press("Escape");
  const parsing = reader.waitForEvent("worker", w => w.url().endsWith("markdown-worker.js"));
  await reader.locator("#file").setInputFiles({ name: "Interrupted.md", mimeType: "text/markdown", buffer: Buffer.from(large.repeat(4)) });
  const background = await parsing;
  const closed = background.waitForEvent("close");
  await pick("Replacement.txt", "Read this instead.");
  await closed;
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator(".source").textContent(), "Read this instead.");
  pass("large Markdown · read the last group, replace while parsing, terminate the worker");
}
