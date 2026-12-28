import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { AppError } from "../src/shared/errors.js";
import { retryDelay, retryTranslation } from "../src/extension/translation-retry.js";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";
import { translateFile } from "../src/extension/files/translate.js";
import { markdownFile } from "../src/extension/files/markdown.js";

const first = "This passage has already been translated and corrected in the reader.";
const second = "Another paragraph contains several details about an upcoming journey.";
const third = "A third paragraph describes the train ride to the nearest station.";

test("ordinary outages have a finite budget, blocked or cancelled jobs never retry", async () => {
  for (const code of ["NETWORK_ERROR", "TIMEOUT", "PROVIDER_ERROR", "INCOMPLETE_RESPONSE", "HOST_UNAVAILABLE", "NATIVE_DISCONNECTED"]) {
    assert.deepEqual([0,1,2].map(n => retryDelay(code,n)), [400,1400,undefined]);
    assert.deepEqual([0,1].map(n => retryDelay(code,n,true)), [120,undefined]);
  }
  for (const code of ["VALUE_CHANGED","INVALID_RESPONSE","UNTRANSLATED"]) {
    assert.deepEqual([0,1].map(n => retryDelay(code,n)), [160,undefined]);
  }
  for (const code of ["CANCELLED","INVALID_CONFIG","AUTH_REQUIRED","AUTH_EXPIRED","PERMISSION_REQUIRED","NEEDS_LOGIN",
    "PLAN_DISABLED","LIMIT_REACHED","UNAUTHORIZED","ACCESS_DENIED","LOCAL_ACCESS_REQUIRED","HOST_OUTDATED","UNKNOWN"]) {
    let sent = 0;
    const reason = new AppError(code,"private");
    await assert.rejects(retryTranslation(async () => { sent++; throw reason; }, () => true), reason);
    assert.equal(sent,1);
    assert.equal(retryDelay(code,0,true),undefined);
  }
});

test("no old caption request after seeking, and an aborted selection releases the timer", async () => {
  for (const abort of [false,true]) {
    let sameCue = true, calls = 0;
    const controller = new AbortController();
    const pending = retryTranslation(async () => {
      calls++;
      throw new AppError("NETWORK_ERROR", "fixture");
    }, () => sameCue, controller.signal, true);
    await Promise.resolve();
    if (abort) controller.abort();
    else sameCue = false;
    await assert.rejects(pending, {code:"NETWORK_ERROR"});
    assert.equal(calls,1);
  }
});

for (const action of ["stop","restore","navigate","replace","dispose"] as const) {
  test("pending automatic retry respects " + action, async () => {
    const dom = new JSDOM("<article><p>"+first+"</p></article>", {url:"https://folio.test/",pretendToBeVisual:true});
    const doc=dom.window.document;
    const sent:string[]=[];
    const engine = new PageTranslator(doc,{
      async translate(_job,_revision,blocks,options) {
        const {id, text}=blocks[0];
        sent.push(text);
        if (text===second) return {ok:true,result:[{id,text:"新段落。"}]};
        options?.onProgress?.([{id,text:"无效的临时内容"}]);
        return {ok:false,error:{code:"NETWORK_ERROR",message:"private"}};
      },
      async cancel() {},
    });
    try {
      engine.handle("start","job","revision");
      await new Promise(resolve=>setTimeout(resolve,20));
      assert.deepEqual(sent,[first]);
      assert.equal(engine.getState().status,"running");
      assert.equal(doc.querySelector(".folio-translation"),null);
      if (action==="navigate") dom.window.history.pushState({}, "", "/new");
      else if (action==="replace") doc.querySelector("p")!.textContent = second;
      else if (action==="dispose") engine.dispose();
      else engine.handle(action);
      await engine.whenIdle();
      assert.deepEqual(sent,action==="replace"?[first,second]:[first]);
      assert.equal(doc.querySelector(".folio-translation")?.textContent,action==="replace"?"新段落。":undefined);
    } finally { engine.dispose(); dom.window.close(); }
  });
}

test("a repeatedly unavailable service cannot multiply requests across the rest of the page", async () => {
  const dom = new JSDOM("<article>" + Array.from({length:120},(_,i)=>"<p>"+first+" Part "+i+".</p>").join("")+"</article>",
    {pretendToBeVisual:true});
  let calls=0;
  const engine = new PageTranslator(dom.window.document, {
    async translate() {
      calls++;
      return {ok:false,error:{code:"PROVIDER_ERROR",message:"private"}};
    }, async cancel() {},
  });
  try {
    engine.setSchedule({workers:1, individual:true});
    engine.handle("start","job","revision");
    await engine.whenIdle();
    assert.equal(engine.getState().status,"paused");
    assert.equal(engine.getState().completed,0);
    assert.equal(calls,3);
    assert.equal(dom.window.document.querySelector(".folio-translation"),null);
  } finally { engine.dispose(); dom.window.close(); }
});

test("a broken file group is isolated once, without appending a duplicate prefix or losing edits", async () => {
  const file = markdownFile([first,second,third,"The last paragraph describes the view from the window."].join("\n\n"));
  const completed = new Map([[0,"校对稿。"]]);
  const sent: string[][]=[];
  await translateFile(file, {
    ready:Promise.resolve({target:"zh-CN",revision:"test",workers:1}),close(){},
    async translate(blocks) {
      sent.push(blocks.map(t=>t.text));
      if (blocks.length>1) return blocks.map(({id},i)=>({id,text:i?"":"无效前缀"}));
      return blocks.map(({id})=>({id,text:"有效译文。"}));
    },
  }, {completed,visible:new Set(),retrySingles:false,update(i,_t,state){assert.notEqual(i,0); assert.equal(state,"done");}});
  assert.deepEqual(sent.map(g=>g.length),[1,2,1,1]);
  assert.deepEqual([...completed.values()],["校对稿。","有效译文。","有效译文。","有效译文。"]);
});

test("stopping a file in backoff cannot write to a new book", async () => {
  const completed = new Map([[0,"手改。"]]);
  const controller = new AbortController();
  let calls=0;
  const done = translateFile(markdownFile(first+"\n\n"+second), {
    ready:Promise.resolve({target:"zh-CN",revision:"test",workers:1}),signal:controller.signal,close(){},
    async translate() { calls++; throw new AppError("TIMEOUT","timeout"); },
  }, {completed,visible:new Set(),retrySingles:false,current:()=>!controller.signal.aborted,
    update(){assert.fail("late update");}});
  await new Promise(resolve=>setTimeout(resolve,20));
  controller.abort();
  await done;
  assert.equal(calls,1);
  assert.deepEqual([...completed],[[0,"手改。"]]);
});

test("a later file chunk gets its own chance to recover, and old streams cannot change it", async () => {
  const file = markdownFile((first + " ").repeat(14) + (second + " ").repeat(14));
  const completed = new Map<number, string>();
  const sent: string[] = [];
  const displayed: string[] = [];
  let late = () => {};
  await translateFile(file, {
    ready: Promise.resolve({ target: "zh-CN", revision: "test", workers: 1 }), close() {},
    async translate([{ id, text }], _priority, progress) {
      sent.push(text);
      late();
      late = () => progress?.([{ id, text: "已经过期的预览" }]);
      if (sent.length % 2 === 1) throw new AppError("INVALID_RESPONSE", "fixture");
      return [{ id, text: sent.length === 2 ? "前半段。" : "后半段。" }];
    },
  }, {
    completed, visible: new Set(), retrySingles: false,
    update(_index, value) { displayed.push(value); },
  });
  late();
  assert.equal(sent.length, 4);
  assert.equal(sent[0], sent[1]);
  assert.notEqual(sent[0], sent[2]);
  assert.equal(sent[2], sent[3]);
  assert.deepEqual(displayed, ["前半段。后半段。"]);
  assert.equal(completed.get(0), "前半段。后半段。");
});

test("a missing link label can recover in balanced sentences without replacing the source link", async () => {
  const dom = new JSDOM('<article><p>We leave the village early to avoid the midday sun. See the <a href="/route">trail map</a> before setting out.</p></article>',
    { url: "https://folio.test/story", pretendToBeVisual: true });
  const source = dom.window.document.querySelector("a");
  const sent: string[] = [];
  const engine = new PageTranslator(dom.window.document, {
    async translate(_job, _revision, [{ id, text }]) {
      sent.push(text);
      const pair = text.match(/⟪FOLIO:\d+⟫/gu) ?? [];
      if (text.includes("village") && pair.length) {
        // All markers survived, but their label did not. This must not commit.
        return { ok: true, result: [{ id, text: "残缺的内容。" + pair.join("") }] };
      }
      return { ok: true, result: [{ id, text: pair.length
        ? "出发前先看看" + pair[0] + "步道地图" + pair[1] + "。" : "我们一早离村。" }] };
    },
    async cancel() {},
  });
  try {
    engine.handle("start", "job", "revision");
    await engine.whenIdle();
    assert.equal(sent.length, 3);
    assert.deepEqual(sent.slice(1).map(t => t.includes("FOLIO")).sort(), [false, true]);
    assert(sent.every(t => !t.includes("/route")));
    const output = dom.window.document.querySelector(".folio-translation");
    assert.equal(output?.textContent, "我们一早离村。出发前先看看步道地图。");
    assert.equal(output.querySelector("a")?.href, "https://folio.test/route");
    assert.equal(output.querySelector("a")?.textContent, "步道地图");
    engine.handle("restore");
    assert.equal(dom.window.document.querySelector("a"), source);
  } finally { engine.dispose(); dom.window.close(); }
});

test("a sentence boundary inside one link must never split its markers", async () => {
  const dom = new JSDOM('<article><p>Read <a href="/book">The First Chapter. Then Read the Second</a> today.</p></article>',
    { url: "https://folio.test/story", pretendToBeVisual: true });
  const sent: string[] = [];
  const engine = new PageTranslator(dom.window.document, {
    async translate(_job, _revision, [{ text }]) {
      sent.push(text);
      return { ok: false, error: { code: "INVALID_RESPONSE", message: "bad link" } };
    },
    async cancel() {},
  });
  try {
    engine.handle("start", "job", "revision");
    await engine.whenIdle();
    assert.equal(sent.length, 2);
    assert.equal(sent[0], sent[1]);
    assert.equal(dom.window.document.querySelector(".folio-translation"), null);
    assert.equal(dom.window.document.querySelector("a")?.textContent, "The First Chapter. Then Read the Second");
  } finally { engine.dispose(); dom.window.close(); }
});
