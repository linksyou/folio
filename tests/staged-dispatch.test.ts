import assert from "node:assert/strict";
import { test } from "node:test";
import { pageSchedule } from "../src/shared/capacity.js";
import type { HostStatus } from "../src/shared/protocol.js";
import { DispatchGroup } from "../src/extension/page/DispatchGroup.js";

const schedule = (url: string, parallelism?: number, capabilities = ["adaptive-queue","stream-window","context"]) =>
  pageSchedule({capabilities,settings:{provider:"custom",customBaseUrl:url,customModel:"reader",parallelism}} as HostStatus);

test("stage only automatic loopback decoders, keeping the endpoint inside the extension", () => {
  assert.deepEqual(schedule("http://localhost:8090/v1"), {workers:8,useContext:true,individual:true,staged:true});
  assert.equal(schedule("http://[::1]:8088/v1").staged,true);
  const dedicated = pageSchedule({capabilities:["adaptive-queue","stream-window"],settings:{
    provider:"custom",customBaseUrl:"http://localhost:8090/v1",customModel:"Hy-MT2-1.8B-4bit",
  }} as HostStatus);
  assert(dedicated.individual && !dedicated.staged);
  assert.equal(schedule("http://127.0.0.1",8).staged,false);
  assert.equal(schedule("http://127.0.0.1",undefined,["adaptive-queue"]).staged,false);
  assert.equal(schedule("http://127.0.0.1",undefined,[]).staged,false);
  assert.equal(schedule("https://example.test/v1").staged,false);
  assert.equal(schedule("https://localhost.example.org/").staged,false);
  assert.equal(schedule("not a URL").staged,false);
});

test("a small first update opens one more lane before the rest of the screen", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const group = new DispatchGroup(true,undefined,true);
  group.newScreen();
  const lead = group.dispatch()!;
  const ready = group.wait();
  lead(2);
  t.mock.timers.tick(120);
  assert(group.waitingForFirst);
  lead(4);
  lead(13);
  await ready;
  assert(!group.waitingForFirst);
  const next = group.dispatch()!;
  assert(group.waitingForFirst);
  lead();
  assert(group.waitingForFirst);
  next(1);
  assert(!group.waitingForFirst);
  assert.equal(group.dispatch(),undefined);
  group.finish();
});

test("no visible stream, cache hit or bulk update holds other requests behind a second gate", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const group = new DispatchGroup(true,undefined,true);
  for (const mode of ["buffered","cached","bulk","background"]) {
    group.newScreen();
    const release = group.dispatch(mode !== "background");
    if (mode === "background") assert.equal(release,undefined);
    else if (mode === "buffered") {
      t.mock.timers.tick(309);
      assert(group.waitingForFirst);
      t.mock.timers.tick(1);
    }
    else if (mode === "cached") release!();
    else release!(37);
    assert(!group.waitingForFirst);
    assert.equal(group.dispatch(),undefined);
  }
});

test("continued tiny updates do not keep moving either deadline and a jump revokes both", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const group = new DispatchGroup(true,undefined,true);
  group.newScreen();
  const release = group.dispatch()!;
  release(1);
  t.mock.timers.tick(155);
  release(4);
  t.mock.timers.tick(5);
  assert(!group.waitingForFirst);
  const old = group.dispatch()!;
  t.mock.timers.tick(649);
  assert(group.waitingForFirst);
  t.mock.timers.tick(1);
  assert(!group.waitingForFirst);
  group.newScreen();
  const next = group.dispatch()!;
  old();
  assert(group.waitingForFirst);
  next(2);
  next();
  assert.equal(group.dispatch(false),undefined);
  assert(!group.waitingForFirst);
  group.newScreen();
  group.dispatch()!(2);
  group.finish();
  t.mock.timers.tick(1000);
  assert(!group.waitingForFirst);
  assert.equal(group.dispatch(),undefined);
});

test("let a moving screen finish before submitting off-screen prompts, with one bounded extension", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const advance = (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  const group = new DispatchGroup(true, undefined, true);
  group.newScreen();
  group.sawStream(true);
  assert(group.deferPrefetch(1));
  const ready = group.wait();
  advance(2_400);
  group.sawStream(true);
  advance(100);
  assert(group.deferPrefetch(1), "still decoding a visible paragraph");
  advance(2_399);
  group.sawStream(true);
  assert(group.deferPrefetch(1));
  advance(1);
  await ready;
  assert(!group.deferPrefetch(1), "ongoing activity cannot postpone other work indefinitely");
  group.finish();
});

test("a finishing screen gives the reader a frame to jump even after the normal deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const group = new DispatchGroup(true, undefined, true);
  group.newScreen();
  group.sawStream(true);
  group.deferPrefetch(1);
  now = 2_000;
  t.mock.timers.tick(2_000);
  group.sawStream(true);
  now = 2_600;
  t.mock.timers.tick(600);
  assert(group.deferPrefetch(0));
  assert(group.drawingScreen);
  const ready = group.wait();
  t.mock.timers.tick(40);
  await ready;
  assert(!group.deferPrefetch(0));
  group.finish();
});

test("no extra prefetch delay on a stalled screen, off-screen traffic or a new viewport", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const mode of ["stalled", "background", "jump", "manual", "finish"]) {
    const group = new DispatchGroup(true, undefined, mode !== "manual");
    group.newScreen();
    group.sawStream(true);
    assert(group.deferPrefetch(1));
    now += 2_300;
    t.mock.timers.tick(2_300);
    if (mode !== "stalled") group.sawStream(mode !== "background");
    if (mode === "jump" || mode === "finish") {
      if (mode === "finish") group.finish();
      group.newScreen(true);
      assert(group.deferPrefetch(1));
      now += 2_300;
      t.mock.timers.tick(2_300);
      assert(group.deferPrefetch(1), "old deadline cannot reopen a new screen");
    }
    now += 200;
    t.mock.timers.tick(200);
    assert(!group.deferPrefetch(1), mode);
    group.finish();
  }
});

test("a screen of long paragraphs gets time only when its remaining work shrinks", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const group = new DispatchGroup(true, undefined, true);
  group.newScreen();
  group.sawStream();
  assert(group.deferPrefetch(4));
  for (const remaining of [3, 2, 1]) {
    t.mock.timers.tick(2_200);
    assert(group.deferPrefetch(remaining));
  }
  t.mock.timers.tick(2_400);
  assert(group.deferPrefetch(1));
  t.mock.timers.tick(100);
  assert(!group.deferPrefetch(1), "the last request has stalled");
  group.finish();
});

test("replacing a request or adding new work cannot reset the screen budget", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const group = new DispatchGroup(true, undefined, true);
  group.newScreen();
  group.sawStream();
  assert(group.deferPrefetch(3));
  t.mock.timers.tick(1_200);
  assert(group.deferPrefetch(4));
  t.mock.timers.tick(1_200);
  assert(group.deferPrefetch(3));
  t.mock.timers.tick(100);
  assert(!group.deferPrefetch(2));
  group.finish();
});

test("automatic local decoding guards a cold first request but cache hits need no frame", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const group = new DispatchGroup(true, undefined, true);
  group.newScreen();
  assert(group.deferPrefetch(3), "no tokens yet");
  assert(!group.deferPrefetch(0), "all cached");
  assert(!group.drawingScreen);
  group.newScreen();
  assert(group.deferPrefetch(4));
  t.mock.timers.tick(2_000);
  assert(group.deferPrefetch(2));
  t.mock.timers.tick(500);
  assert(!group.deferPrefetch(1), "buffered replies cannot keep the gate closed");
  group.finish();
});
