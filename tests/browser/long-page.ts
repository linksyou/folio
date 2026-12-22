import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

// First screen of a long article. Stop as soon as it is read to avoid measuring total token volume.
export async function longPage() {
  const waitForProvider = window.folioProviderDelay ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
  const sample = "The first ferry leaves before sunrise. A short walk from the pier leads to a quiet lake.";
  document.body.innerHTML = `<main>${Array.from({ length: 800 }, (_, i) =>
    `<p style="margin:0 0 10px;min-height:76px">Paragraph ${i}. ${sample}</p>`).join("")}</main>`;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  let dispatched: number | undefined;
  const start = performance.now();
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, blocks, options) {
      dispatched ??= performance.now() - start;
      await waitForProvider(12);
      const result = blocks.map(b => ({ id: b.id, text: "头班渡船在日出前开。沿着码头走一小段路，就能看到一片静谧的湖。" }));
      options?.onProgress?.(result);
      await waitForProvider(13);
      return { ok: true, result };
    },
    async cancel() {},
  }, { getUrl: () => location.href });
  try {
    engine.handle("start", "long-page", "r1");
    while (performance.now() - start < 8000) {
      const page = engine.getDiagnostics();
      if (page.some(event => event.stage === "reading.completed")) {
        if (engine.getState().total !== 800 || !dispatched || !page.some(e => e.stage === "dom.firstVisible")) {
          throw new Error("Long article coverage failed.");
        }
        return { page, dispatched, conditions: { scenarioId: "long-first-screen", source: "mock" as const, cache: "disabled" as const } };
      }
      await new Promise(resolve => setTimeout(resolve, 6));
    }
    throw new Error("First screen timed out.");
  } finally {
    engine.handle("stop");
    engine.dispose();
  }
}
declare global { interface Window { longPage: typeof longPage } }
window.longPage = longPage;
