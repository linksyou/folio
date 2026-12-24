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
  return {name:"viewport-anchor", drift, modes, panel};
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
