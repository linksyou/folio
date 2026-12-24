import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

export const changes = ["one", "some", "text", "nested", "replace", "page", "move", "toggle"] as const;
export type UpdateCase = { count: number; mode: typeof changes[number]; only: boolean };

const frame = () => new Promise(requestAnimationFrame);
const passage = (i: number, changed: boolean) => `Report ${i}. The first ferry leaves the pier at ${changed ? "eleven" : "seven"} every morning, taking passengers across the lake to a quiet village.`;
const translation = (i: number, changed: boolean) => `${changed ? "十一" : "七"}点发船，第${i}段`;

/** Fixed replies isolate observer validation and rendering. Wait for the
 * same observer delivery as the site, then for the normal discovery timer. */
export async function updateBurst({count, mode, only}: UpdateCase) {
  const html = (fresh: boolean) => Array.from({length:count}, (_, i) => {
    const line = passage(i, fresh);
    return mode === "nested" ? `<p><span><em>${line}</em></span></p>` : `<p>${line}</p>`;
  }).join("");
  document.body.innerHTML = `<style>body,p{margin:0}p{min-height:72px;font:18px/1.6 Georgia}.folio-translation{display:block}</style><main>${html(false)}</main>`;
  const main = document.querySelector("main")!;
  const rows = Array.from(main.querySelectorAll("p"));
  const requests: number[] = [];
  const engine = new PageTranslator(document, {
    async translate(_job, _rev, blocks) {
      return {ok:true,result:blocks.map(({id,text}) => {
        const i = Number(text.match(/\d+/u)![0]);
        requests.push(i);
        return {id, text:translation(i,text.includes("eleven"))};
      })};
    },
    async cancel() {},
  });
  engine.setSchedule({workers:4,useContext:true,individual:false});
  if (only) engine.setDisplayMode("translation-only");
  const tasks: {start:number;duration:number}[] = [];
  const observer = new PerformanceObserver(entries => {
    for (const task of entries.getEntries()) tasks.push({start:task.startTime,duration:task.duration});
  });
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) observer.observe({type:"longtask"});
  try {
    engine.handle("start","job","settings");
    await engine.whenIdle();
    await frame();
    await frame();
    if (requests.length !== count || main.querySelectorAll(".folio-translation").length !== count) {
      throw Error("Incomplete initial translation");
    }
    const changed = (i: number) => mode === "some" ? i % 10 === 0 : mode === "one" ? i === 4 : mode !== "move" && mode !== "toggle";
    const expected = rows.map((_,i)=>i).filter(changed);
    requests.length = 0;
    const start = performance.now();
    if (mode === "toggle") engine.setDisplayMode(only ? "bilingual" : "translation-only");
    else if (mode === "page") main.innerHTML = html(true);
    else if (mode === "move") main.append(...rows.slice().reverse());
    else for (const [i,row] of rows.entries()) {
      if (!changed(i)) continue;
      if (mode === "nested") row.querySelector("em")!.firstChild!.textContent = passage(i,true);
      else if (mode === "replace") row.textContent = passage(i,true);
      else row.firstChild!.textContent = passage(i,true);
    }
    const written = performance.now();
    await Promise.resolve();
    const checked = performance.now();
    const latest = Array.from(main.querySelectorAll("p"));
    const stale = latest.filter((p,i) => changed(i) && p.querySelector(".folio-translation")?.textContent === translation(i,false)).length;
    await engine.whenIdle();
    const done = performance.now();
    const index = (i: number) => mode === "move" ? count - i - 1 : i;
    const errors = latest.filter((p,i) => p.querySelector(".folio-translation")?.textContent !== translation(index(i),changed(i)));
    const hidden = main.querySelectorAll("[data-folio-single]").length;
    if (hidden !== ((mode === "toggle" ? !only : only) ? count : 0)) throw Error("Source visibility changed");
    if (errors.length || stale || requests.sort((a,b)=>a-b).join() !== expected.join() || engine.getState().completed !== count) {
      throw Error(JSON.stringify({mode,count,only,stale,requests:requests.length,expected:expected.length,wrong:errors.length}));
    }
    // Give the observer a separate task boundary before testing restore.
    await frame();
    await frame();
    engine.handle("restore");
    await engine.whenIdle();
    if (latest.some((p,i) => p.textContent !== passage(index(i),changed(i)))) throw Error("Restore reverted a site edit");
    return {
      count,mode,only,writeMs:written-start,checkMs:checked-written,allMs:done-start,requests:requests.length,
      stale,errors:errors.length,longTasks:tasks.filter(t => t.start >= start-3 && t.start < done).map(t => t.duration),
    };
  } finally {
    observer.disconnect();
    engine.dispose();
  }
}

export async function burstRegression() {
  const results = [];
  for (const mode of changes) results.push(await updateBurst({mode,count:128,only:true}));
  return {name:"update-burst",results};
}
