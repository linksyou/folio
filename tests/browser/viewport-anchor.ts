import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

async function jump(anchoring: "auto" | "none", early: boolean) {
  document.body.innerHTML = `<style>
    html,body{margin:0;overflow-anchor:${anchoring}}
    p{margin:0;padding-block:12px;font:20px/36px Georgia}
    .folio-translation { display:block;line-height:40px }
  </style><main>${Array.from({ length: 150 }, (_,i) =>
    `<p>Morning light on the water, the narrow ferry is passing the lighthouse at post ${i}.</p>`).join("")}</main>`;
  window.scrollTo(0,0);
  const requests: number[] = [];
  const previews: (() => void)[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, blocks, options) {
      const {id, text} = blocks[0];
      requests.push(Number(text.match(/(\d+)\.$/)![1]));
      previews.push(() => options?.onProgress?.([{id, text:"清晨的水面上，一艘渡船正在经过灯塔。"}]));
      await gate;
      return { ok:true, result:[{id, text:"渡船经过灯塔。"}] };
    },
    async cancel() {},
  });
  const task = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    engine.setSchedule({workers:4, useContext:true, individual:true});
    engine.handle("start","reading","model");
    await task();
    previews[0]();
    await task();
    previews[1]();
    previews[2]();
    const destination = document.querySelectorAll("p")[86];
    if (document.querySelectorAll(".folio-translation").length !== 3) throw Error("Expected three partial results");
    destination.scrollIntoView({ block:"start", behavior:"instant" });
    const before = destination.getBoundingClientRect().top;
    if (early) previews[3]();
    // Either a new chunk or the next scroll event can discover this jump.
    for (let n=0; n<40 && requests.length<5; n++) await new Promise(resolve => setTimeout(resolve,10));
    if (requests[4] !== 86) throw Error("Wrong destination: " + requests);
    if (document.querySelector(".folio-translation")) throw Error("Cancelled preview was retained");
    const after = destination.getBoundingClientRect().top;
    if (Math.abs(after - before) > 1) throw Error(`Jump drifted by ${after - before}px (${anchoring}, early=${early})`);
    return after - before;
  } finally {
    engine.handle("stop");
    release();
    engine.dispose();
  }
}

export async function viewportAnchorRegression() {
  const drift = [];
  for (const anchoring of ["none","auto"] as const) {
    for (const early of [true,false]) drift.push(await jump(anchoring,early));
  }
  const modes = await displayChanges();
  const panel = await displayChanges(true);
  const streaming = [];
  for (const anchoring of ["none", "auto"] as const) {
    for (const nested of [false, true]) streaming.push(await streamAcrossFold(anchoring, nested));
  }
  return {name:"viewport-anchor", drift, modes, panel, streaming};
}

async function displayChanges(panel = false) {
  document.body.innerHTML = `<style>
    html,body{margin:0;overflow-anchor:none}
    main{overflow-anchor:none;${panel ? "height:450px;overflow-y:scroll;" : ""}}
    p{margin:0;padding:12px;font:20px/36px Georgia}
    .folio-translation { display:block;line-height:40px }
  </style><main>${Array.from({length:150}, (_,i) =>
    `<p>Morning light meets the water near the ferry at post ${i}.</p>`).join("")}</main>`;
  window.scrollTo(0,0);
  let calls = 0;
  const engine = new PageTranslator(document,{
    async translate(_job, _revision, blocks) {
      ++calls;
      return {ok:true,result:blocks.map(({id})=>({id,text:"清晨，水面上映着晨光。"}))};
    },
    async cancel() {},
  });
  try {
    const destination = document.querySelectorAll("p")[95];
    const scroller = panel ? document.querySelector("main")! : document.scrollingElement!;
    destination.scrollIntoView({ block:"start", behavior:"instant" });
    scroller.scrollTop += 37;
    const initial = destination.getBoundingClientRect().top;
    engine.handle("start","story","one");
    await engine.whenIdle();
    if (engine.getState().completed !== 150) throw Error("Missing translations");
    const first = destination.getBoundingClientRect().top - initial;
    if (Math.abs(first) > 1) throw Error(`Initial drift ${first}px (panel=${panel})`);
    const before = calls;
    const style = document.createElement("style");
    style.setAttribute("data-folio-style","");
    document.head.append(style);
    const offsets = [first];
    for (const operation of ["translation-only","bilingual","size","restore","replay"] as const) {
      if (operation === "size") engine.setAppearance(".folio-translation{line-height:68px!important}",style);
      else if (operation === "restore") engine.handle("restore");
      else if (operation === "replay") engine.handle("start","repeat","one");
      else engine.setDisplayMode(operation);
      await engine.whenIdle();
      const delta = destination.getBoundingClientRect().top - initial;
      if (Math.abs(delta) > 1) throw Error(`${operation} drifted by ${delta}px`);
      if (operation === "size" && getComputedStyle(destination.querySelector(".folio-translation")!).lineHeight !== "68px") throw Error("Font unchanged");
      if (calls !== before) throw Error("Display change regenerated text");
      offsets.push(delta);
    }
    engine.handle("retranslate","new","two");
    await engine.whenIdle();
    const repeated = destination.getBoundingClientRect().top - initial;
    if (Math.abs(repeated) > 1 || calls === before) throw Error(`Retranslate drift ${repeated}px (panel=${panel})`);
    offsets.push(repeated);
    return offsets;
  } finally { engine.dispose(); }
}

// A sticky header hides the source and all but the last line of its
// streaming translation. Later chunks must not undo a wheel stroke.
async function streamAcrossFold(anchor: "auto" | "none", nested: boolean) {
  document.body.innerHTML = `<style>
    html,body,main{margin:0;overflow-anchor:${anchor}}
    main{${nested ? "height:410px;overflow-y:auto;" : ""}}
    header{position:sticky;top:0;height:52px;background:white;z-index:1}
    p{width:420px;margin:0;font:18px/28px Georgia}
    .folio-translation{display:block;font:18px/32px serif}
  </style><main><header>Reading</header>${Array.from({length:48}, (_,i) =>
    `<p>The author describes how a transaction survives a sudden loss of power in section ${i} of the manual.</p>`).join("")}</main>`;
  window.scrollTo(0,0);
  const advance = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  let preview!: (value: string) => void;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, [{id}], options) {
      preview = value => options?.onProgress?.([{id, text:value}]);
      await gate;
      return {ok:true, result:[{id,text:"译文。"}]};
    },
    async cancel() {},
  });
  try {
    engine.setSchedule({workers:1, individual:true, useContext:true});
    engine.handle("start","partial","model");
    await advance();
    let text = "尚未结束。";
    preview(text);
    await advance();
    const first = document.querySelector("p")!;
    const next = first.nextElementSibling!;
    const scroller = nested ? document.querySelector("main")! : document.scrollingElement!;
    const top = () => next.getBoundingClientRect().top;
    if (!first.querySelector(".folio-translation")) throw Error("Missing first preview");
    scroller.scrollTop += top() - 84;
    await advance();
    const offsets = [];
    for (const move of [4, 10, 17, 28]) {
      scroller.scrollTop += move;
      const y = top();
      text += "追加的译文应当出现在视口上方，下一段保持在刚才读到的地方。".repeat(2);
      preview(text);
      await advance();
      if (!first.textContent?.includes(text)) throw Error("Missing continuation");
      offsets.push(top() - y);
    }
    if (offsets.some(n => Math.abs(n) > 1)) throw Error(`Scroll reversed by ${offsets}px, ${anchor}, nested=${nested}`);
    return offsets;
  } finally {
    engine.handle("stop");
    release();
    engine.dispose();
  }
}
