import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";

/** A synthetic frame clock keeps races with cancellation independent of the
 * machine running the suite. A frame can be late even while the model is still streaming. */
function openPage() {
  const { window } = new JSDOM("<article><p>The valley opens up just before the last turn.</p></article>",
    { pretendToBeVisual: true });
  let next = 0;
  const frames = new Map<number,FrameRequestCallback>();
  window.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
  window.cancelAnimationFrame = key => { frames.delete(key); };
  const flush = () => {
    for (const [key, fn] of Array.from(frames)) {
      if (frames.delete(key)) fn(20);
    }
  };
  let write!: (value: string) => void;
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  const engine = new PageTranslator(window.document, {
    async translate(_job, _revision, [block], options) {
      write = text => options?.onProgress?.([{id:block.id,text}]);
      await finished;
      return {ok:true,result:[{id:block.id,text:"定稿"}]};
    },
    async cancel() {},
  }, {onOutput: node=>seen.push(node.textContent ?? "")});
  engine.handle("start","local","one");
  const output = () => window.document.querySelector(".folio-translation");
  return { flush, release, output, seen,
    write: (value: string) => write(value),
    stop: () => engine.handle("stop"),
    close() { release(); engine.dispose(); window.close(); },
  };
}

test("the first preview is immediate and a burst updates one text node per frame", async t => {
  const f = openPage();
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    // The simulated burst takes less than the late-frame fallback even in a busy CI worker.
    t.mock.method(performance, "now", () => 1);
    f.write("山");
    const text = f.output()?.firstChild;
    assert.equal(text?.nodeValue,"山");
    for (const value of ["山谷","山谷在","山谷在这儿"]) f.write(value);
    assert.deepEqual(f.seen,["山"]);
    f.flush();
    assert.deepEqual(f.seen,["山","山谷在这儿"]);
    assert.equal(f.output()?.firstChild, text);
    f.write("候选");
    f.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    f.flush();
    assert.equal(f.output()?.textContent, "定稿");
    assert(!f.output()?.hasAttribute("aria-busy"));
    assert(!f.seen.includes("候选"));
  } finally { f.close(); }
});

test("a late frame cannot hold visible text while the next stream update arrives", async t => {
  const f = openPage();
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    let now = 1;
    t.mock.method(performance, "now", () => now);
    f.write("山");
    now += 12;
    f.write("山谷");
    assert.equal(f.output()?.textContent, "山");
    now += 25;
    f.write("山谷在眼前");
    assert.equal(f.output()?.textContent, "山谷在眼前");
    f.flush();
    assert.deepEqual(f.seen, ["山", "山谷在眼前"]);
  } finally { f.close(); }
});

test("stopping with queued text discards it and ignores late frame and stream callbacks", async t => {
  const f = openPage();
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    t.mock.method(performance, "now", () => 1);
    f.write("未");
    f.write("未完成");
    f.stop();
    f.write("过期的结果");
    f.flush();
    assert.equal(f.output(),null);
    assert.deepEqual(f.seen,["未"]);
  } finally { f.close(); }
});

test("a distant stream can enter the viewport before completion without replaying old tokens", async () => {
  const { window } = new JSDOM("<main><p>The first stop in the valley.</p><p id='far'>We return before the snow.</p></main>",
    { pretendToBeVisual: true });
  let top = 2900;
  window.HTMLElement.prototype.getBoundingClientRect = function() {
    return new window.DOMRect(0,this.closest("#far") ? top : 50,300,40);
  };
  let frame: FrameRequestCallback | undefined;
  window.requestAnimationFrame = f => { frame = f; return 1; };
  window.cancelAnimationFrame = () => { frame = undefined; };
  let post!: (s: string) => void;
  let signalReady!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve=>{signalReady=resolve;});
  const held = new Promise<void>(resolve=>{release=resolve;});
  const engine = new PageTranslator(window.document,{
    async translate(_job,_revision,[item],options) {
      if (item.text.includes("snow")) {
        post = text=>options!.onProgress!([{id:item.id,text}]);
        signalReady();
        await held;
      }
      return {ok:true,result:[{id:item.id,text:"结束"}]};
    },
    async cancel() {},
  });
  const target = () => window.document.querySelector("#far .folio-translation");
  try {
    engine.setSchedule({workers:1,individual:true,useContext:false});
    engine.handle("start","stream","one");
    await ready;
    post("风雪");
    frame?.(16);
    assert.equal(target(),null);
    top = 120;
    post("风雪之前");
    frame?.(32);
    assert.equal(target()?.textContent,"风雪之前");
    release();
    await engine.whenIdle();
    assert.equal(target()?.textContent,"结束");
  } finally { release(); engine.dispose(); window.close(); }
});
