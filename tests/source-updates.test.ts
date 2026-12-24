import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { SourceUpdates } from "../src/extension/page/SourceUpdates.js";

function page(t: TestContext) {
  t.mock.timers.enable({apis:["setTimeout"]});
  const dom = new JSDOM("<main><p>First</p><p>Second</p></main>");
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const [a,b] = document.querySelectorAll("p");
  const observer = new dom.window.MutationObserver(() => {});
  observer.observe(document,{childList:true,attributes:true,characterData:true,subtree:true});
  const updates = new SourceUpdates();
  let now = 0;
  const change = (edit: () => void) => {
    edit();
    return updates.wait(observer.takeRecords(),now);
  };
  async function tick(ms: number) {
    now += ms;
    t.mock.timers.tick(ms);
    await Promise.resolve();
  }
  return {a,b,change,tick,document};
}

test("repeated edits to one unfinished sentence share the wait and settle promptly at a sentence boundary", async t => {
  const {a,change,tick} = page(t);
  let done = false;
  const first = change(() => a.firstChild!.textContent = "First word");
  first.then(() => { done = true; });
  for (let i=0;i<12;i++) {
    await tick(i ? 70 : 30);
    assert(!done);
    assert.equal(change(() => a.firstChild!.textContent += " another"), first);
  }
  await tick(100);
  assert(!done);
  assert.equal(change(() => a.firstChild!.textContent += " end.”"), first);
  await tick(0);
  assert(done);
  const next = change(() => a.textContent = "A new line");
  assert.notEqual(next, first);
  await tick(150);
  await next;
});

test("an independent update can shorten a moving deadline and cannot be postponed by the writer", async t => {
  const {a,b,change,tick} = page(t);
  let ready = false;
  const pending = change(() => a.innerHTML = "<span>Growing</span>");
  pending.then(() => { ready = true; });
  await tick(35);
  change(() => a.innerHTML = "<span>Growing text</span>");
  await tick(25);
  assert(!ready);
  change(() => b.textContent = "Other paragraph");
  await tick(0);
  assert(ready);
  await tick(30);
  change(() => a.textContent = "Growing text continued");
  await tick(20);
  assert(ready);
});

test("appending separate posts to the same feed keeps the first discovery deadline", async t => {
  const {a,document,change,tick} = page(t);
  let ready = false;
  const append = () => {
    const p = document.createElement("p");
    p.textContent = "Another item";
    a.parentElement!.append(p);
  };
  change(append).then(() => { ready = true; });
  await tick(40);
  change(append);
  await tick(10);
  assert(ready);
});

test("structural edits are never repeatedly deferred as streaming text", async t => {
  const {a,change,tick} = page(t);
  let ready = false;
  change(() => a.setAttribute("class","a")).then(() => { ready = true; });
  await tick(35);
  change(() => a.classList.add("b"));
  await tick(15);
  assert(ready);
});

test("a placeholder replaced during one delivery belongs to the final paragraph", async t => {
  const {a,document,change,tick} = page(t);
  const host = a.parentElement!;
  let done = false;
  const first = change(() => {
    host.append(document.createElement("p"));
    host.innerHTML = "<p>A new story</p>";
  });
  first.then(() => { done = true; });
  await tick(25);
  assert.equal(change(() => host.innerHTML = "<p>A new story about</p>"), first);
  await tick(40);
  assert(!done);
  change(() => host.innerHTML = "<p>A new story about a cook!</p>");
  await tick(0);
  assert(done);
});

test("an isolated sentence waits a frame and an unpunctuated draft settles after quiet", async t => {
  const {a,change,tick} = page(t);
  let resolved = 0;
  change(() => a.textContent = "第一个句子。").then(() => resolved++);
  await tick(15);
  assert.equal(resolved,0);
  await tick(1);
  assert.equal(resolved,1);
  change(() => a.firstChild!.textContent += "下一个短语").then(() => resolved++);
  await tick(90);
  change(() => a.firstChild!.textContent += "没有句号");
  await tick(149);
  assert.equal(resolved,1);
  await tick(1);
  assert.equal(resolved,2);
});
