import { checkRecent, checkSwitchSafety } from "./check-recent.js";
import { checkBookmarkPreview, checkJumpOnOpen } from "./check-bookmark.js";
import { checkLargeCorrection } from "./check-reader-terms.js";
import { exerciseRevision } from "./test-revision.js";
import { sampleScroll } from "../tests/browser/scroll-sample.js";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Page, Worker } from "playwright";
import { vtt } from "../tests/fixtures/reading.js";

interface Case {
  reader: Page;
  worker: Worker;
  pass: (line: string) => void;
  snap: (file: string) => string;
}

export async function exerciseShelf({reader, worker, pass, snap}: Case) {
  const count = () => worker.evaluate(() => nativeFixture.calls.length);
  const file = (page: Page, name: string, data: string) => page.locator("#file").setInputFiles({
    name, mimeType: "text/plain", buffer: Buffer.from(data),
  });
  const keep = reader.locator("#keep-book");
  const menu = reader.locator("#file-menu summary");
  const saved = reader.locator("#passages [data-state=done]");
  const ready = () => reader.waitForFunction(() => !!sessionStorage.getItem("folio.activeBook") &&
    !document.querySelector<HTMLInputElement>("#keep-book")?.disabled);
  const flush = () => reader.waitForFunction(() => !document.querySelector("[data-saving]"));

  const source = Array.from({ length: 32 }, (_,i) => "Record " + i + " walks along the bay.").join("\n\n");
  await file(reader, "A long walk.txt", source);
  await menu.click();
  await keep.waitFor();
  assert.equal(await keep.isChecked(), false);
  await keep.check();
  await ready();
  await reader.screenshot({ path: snap("shelf-menu") });
  await menu.click();
  await worker.evaluate(() => nativeFixture.delay = 200);
  await reader.locator("#translate").click();
  await saved.first().waitFor();
  await reader.locator("#translate").click();
  await flush();
  const n = await saved.count();
  assert(n > 0 && n < 32);
  const before = await count();
  await menu.click();
  const action = reader.waitForEvent("download");
  await reader.locator("#download-partial").click();
  const part = await action;
  assert(part.suggestedFilename().includes("未完"));
  const text = await readFile(await part.path(), "utf8");
  assert(text.includes("模拟译文") && text.includes("Record 31 walks"));
  const timing: number[] = [];
  for (let i = 0; i < 5; i++) {
    await reader.reload();
    await reader.waitForFunction(n => document.querySelectorAll("[data-state=done]").length === n, n);
    timing.push(await reader.evaluate(() => performance.getEntriesByName("folio.reader.restored")[0].startTime));
    assert(await keep.isChecked());
  }
  assert.equal(await count(), before);
  console.log("interrupted file: navigation to restored content ms", timing);
  await worker.evaluate(() => nativeFixture.delay = 5);
  await reader.locator("#translate").click();
  await reader.locator("#download").waitFor();
  await flush();
  assert.equal(await count() - before, 32 - n);
  pass("shelf · partial export, reload with no requests, resume unfinished rows only");

  const other = await reader.context().newPage();
  await other.goto(reader.url());
  await other.locator("#recent-list .quiet").first().click();
  await other.locator("#download").waitFor();
  const finished = await count();
  await reader.locator(".edit-action").first().click();
  await reader.locator("#edit-text").fill("本机校订。");
  await reader.locator("#save-edit").click();
  await flush();
  await other.locator(".edit-action").first().click();
  await other.locator("#edit-text").fill("旧页不应覆盖。");
  await other.locator("#save-edit").click();
  await other.locator("#file-error").waitFor();
  assert(!(await other.locator("#keep-book").isChecked()));
  await other.close();
  await reader.reload();
  await reader.locator("#download").waitFor();
  assert.equal(await reader.locator(".result").first().textContent(), "本机校订。");
  assert.equal(await reader.locator("[data-edited]").count(), 1);
  await reader.locator(".edit-action").first().click();
  await reader.locator("#undo-edit").click();
  await reader.locator("#save-edit").click();
  await flush();
  assert.equal(await count(), finished);
  pass("shelf · edits survive reload, stale tabs cannot overwrite, undo stays local");

  await file(reader, "A long walk.txt", "Different bytes. Same name.");
  await reader.getByText("Different bytes. Same name.", { exact: true }).waitFor();
  assert(!await keep.isChecked());
  assert.equal(await saved.count(), 0);
  await file(reader, "Another title.txt", source);
  await reader.locator("#download").waitFor();
  assert(await keep.isChecked());
  assert.equal(await count(), finished);
  await exerciseRevision(reader,worker,snap);
  pass("review · stop, reload and rejection retain the draft, edits stay local and reversible");
  await menu.click();
  await keep.uncheck();
  await reader.waitForFunction(() => !document.querySelector<HTMLInputElement>("#keep-book")!.disabled);
  await reader.reload();
  await reader.locator("#choose").waitFor();
  assert.equal(await reader.locator("#recent-list .quiet").count(), 0);
  await file(reader, "Original.vtt", vtt);
  await reader.locator(".cue").first().waitFor();
  await menu.click();
  await keep.check();
  await ready();
  await menu.click();
  await reader.locator("#translate").click();
  await reader.locator("#download").waitFor();
  await flush();
  const savedCues = await count();
  await reader.reload();
  await reader.locator("#download").waitFor();
  assert.equal(await reader.locator(".cue[data-state=done]").count(), 6);
  assert.equal(await reader.locator(".location").nth(1).textContent(), "00:03");
  assert.equal(await reader.locator("video").getAttribute("src"), null);
  assert.equal(await count(), savedCues);
  await reader.locator("#file-menu summary").click();
  await reader.locator("#polish-file").click();
  await reader.locator("#confirm").click();
  await reader.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#download")?.hidden);
  await flush();
  assert.equal(await count() - savedCues, 6);
  assert.equal(await worker.evaluate(() => nativeFixture.requests.at(-1)?.polish), true);
  await menu.click();
  await keep.uncheck();
  await reader.waitForFunction(() => !document.querySelector<HTMLInputElement>("#keep-book")!.disabled);
  await delay(10);
  pass("shelf · byte identity, removal, subtitle resume without media, explicit full review");

  await reader.reload();
  await reader.locator("#choose").waitFor();
  const total = 3000;
  const doc = Array.from({length: total}, (_,i) => "Paragraph " + i % 10 + " follows the shoreline past the ferry.").join("\n\n");
  await file(reader, "Reading.md", doc);
  await reader.locator(".passage").first().waitFor();
  await reader.locator("#translate").click();
  await reader.locator("#download").waitFor();
  await menu.click();
  await keep.check();
  await ready();
  await flush();
  const now = await count();
  const timings = [];
  const reference = await reader.context().newPage();
  await reference.setContent('<body style="font:19px/1.8 Georgia">' + "<p>Walking along the shore.</p>".repeat(100) + "</body>");
  await reference.bringToFront();
  const control = await reference.evaluate(async () => {
    const times = [];
    let last = performance.now();
    for (let i = 0; i < 60; ++i) {
      await new Promise(requestAnimationFrame);
      const next = performance.now();
      times.push(next - last);
      last = next;
    }
    return { width: innerWidth, height: innerHeight, scale: devicePixelRatio, times };
  });
  await reference.close();
  await reader.bringToFront();
  await reader.addInitScript(() => {
    if (!location.href.endsWith("/reader.html")) return;
    const data = { screen: 0, frames: [] as number[], tasks: [] as number[] };
    Object.assign(window, { shelfPerf: data });
    new PerformanceObserver(list => data.tasks.push(...list.getEntries().map(t=>t.duration))).observe({type:"longtask"});
    const frame = { sample() {
      if (data.frames.length < 12) data.frames.push(Math.round(performance.now()));
      const rows = document.querySelectorAll("#passages section");
      if (rows.length && rows[0].querySelector(".result")) {
        for (const row of rows) {
          if (row.getBoundingClientRect().top > innerHeight) break;
          if (!row.querySelector(".result")?.textContent) { requestAnimationFrame(frame.sample); return; }
        }
        data.screen = performance.now();
      } else requestAnimationFrame(frame.sample);
    } };
    requestAnimationFrame(frame.sample);
  });
  for (let i = 0; i < Number(process.env.FOLIO_RESTORE_ROUNDS ?? 3); i++) {
    await reader.reload();
    await reader.waitForFunction(() => "shelfPerf" in window &&
      (window.shelfPerf as {screen: number}).screen > 0 && performance.getEntriesByName("folio.reader.restored").length);
    assert.equal(await saved.count(), total);
    timings.push(await reader.evaluate(() => ({
      ...((window as unknown as {shelfPerf: {screen:number}}).shelfPerf),
      visibility: document.visibilityState, paints: performance.getEntriesByType("paint").map(p=>Math.round(p.startTime)),
      stages: performance.getEntriesByType("mark").filter(m => m.name.startsWith("folio.reader")).map(m=>[m.name.split(".").at(-1), Math.round(m.startTime)]),
      full: performance.getEntriesByName("folio.reader.restored")[0].startTime,
    })));
  }
  const openings = [];
  // A press can be held before the click. Record both ends of the gesture
  // so an overlapping local read can never be mistaken for free work.
  const delays = timings.flatMap((_, i) => process.env.FOLIO_GESTURE === "1"
    ? (i % 2 ? [85, 0] : [0, 85]) : [0]);
  for (const delay of delays) {
    await reader.goto(reader.url().replace("reader.html", "options.html"));
    await reader.goto(new URL("reader.html", reader.url()).href);
    const recent = reader.locator("#recent-list .quiet").first();
    await recent.waitFor();
    await recent.evaluate(el => el.addEventListener("click", () => {
      performance.mark("resume");
      setTimeout(() => performance.mark("turn"), 0);
      requestAnimationFrame(() => performance.mark("frame"));
    }, {once:true, capture:true}));
    await recent.evaluate(el => el.addEventListener("pointerdown",
      () => performance.mark("press"), {once:true, capture:true}));
    await recent.click({delay});
    await reader.waitForFunction(() => "shelfPerf" in window &&
      (window.shelfPerf as {screen: number}).screen > 0 && performance.getEntriesByName("folio.reader.restored").length);
    openings.push(await reader.evaluate(delay => {
      const data = (window as unknown as {shelfPerf: {screen:number, tasks:number[]}}).shelfPerf;
      const at = performance.getEntriesByName("resume")[0].startTime;
      return {
        delay,
        hold: at - performance.getEntriesByName("press")[0].startTime,
        turn: performance.getEntriesByName("turn")[0]?.startTime - at,
        frame: performance.getEntriesByName("frame")[0]?.startTime - at,
        read: performance.getEntriesByName("folio.reader.read")[0]?.startTime - at,
        loaded: performance.getEntriesByName("folio.reader.loaded")[0]?.startTime - at,
        preview: performance.getEntriesByName("folio.reader.preview")[0]?.startTime - at,
        full: performance.getEntriesByName("folio.reader.restored")[0]?.startTime - at,
        screen: data.screen - at, tasks: data.tasks,
      };
    }, delay));
    assert.equal(await saved.count(), total);
  }
  const scroll = [];
  if (process.env.FOLIO_BENCHMARK_SCROLL === "1") {
    for (let i = 0; i < timings.length; ++i) scroll.push(await reader.evaluate(sampleScroll));
  }
  assert.equal(await count(), now);
  console.log("restored", total, "reload", timings.map(t=>Math.round(t.screen)).join(","),
    "from list", openings.map(t=>Math.round(t.screen)).join(","));
  await writeFile("test-results/restore.json", JSON.stringify({ source: "fixed", total, control, scroll, timing, timings, openings, requests: 0 }, null, 2));
  const second = await reader.context().newPage();
  await second.goto(reader.url());
  const openSaved = async () => {
    await second.locator("#recent-list .quiet").first().click();
    await second.locator("#download").waitFor();
  };
  await openSaved();
  const row = second.locator("section[data-index='1701']");
  const firstSpot = () => row.evaluate(el => el.getBoundingClientRect().top);
  await row.evaluate(el => { el.scrollIntoView(); scrollBy(0,18); });
  await second.waitForFunction(() => {
    const stored = JSON.parse(sessionStorage.getItem("folio.position") ?? "null");
    return stored?.spot?.index === 1701;
  });
  const first = await firstSpot();
  await second.reload();
  await second.locator("#download").waitFor();
  await second.waitForFunction(before => {
    const first = document.querySelector("section[data-index='1701']")?.getBoundingClientRect();
    return first && Math.abs(first.top - before) < 3;
  },first);
  await delay(200);
  const after = await firstSpot();
  assert(Math.abs(first-after) <= 3, "the reading position changed after reload");
  await second.goto(reader.url().replace("reader.html","options.html"));
  await second.setViewportSize({width:390,height:844});
  await second.goto(reader.url());
  await openSaved();
  await second.waitForFunction(() => {
    const box = document.querySelector("section[data-index='1701']")?.getBoundingClientRect();
    return box && box.top < 110 && box.bottom > 54;
  });
  await delay(250);
  const narrow = await row.boundingBox();
  assert(narrow && narrow.y < 110 && narrow.y + narrow.height > 54, "reflow displaced bookmark");
  console.log("spot", {first,after,narrow:narrow.y});
  await checkBookmarkPreview(second, snap("restore-narrow"));
  await checkJumpOnOpen(second);
  pass("shelf · new navigation during restore keeps its own position");
  pass("shelf · the saved line is readable at the bookmark before parsing");
  assert.equal(await count(), now);
  await second.close();
  pass("shelf · reopen at the same paragraph after reload and cross-width reflow");
  await checkLargeCorrection(reader,total);
  assert.equal(await count(),now);
  const settings = await reader.context().newPage();
  await settings.goto(new URL("options.html#cache-settings",reader.url()).href);
  await settings.locator("a[href='#cache-settings']").click();
  settings.once("dialog", d=>d.accept());
  await settings.locator("#books-clear").click();
  await reader.waitForFunction(() => !document.querySelector<HTMLInputElement>("#keep-book")?.checked);
  await settings.close();
  await reader.reload();
  await reader.locator("#choose").waitFor();
  assert.equal(await reader.locator("#recent-list .quiet").count(), 0);
  const remaining = await reader.evaluate(() => new Promise<number>((resolve, reject) => {
    const req = indexedDB.open("folio-reader");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const count = db.transaction("originals").objectStore("originals").count();
      count.onsuccess = () => { db.close(); resolve(count.result); };
      count.onerror = () => reject(count.error);
    };
  }));
  assert.equal(remaining, 0, "clearing the shelf must also remove saved reading windows");
  pass("shelf · 3000 saved passages, no model traffic, clear from settings reaches reader");
  await checkRecent(reader);
  assert.equal(await count(), now);
  await checkSwitchSafety(reader);
  assert.equal(await count(), now + 1);
}
