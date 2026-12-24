import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";

for (const staged of [true, false]) for (const action of ["continue","jump","silent-scroll","stop","reopen"] as const) {
  test("finish the visible page before speculative decoding · " + action + (staged ? " (staged)" : ""), async () => {
    const total = action==="silent-scroll" ? 72 : 36;
    const {window} = new JSDOM("<article>"+Array.from({length:total},(_,i)=>
      `<p data-index="${i}">This is an example sentence for a continuous text. Number ${i}.</p>`
    ).join("")+"</article>",{pretendToBeVisual:true});
    let scroll = 0;
    Object.defineProperty(window, "innerHeight", {value:400});
    if (action==="silent-scroll") {
      Object.defineProperty(window, "scrollY", {get:()=>scroll});
      Object.defineProperty(window,"IntersectionObserver",{value:class {observe(){} disconnect(){}}});
    }
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      const index = Number(this.closest("p")?.dataset.index ?? 0);
      return new window.DOMRect(0,100*index-scroll,600,90);
    };
    const sent:number[] = [];
    let release!:()=>void;
    const last = new Promise<void>(resolve=>release=resolve);
    let cached = false;
    const engine = new PageTranslator(window.document,{
      async translate(_job,_revision,blocks,options) {
        const {text,id} = blocks[0];
        const index = Number(text.match(/(\d+)\.$/)![1]);
        sent.push(index);
        if (!cached) {
          options?.onProgress?.([{id,text:"这"}]);
          options?.onProgress?.([{id,text:"这是"}]);
          if (index===2) await last;
        }
        return {ok:true,result:[{id,text:"这是第 "+index+" 段。"}]};
      },
      async cancel() {},
    });
    try {
      engine.setSchedule({workers:6, useContext:true, individual:true, staged});
      engine.handle("start","local","rev");
      await new Promise(resolve=>setTimeout(resolve,0));
      assert.deepEqual(sent,[0,1,2,3],"off-screen prompts must not compete for a busy stream");
      if (action==="stop") engine.handle("stop");
      release();
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      if (action==="silent-scroll") scroll=2400;
      if (action==="jump") {
        scroll=2400;
        window.document.dispatchEvent(new window.Event("scroll"));
      }
      await engine.whenIdle();
      if (action==="stop") {
        assert.equal(sent.length,4);
        assert.equal(engine.getState().completed,3);
        return;
      }
      if (action==="jump" || action==="silent-scroll") assert.equal(sent[4],24);
      assert.equal(sent.length,total);
      assert.equal(new Set(sent).size,total);
      assert.equal(engine.getState().completed,total);
      if (action==="reopen") {
        engine.handle("restore");
        cached=true;
        sent.length=0;
        engine.handle("start","second","rev");
        await engine.whenIdle();
        assert.equal(sent.length,0,"in-memory reactivation stays local");
        assert.equal(engine.getState().completed,total);
        assert.equal(window.document.querySelectorAll(".folio-translation").length,total);
        engine.handle("restore");
        engine.handle("start","buffered","new-revision");
        await engine.whenIdle();
        assert.equal(sent.length,total);
        assert.equal(engine.getState().completed,total);
      }
    } finally { release(); engine.dispose(); window.close(); }
  });
}
