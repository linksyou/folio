import { PageTranslator } from "../../src/extension/page/PageTranslator.js";

/** A busy computer can spend several seconds finishing a screen. During
 * that interval the reader should still be able to move on immediately. */
export async function slowScreenRegression() {
  document.body.innerHTML = `<style>html,body,p{margin:0}p{height:110vh}</style>
    <main>${Array.from({ length: 40 }, (_, i) =>
      `<p>The tide turned just as we came round the headland at mile ${i}.</p>`).join("")}</main>`;
  window.scrollTo(0, 0);
  const requested: number[] = [];
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let update!: (text: string) => void;
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, blocks, options) {
      const { id, text } = blocks[0];
      const index = Number(text.match(/(\d+)\.$/)![1]);
      requested.push(index);
      if (index === 0) {
        update = text => options?.onProgress?.([{ id, text }]);
        update("我们刚");
        update("我们刚绕过海岬，潮水就开始转向");
      }
      await gate;
      return { ok: true, result: [{ id, text: `我们刚绕过第 ${index} 英里处的海岬，潮水就开始转向。` }] };
    },
    async cancel() {},
  });
  try {
    engine.setSchedule({ workers: 8, useContext: true, individual: true, staged: true });
    engine.handle("start", "reading", "model");
    await wait(1_600);
    update("我们刚绕过第零英里处的海岬，潮水就开始转向了。");
    await wait(1_200);
    if (requested.join() !== "0") throw Error("Offscreen prompts overtook an active screen: " + requested);
    document.querySelectorAll("p")[30].scrollIntoView({ block: "start", behavior: "instant" });
    resume();
    for (let n = 0; n < 100 && requested.length < 2; n++) await wait(10);
    if (requested[1] !== 30) throw Error("Wrong request after a jump: " + requested);
    return { name: "slow-screen", first: requested.slice(0, 2) };
  } finally {
    engine.handle("stop");
    resume();
    engine.dispose();
  }
}
