import { sampleScroll } from "./scroll-sample.js";
import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

export type Workload = "jump" | "immediate" | "flow" | "scroll";
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function measureReading(kind: Workload) {
  const count = kind === "jump" ? 1_600 : kind === "flow" ? 800 : kind === "scroll" ? 1_000 : 240;
  const size = 90;
  document.body.innerHTML = `<style>body,p{margin:0}p{height:${size}px;line-height:24px}.folio-translation{display:block}</style>
    <main>${Array.from({ length: count }, (_, i) =>
      `<p>Passage ${i}. The first ferry leaves before sunrise. A short walk from the pier leads to a quiet lake.</p>`).join("")}</main>`;
  window.scrollTo(0, 0);
  await frame();
  await frame();
  const paragraphs = document.querySelectorAll("p");
  const original = Range.prototype.getClientRects;
  let measurements = 0, requests = 0, cancelled = 0;
  let dispatch: number | undefined;
  const control = kind === "scroll" ? await sampleScroll() : undefined;
  const longTasks: number[] = [];
  const monitor = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(e => e.duration)));
  monitor.observe({ type: "longtask" });
  Range.prototype.getClientRects = function () { measurements++; return original.call(this); };
  const starts: number[] = [];
  const translator = new PageTranslator(document, {
    async translate(_job, _settings, blocks, options) {
      requests++;
      dispatch ??= performance.now() - starts[0];
      options?.signal?.addEventListener("abort", () => { cancelled++; }, { once: true });
      const result = blocks.map(({ id, text }) => ({
        id, text: `第 ${text.match(/\d+/)?.[0]} 段。头班渡船在日出前出发。沿码头走不远，就能看见一片宁静的湖。`,
      }));
      if (kind === "jump") {
        await window.readingDelay(12);
        options?.onProgress?.(result);
        await window.readingDelay(13);
      }
      return { ok: true, result };
    },
    async cancel() {},
  });
  const stops = [];
  const now = () => performance.now() - starts.at(-1)!;
  try {
    for (const index of kind === "jump" ? [0, 960, 368] : [0]) {
      const startReads = measurements;
      const group = Array.from(paragraphs).slice(index, index + 8);
      const hasText = (p: HTMLElement) => !!p.querySelector(".folio-translation")?.textContent;
      const complete = (p: HTMLElement) => !!p.querySelector(".folio-translation:not([aria-busy])")?.textContent;
      const ready = group.filter(hasText).length;
      starts.push(performance.now());
      if (index === 0) translator.handle("start", "article", "one");
      else window.scrollTo(0, index * size);
      const sync = now();
      let first: number | null = null, finished: number | null = null;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { observer.disconnect(); reject(Error("Untranslated viewport: " + index)); }, 15_000);
        const check = () => {
          if (!ready && first === null && group.some(hasText)) first = now();
          if (group.every(complete)) {
            finished = now();
            clearTimeout(timer);
            observer.disconnect();
            resolve();
          }
        };
        const observer = new MutationObserver(check);
        observer.observe(document.body, { childList: true, attributes: true, subtree: true });
        check();
      });
      await frame();
      const nextFrame = now();
      if (Math.abs(window.scrollY - index * size) > 1 || group.some((p, i) =>
        !p.querySelector(".folio-translation")?.textContent?.startsWith(`第 ${i + index} 段。`))) {
        throw Error("Wrong text or viewport");
      }
      stops.push({ index, ready, first, finished, nextFrame, sync, measurements: measurements - startReads });
    }
    let all: number | null = null, replay: number | null = null;
    if (kind === "immediate") {
      await translator.whenIdle();
      all = now();
      const calls = requests;
      translator.handle("restore");
      await translator.whenIdle();
      await frame();
      const before = performance.now();
      translator.handle("start", "again", "one");
      await translator.whenIdle();
      replay = performance.now() - before;
      if (requests !== calls || document.querySelectorAll(".folio-translation").length !== count) throw Error("Invalid replay");
    }
    const frames: { index: number; reads: number; gap: number }[] = [];
    if (kind === "flow") {
      await translator.whenIdle();
      await frame();
      if (document.querySelectorAll(".folio-translation").length !== count) throw Error("Missing output before scrolling");
      const calls = requests;
      measurements = 0;
      longTasks.length = 0;
      const sequence = Array.from({ length: 36 }, (_, n) => n < 18 ? n + 1 : 540 - n);
      for (const index of sequence) {
        const previous = measurements;
        const time = performance.now();
        window.scrollTo(0, index * size);
        await frame();
        frames.push({ index, reads: measurements - previous, gap: performance.now() - time });
        if (Math.abs(window.scrollY - index * size) > 1) throw Error("Viewport moved");
      }
      await translator.whenIdle();
      await frame();
      if (requests !== calls) throw Error("Rereading generated extra calls");
      const starts = translator.getDiagnostics().filter(e => e.stage === "reading.started" && e.values?.fromScroll);
      if (!starts.length || starts.some(e => e.values?.blocks !== 8 || e.values?.alreadyCompleted !== 8)) {
        throw Error("Bad scroll membership: " + JSON.stringify(starts.slice(-4)));
      }
    }
    let scroll, renderTasks, renderMs, scrollReads;
    if (kind === "scroll") {
      await translator.whenIdle();
      renderMs = now();
      await frame();
      await frame();
      if (document.querySelectorAll(".folio-translation").length !== count) throw Error("Missing translations");
      const calls = requests;
      renderTasks = longTasks.slice();
      const beforeScroll = measurements;
      scroll = await sampleScroll();
      scrollReads = measurements - beforeScroll;
      await translator.whenIdle();
      if (requests !== calls) throw Error("Unexpected translation during reread");
    }
    const state = translator.getState();
    if (state.total !== count || state.failed || (kind === "immediate" && state.completed !== count)) throw Error(JSON.stringify(state));
    const reads = measurements;
    translator.handle("stop");
    await frame();
    await frame();
    const events = translator.getDiagnostics().filter(e => kind === "flow"
      ? e.stage === "reading.started" && e.values?.fromScroll : e.stage !== "viewport.changed");
    return { kind, count, stops, dispatch, all, replay, completed: state.completed, requests, cancelled, reads, longTasks, events, frames, control, renderTasks, scroll, renderMs, scrollReads };
  } finally {
    translator.dispose();
    monitor.disconnect();
    Range.prototype.getClientRects = original;
  }
}

declare global {
  interface Window {
    measureReading: typeof measureReading;
    readingDelay(ms: number): Promise<void>;
  }
}
window.measureReading = measureReading;
