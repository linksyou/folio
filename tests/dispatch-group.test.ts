import assert from "node:assert/strict";
import { test } from "node:test";
import { DispatchGroup } from "../src/extension/page/DispatchGroup.js";

test("only a known stream can reserve the leading slot longer after a jump", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const group = new DispatchGroup(true);
  group.newScreen(true);
  group.dispatch();
  t.mock.timers.tick(150);
  assert(!group.waitingForFirst);
  group.sawStream();
  group.newScreen(true);
  const stale = group.dispatch()!;
  t.mock.timers.tick(530);
  assert(group.waitingForFirst);
  group.newScreen(true);
  const current = group.dispatch()!;
  stale();
  t.mock.timers.tick(530);
  assert(group.waitingForFirst);
  current();
  assert(!group.waitingForFirst);
  group.newScreen(true);
  group.dispatch();
  t.mock.timers.tick(1000);
  assert(!group.waitingForFirst);
});

test("off-screen prompts wait for visible decoding only on known parallel streams", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  for (const parallel of [false,true]) {
    const g = new DispatchGroup(parallel);
    g.newScreen();
    assert.equal(g.deferPrefetch(1),false,"cached or buffered");
    g.sawStream();
    assert.equal(g.deferPrefetch(1),parallel);
    if (!parallel) continue;
    const released = g.wait();
    t.mock.timers.tick(2400);
    assert(g.deferPrefetch(1));
    t.mock.timers.tick(100);
    assert(!g.deferPrefetch(1),"one straggler cannot starve unrelated passages");
    await released;
    g.finish();
  }
});

test("one render opportunity before prefetch with a deadline and stale frame cancellation", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const frames = new Map<number,FrameRequestCallback>();
  let sequence = 0;
  const view = {
    requestAnimationFrame(callback:FrameRequestCallback) { frames.set(++sequence,callback); return sequence; },
    cancelAnimationFrame(id:number) { frames.delete(id); },
  };
  const g = new DispatchGroup(true,view as unknown as Window);
  g.sawStream();
  for (const action of ["frame","timeout","stop","jump"]) {
    g.newScreen();
    assert(g.deferPrefetch(1));
    const ready = g.wait();
    assert(g.deferPrefetch(0));
    assert(g.deferPrefetch(0));
    assert.equal(frames.size,1);
    assert(g.drawingScreen);
    if (action==="frame") frames.get(sequence)!(0);
    if (action==="timeout") t.mock.timers.tick(45);
    if (action==="stop") g.finish();
    if (action==="jump") {
      g.newScreen();
      g.wake();
    }
    await ready;
    assert.equal(frames.size,0);
    assert(!g.drawingScreen);
    assert.equal(g.deferPrefetch(1),action==="jump");
    g.finish();
  }
});
