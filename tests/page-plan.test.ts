import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { pageSchedule } from "../src/shared/capacity.js";
import type { HostStatus } from "../src/shared/protocol.js";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";

function reading(title: boolean, count: number) {
  const dom = new JSDOM("<main>" + (title ? "<h1>Morning paper</h1>" : "") +
    Array.from({ length: count }, (_, index) => "<p>A full paragraph to read in the current viewport. Section " + index + ".</p>").join("") +
    "</main>", { pretendToBeVisual: true });
  const requests: string[][] = [];
  let broken = false;
  const translator = new PageTranslator(dom.window.document, {
    async translate(_job, _revision, blocks) {
      requests.push(blocks.map(block => block.text));
      if (broken && blocks.length > 1) return { ok: false, error: { code: "INVALID_RESPONSE", message: "Bad batch" } };
      return { ok: true, result: blocks.map(({ id }) => ({ id, text: "清晨的报纸" })) };
    },
    async cancel() {},
  });
  return { translator, requests, dom, breakBatch() { broken = true; }, dispose() { translator.dispose(); dom.window.close(); } };
}

test("a leading heading and short article require only two requests, with a direct stream for the first paragraph", async () => {
  const f = reading(true, 4);
  try {
    f.translator.handle("start", "start", "revision");
    await f.translator.whenIdle();
    assert.deepEqual(f.requests.map(group => group.length), [1,4]);
    assert.match(f.requests[0][0], /Section 0/);
    assert.equal(f.requests[1][0], "Morning paper");
    assert.equal(f.translator.getState().completed, 5);
    assert.equal(f.dom.window.document.querySelectorAll(".folio-translation").length, 5);
  } finally { f.dispose(); }
});

test("malformed grouped output retries individually and leaves successful nodes untouched", async () => {
  const f = reading(false, 4);
  try {
    f.breakBatch();
    f.translator.handle("start", "first", "revision");
    await f.translator.whenIdle();
    assert.equal(f.translator.getState().failed, 3);
    const saved = f.dom.window.document.querySelector(".folio-translation")!;
    assert(saved);
    f.translator.handle("retry", "second", "revision");
    await f.translator.whenIdle();
    assert.deepEqual(f.requests.map(group => group.length), [3,1,1,1,1]);
    assert(saved.isConnected);
    assert.equal(f.translator.getState().completed, 4);
    assert.equal(f.requests.flat().filter(t => t.endsWith("Section 3.")).length, 1);
  } finally { f.dispose(); }
});

for (const mode of ["progress","buffered","stop"] as const) {
  test("independent streams · bound the first prefill and release on " + mode, async () => {
    const dom = new JSDOM("<article>" + Array.from({length:8},(_,i)=>
      "<p>This paragraph is visible in a long article. Section " + i + ".</p>").join("") + "</article>",
      {pretendToBeVisual:true});
    const received: string[] = [];
    let preview!:()=>void;
    let unblock!:()=>void;
    const pending = new Promise<void>(resolve=>unblock=resolve);
    const engine = new PageTranslator(dom.window.document, {
      async translate(_job,_revision,blocks,options) {
        assert.equal(blocks.length,1);
        const {id,text}=blocks[0];
        received.push(text);
        if (received.length===1) preview=()=>options?.onProgress?.([{id,text:"开头"}]);
        await pending;
        return {ok:true,result:[{id,text:"完整译文"}]};
      },
      async cancel() {},
    });
    try {
      engine.setSchedule({workers:6, useContext:true, individual:true});
      engine.handle("start","local","one");
      await new Promise(resolve=>setTimeout(resolve,0));
      assert.equal(received.length,1);
      if (mode==="progress") preview();
      if (mode==="stop") engine.handle("stop");
      await new Promise(resolve=>setTimeout(resolve,mode==="buffered"?200:0));
      assert.equal(received.length, mode==="stop"?1:6);
      unblock();
      await engine.whenIdle();
      assert.equal(new Set(received).size,mode==="stop"?1:8);
      if (mode==="stop") assert(!dom.window.document.querySelector(".folio-translation"));
    } finally {unblock();engine.dispose();dom.window.close();}
  });
}

test("a translated name that is identical to the original is shown once and kept selectable", async () => {
  const dom=new JSDOM("<main><h1>MyLibrary</h1><p>A useful first paragraph.</p></main>",{pretendToBeVisual:true});
  let flashes=0;
  const title=dom.window.document.querySelector("h1")!;
  const engine=new PageTranslator(dom.window.document,{
    async translate(_job,_rev,blocks,options) {
      for(const b of blocks) if (b.text==="MyLibrary") {
        options?.onProgress?.([{id:b.id,text:"MyLib"}]);
        flashes+=title.querySelectorAll(".folio-translation").length;
      }
      return {ok:true,result:blocks.map(b=>({id:b.id,text:b.text==="MyLibrary"?b.text:"第一段。"}))};
    },
    async cancel(){},
  });
  try {
    engine.handle("start","a","v1");
    await engine.whenIdle();
    assert.equal(flashes,0);
    assert.equal(title.textContent,"MyLibrary");
    assert.equal(engine.getState().skipped,1);
    engine.setDisplayMode("translation-only");
    assert.equal(title.textContent,"MyLibrary");
    assert.equal(dom.window.document.querySelector("p")!.textContent,"第一段。");
    engine.handle("restore");
    engine.handle("start","b","v1");
    await engine.whenIdle();
    assert.equal(title.textContent,"MyLibrary");
  } finally { engine.dispose();dom.window.close(); }
});

// The previous paragraph can show one pixel or almost its whole height after
// translation pushes the intended start down between a scroll and its event.
for (const offset of [2399, 2311]) test(`a jump to ${offset} keeps the first intact paragraph ahead of clipped text`, async () => {
  const dom = new JSDOM("<main>" + Array.from({length:45}, (_,i) =>
    `<p data-index="${i}">We are reading a new passage in section ${i}.</p>`).join("") + "</main>",
    {pretendToBeVisual:true});
  let scroll = 0, collapsed = false;
  const {window} = dom;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const index = Number(this.closest("p")?.dataset.index ?? 0);
    const top = index * 100 - scroll - (collapsed ? 242 : 0);
    return new window.DOMRect(0,top,550,100);
  };
  const starts: number[] = [];
  const progress: (()=>void)[] = [];
  let finish!: () => void;
  const held = new Promise<void>(resolve => finish=resolve);
  const engine = new PageTranslator(window.document,{
    async translate(_job,_revision,blocks,options) {
      const {id,text} = blocks[0];
      starts.push(Number(text.match(/(\d+)\.$/)![1]));
      progress.push(()=>options?.onProgress?.([{id,text:"段落"}]));
      options?.signal?.addEventListener("abort", () => { collapsed=true; });
      await held;
      return {ok:true,result:[{id,text:"完成"}]};
    },
    async cancel() {},
  });
  try {
    engine.setSchedule({workers:4, useContext:true, individual:true});
    engine.handle("start","local","one");
    await new Promise(resolve=>setTimeout(resolve,0));
    progress[0]();
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.deepEqual(starts,[0,1,2,3]);
    scroll=offset;
    window.document.dispatchEvent(new window.Event("scroll"));
    await new Promise(resolve=>setTimeout(resolve,58));
    assert.equal(collapsed,true);
    assert.deepEqual(starts,[0,1,2,3,24]);
    progress[1]();
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(starts.length,5); // Neither cancellation nor late output released the gate.
    progress[4]();
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.deepEqual(starts.slice(4),[24,25,26,27]);
  } finally {
    engine.handle("stop");
    finish();
    engine.dispose();
    window.close();
  }
});

test("a late preview cannot move the destination before the native scroll event arrives", async () => {
  const dom = new JSDOM("<main>" + Array.from({length:90}, (_,i) =>
    `<p data-n="${i}">A view across the harbor, paragraph ${i}.</p>`).join("") + "</main>", { pretendToBeVisual:true });
  const {window} = dom;
  Object.defineProperty(window, "IntersectionObserver", { value: class { observe() {} disconnect() {} } });
  let y = 0;
  Object.defineProperty(window, "scrollY", { get: () => y });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const i = Number(this.closest("p")?.dataset.n ?? 0);
    const ahead = i > 8 && window.document.querySelector(".folio-translation");
    return new window.DOMRect(0, i * 100 - y + (ahead ? 170 : 0), 480, 90);
  };
  const requests: number[] = [];
  const posts: (() => void)[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const translator = new PageTranslator(window.document, {
    async translate(_job,_revision,blocks,options) {
      const {id, text} = blocks[0];
      requests.push(Number(text.match(/(\d+)\.$/)![1]));
      posts.push(() => options?.onProgress?.([{ id, text:"码头" }]));
      await gate;
      return {ok:true, result:[{id,text:"码头的清晨"}]};
    },
    async cancel() {},
  });
  try {
    translator.setSchedule({workers:4, useContext:true, individual:true});
    translator.handle("start","jump","one");
    await new Promise(resolve => setTimeout(resolve,0));
    y = 4600;
    posts[0]();
    assert.equal(window.document.querySelector(".folio-translation"),null);
    await new Promise(resolve => setTimeout(resolve,0));
    assert.deepEqual(requests,[0,46]);
    window.document.dispatchEvent(new window.Event("scroll"));
    await new Promise(resolve => setTimeout(resolve,60));
    assert.deepEqual(requests,[0,46]);
    posts[1]();
    assert.equal(window.document.querySelector("[data-n='46'] .folio-translation")?.textContent,"码头");
  } finally {
    translator.handle("stop");
    release();
    translator.dispose();
    window.close();
  }
});

test("a remote API keeps its short passages grouped while a loopback model streams them independently", async () => {
  const count = 100;
  for (const local of [false, true]) {
    const status = {
      settings: { provider: "custom", customBaseUrl: local ? "http://127.0.0.1:8000/v1" : "https://api.example.org/v1", customModel: "example" },
      capabilities: ["adaptive-queue", "stream-window", "context"],
    } as HostStatus;
    const f = reading(true, count);
    try {
      f.translator.setSchedule({...pageSchedule(status), useContext:true});
      f.translator.handle("start", "article", "revision");
      await f.translator.whenIdle();
      const passages = f.requests.flat();
      assert.equal(f.translator.getState().completed, count + 1);
      assert.equal(passages.length, count + 1);
      assert.equal(new Set(passages).size, count + 1);
      assert.equal(f.requests[0].length, 1, "the lead should stream without waiting for a batch");
      assert.match(f.requests[0][0], /Section 0\./);
      if (local) assert.equal(f.requests.length, count + 1);
      else assert.ok(f.requests.length <= 36, `expected groups of three to five short passages, saw ${f.requests.length} calls`);
    } finally { f.dispose(); }
  }
});
