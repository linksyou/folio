import { PageTranslator } from "../../src/extension/page/PageTranslator.js";
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

export async function inlineRegression() {
  document.body.innerHTML = `<main><p>Read the <a href="/source#page"><strong>full <em>report</em></strong></a>
    then run <code>npm run build</code> when <math><msup><mi>x</mi><mn>2</mn></msup></math> increases.</p></main>`;
  const original = document.querySelector("p")!;
  const before = original.innerHTML;
  const link = original.querySelector("a")!;
  let events = 0, calls = 0;
  link.addEventListener("click", e => { e.preventDefault(); events++; });
  const engine = new PageTranslator(document, {
    async translate(_, _revision, blocks, options) {
      calls++;
      check(blocks.every(b=>!b.text.includes("npm run") && !b.text.includes("#page")), "code or link leaked");
      const result = blocks.map(({id,text}) => ({id,text: text.replace("full ", "完整").replace("report", "报告")}));
      options?.onProgress?.(result);
      return { ok: true, result };
    }, async cancel() {},
  });
  try {
    engine.setDisplayMode("translation-only");
    engine.handle("start", "job", "s");
    await engine.whenIdle();
    const out = original.querySelector<HTMLElement>(".folio-translation")!;
    const target = out.querySelector<HTMLAnchorElement>("a");
    check(target && target.href === link.href && target.getClientRects().length > 0, "missing visible translated link");
    check(!link.getClientRects().length && out.querySelector("strong em")?.textContent === "报告", "source/inline formatting");
    check(out.querySelector("code")?.textContent === "npm run build" && out.querySelector("math msup")?.textContent === "x2", "code or math");
    let navigated = "";
    target.addEventListener("click", e => { e.preventDefault(); navigated = target.href; }, { once: true });
    target.click();
    check(navigated === "https://folio.test/source#page", "wrong target");
    engine.setDisplayMode("bilingual");
    check(link.getClientRects().length && calls === 1, "mode switch regenerated or lost link");
    engine.handle("restore");
    await engine.whenIdle();
    link.click();
    check(events === 1 && original.innerHTML === before, "lost original event or content");
    return { name: "inline", calls, navigated };
  } finally { engine.dispose(); }
}
