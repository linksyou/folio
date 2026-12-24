import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

/** Exercise the real retained-page cache in the middle of a long article.
 * Count live geometry cursors and read/write interleaving, not wall time. */
export async function replayRegression() {
  return { name:"page-replay", short:await check(200), long:await check(1000) };
}

async function check(count: number) {
  const selected = Math.floor(count * .645);
  document.body.innerHTML = `<style>body,p{margin:0}p{height:90px}.folio-translation{display:block}</style>
    <main>${Array.from({length:count},(_,i)=>`<p>The first ferry leaves before sunrise at the north pier, stop ${i}.</p>`).join("")}</main>`;
  const target = document.querySelectorAll("p")[selected];
  target.scrollIntoView();
  const before = target.getBoundingClientRect().top;
  const create = document.createRange;
  const rects = Range.prototype.getClientRects;
  let ranges = 0, calls = 0, replay = false, firstRead = -1;
  let firstCallback = -1, sampled = 0;
  const translator = new PageTranslator(document, {
    async translate(_job, _revision, blocks) {
      calls++;
      return {ok:true, result:blocks.map(b=>({id:b.id, text:"北码头的首班渡船日出前开，站点 " + b.text.match(/\d+/)?.[0]}))};
    },
    async cancel() {},
  }, {onOutput(node, job) {
    if (job !== "repeat") return;
    if (!sampled++) firstCallback = document.querySelectorAll(".folio-translation").length;
    // The installed content script reads geometry to time the first visible
    // output. Exercise that path here, including callbacks above the reader.
    node.getBoundingClientRect();
  }});
  try {
    document.createRange = function () { ranges++; return create.call(this); };
    Range.prototype.getClientRects = function () {
      if (replay && firstRead < 0) firstRead = document.querySelectorAll(".folio-translation").length;
      return rects.call(this);
    };
    translator.handle("start", "first", "settings");
    await translator.whenIdle();
    const initial = calls;
    if (!initial || translator.getState().completed !== count) throw Error("Incomplete initial translation");
    translator.handle("restore");
    await translator.whenIdle();
    if (document.querySelector(".folio-translation")) throw Error("Restore left output in the document");
    replay = true;
    translator.handle("start", "repeat", "settings");
    const opened = document.querySelectorAll(".folio-translation").length;
    if (firstCallback !== opened || !target.querySelector(".folio-translation")) throw Error("Exposed an incomplete reading window");
    if (count === 200 && (firstRead !== count || opened !== count)) throw Error("Small replay should write before geometry");
    if (count === 1000 && (firstRead !== 0 || opened <= 1 || opened >= count)) throw Error("Large replay should start with nearby rows");
    await translator.whenIdle();
    if (sampled !== count || translator.getState().completed !== count) throw Error("Dropped a deferred output");
    const shown = translator.getDiagnostics().filter(e => e.jobId === "repeat" && e.stage === "dom.firstVisible");
    if (shown.length !== 1) throw Error(`First cached geometry read at ${firstRead}, visible events ${shown.length}`);
    if (ranges > 1 || calls !== initial || !target.querySelector(".folio-translation")?.textContent?.includes(String(selected))) {
      throw Error(`Replay created ${ranges} ranges and ${calls - initial} requests. Check the displayed row.`);
    }
    const drift = target.getBoundingClientRect().top - before;
    if (Math.abs(drift) > 1) throw Error("Replay moved the current paragraph");
    return {count, firstRead, firstCallback, sampled, ranges, drift, calls: calls-initial};
  } finally {
    document.createRange = create;
    Range.prototype.getClientRects = rects;
    translator.dispose();
  }
}

/** Interrupt a real deferred replay between the visible and distant rows. */
export async function replayRaces() {
  const size = 840;
  const sentence = (i:number) => "Before the sun rose, the ferry made its first stop at landing " + i + ".";
  document.body.innerHTML = `<style>body,p{margin:0}p{height:74px}.folio-translation{display:block}</style>
    <article>${Array.from({length:size},(_,i)=>"<p>"+sentence(i)+"</p>").join("")}</article>`;
  const rows = [...document.querySelectorAll("p")];
  const outputs = () => document.querySelectorAll(".folio-translation").length;
  rows[515].scrollIntoView();
  const sent: number[] = [];
  const seen: string[] = [];
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, blocks) {
      return {ok:true, result:blocks.map(b => {
        const i = Number(b.text.match(/\d+/)?.[0]);
        sent.push(i);
        return {id:b.id, text:"渡船先在 " + i + " 号码头停靠。"};
      })};
    },
    async cancel() {},
  }, {onOutput(node,job) {
    if (job === "edit" && node.parentNode === rows[831]) seen.push(node.textContent!);
  }});
  engine.setSchedule({ workers:4, individual:true, useContext:true });
  const restore = async () => {
    engine.handle("restore");
    await engine.whenIdle();
    if (outputs() || !rows.every(r=>r.textContent)) throw Error("Late write after restore");
  };
  function begin(job: string) {
    engine.handle("start", job, "settings");
    const n = outputs();
    if (n === 0 || n === size || !rows[519].querySelector(".folio-translation")) {
      throw Error("Expected nearby rows and a pending replay, got "+n);
    }
    return n;
  }
  try {
    engine.handle("start","seed","settings");
    await engine.whenIdle();
    if (outputs() !== size) throw Error("Seed failed");
    sent.length = 0;
    await restore();
    const early = begin("stop");
    engine.handle("stop");
    await engine.whenIdle();
    if (outputs() !== early || engine.getState().status !== "stopped") throw Error("Stop let a cached write through");
    engine.handle("retry","resume","settings");
    await engine.whenIdle();
    if (outputs() !== size || sent.length) throw Error("Resuming discarded retained translations");
    await restore();
    begin("restore");
    await restore();
    begin("display");
    engine.setDisplayMode("translation-only");
    await engine.whenIdle();
    if (document.querySelectorAll("[data-folio-single]").length !== size || sent.length) {
      throw Error("Deferred rows ignored a display change");
    }
    await restore();
    engine.setDisplayMode("bilingual");
    begin("edit");
    rows[831].textContent = sentence(9901);
    await engine.whenIdle();
    if (outputs() !== size || !sent.includes(9901) || seen.length !== 1 || !seen[0].includes("9901")) {
      throw Error("A replaced offscreen source received a stale output "+JSON.stringify({sent,seen,count:outputs()}));
    }
    await restore();
    sent.length = 0;
    rows[514].textContent = sentence(9902);
    begin("reference");
    await engine.whenIdle();
    if (outputs() !== size || !sent.includes(9902) || !sent.includes(515) || !sent.includes(516)) {
      throw Error("Moved context was reused "+sent);
    }
    await restore();
    begin("navigation");
    history.pushState(null,"","/other-story");
    await engine.whenIdle();
    if (outputs()) throw Error("Cached rows crossed navigation");
    return {name:"replay-races",early,size,seen,context:sent};
  } finally { engine.dispose(); }
}
