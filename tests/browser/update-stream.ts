import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

export const streams = ["text","replace","node","span","neighbour","paced"] as const;
export interface StreamCase { count: number; mode: typeof streams[number]; only: boolean }
interface Call { kind: "intro" | "draft" | "extra"; start: number; length: number; aborted?: number; end?: number }
const intro = "The first ferry leaves before sunrise, taking passengers to the small village on the far shore.";
const extra = "An independent paragraph appears once and should be translated on its own.";
const prefix = "A painter described the early morning on the lake and how the light reached the far shore just before sunrise.";

/** Measure dispatches, including cancelled work. The source is written by
 * one timer and the simulated provider answers on another. Keep both traces. */
export async function updateStream({count, mode, only}: StreamCase) {
  document.body.innerHTML = `<main><p>${intro}</p><section></section></main>`;
  const main = document.querySelector("main")!;
  const stream = document.querySelector("section")!;
  const sentence = (i: number) => prefix + Array.from({length:i}, (_,n) => " colour" + n).join("") + (i===count ? "." : "");
  const calls: Call[] = [];
  const writes: number[] = [];
  const start = performance.now();
  const now = () => Math.round(performance.now()-start);
  const period = mode === "paced" ? 68 : 22;
  const engine = new PageTranslator(document, {
    async translate(_job,_settings,blocks,options) {
      if (blocks.length !== 1) throw Error("Expected a single passage");
      const {id,text} = blocks[0];
      const kind = text === intro ? "intro" : text === extra ? "extra" : "draft";
      const call: Call = {kind,start:now(),length:text.length};
      calls.push(call);
      await new Promise<void>(resolve => {
        const done = setTimeout(resolve,70);
        options?.signal?.addEventListener("abort", () => {
          if (call.end !== undefined) return;
          call.aborted = now();
          clearTimeout(done);
          resolve();
        }, {once:true});
      });
      call.end = now();
      return {ok:true,result:[{id,text:kind === "draft" ? "草稿"+text.length : kind === "intro" ? "渡船" : "独立段落"}]};
    },
    async cancel() {},
  });
  engine.setSchedule({workers:4,useContext:true,individual:true});
  if (only) engine.setDisplayMode("translation-only");
  try {
    engine.handle("start","job","settings");
    await engine.whenIdle();
    const p = document.createElement("p");
    stream.append(p);
    let appended: number | undefined;
    for (let i = 1; i <= count; i++) {
      if (i > 1) await new Promise(resolve => setTimeout(resolve,period));
      writes.push(now());
      const text = sentence(i);
      if (mode === "node") stream.innerHTML = `<p>${text}</p>`;
      else if (mode === "span") p.innerHTML = `<span>${text}</span>`;
      else if (!p.firstChild || mode === "replace") p.textContent = text;
      else p.firstChild.textContent = text;
      if (mode === "neighbour" && i === 6) {
        appended = now();
        const known = document.createElement("p");
        known.textContent = extra;
        main.append(known);
      }
    }
    await engine.whenIdle();
    const end = now();
    const results = [...main.querySelectorAll(".folio-translation")].map(p => p.textContent);
    const expected = ["渡船","草稿"+sentence(count).length];
    if (appended !== undefined) expected.push("独立段落");
    if (JSON.stringify(results) !== JSON.stringify(expected)) throw Error("Stale or missing translation: " + results);
    engine.handle("restore");
    await engine.whenIdle();
    if (stream.textContent !== sentence(count)) throw Error("Restore erased the site's latest text");
    const sent = calls.filter(e => e.kind === "draft");
    const neighbour = calls.filter(e => e.kind === "extra");
    if (calls.filter(e=>e.kind==="intro").length !== 1 || neighbour.length !== Number(appended !== undefined)) {
      throw Error("An unrelated paragraph was sent twice");
    }
    const last = writes.at(-1)!;
    return {
      mode,only,count,period,writes,calls,appended,requests:sent.length,cancelled:sent.filter(e=>e.aborted !== undefined).length,
      finalDispatch:sent.at(-1)!.start-last,finalResult:end-last,
      otherDispatch:appended === undefined ? null : neighbour[0].start-appended,
    };
  } finally { engine.dispose(); }
}
