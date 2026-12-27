import assert from "node:assert/strict";
import test from "node:test";
import { CaptionTimeline } from "../src/extension/page/caption-timeline.js";
import { CaptionBuffer } from "../src/extension/page/CaptionBuffer.js";
import type { Translation } from "../src/shared/protocol.js";

const timed = (text: string) => ({text, start: 1});

function forecast() {
  let finish!: (items: Translation[]) => void;
  let fail!: () => void;
  let send!: (items: Translation[]) => void;
  let cancelled!: AbortSignal;
  let calls = 0;
  const buffer = new CaptionBuffer({
    translate(blocks, priority, progress, signal) {
      calls++;
      assert.equal(priority, "prefetch");
      assert.deepEqual(blocks.map(block => block.text), ["Wait.", "Let's go."]);
      cancelled = signal!;
      send = progress!;
      return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    },
  });
  buffer.prefetch(["Wait.", "Let's go."].map(timed));
  return { buffer, finish, send, fail, cancelled, calls: () => calls };
}

test("switching back reuses only a completed YouTube cue with matching language, timing and context", () => {
  const buffer = new CaptionBuffer({translate:async () => assert.fail("unexpected request")});
  const line = {start: 5, end: 6, text: "Only this one."};
  const track = (first = "Which?", second = "This?", language = "en", end = 6) =>
    new CaptionTimeline("youtube", [
      {start: 0, end: 1, text: first},
      {start: 1, end: 3, text: second},
      {...line, end},
    ],language);
  buffer.changeTrack(track());
  buffer.remember(line,"只有这个。");
  buffer.changeTrack();
  assert.equal(buffer.get(line),undefined);
  for (const altered of [track("When?"),track(undefined, "Then?"),track(undefined,undefined,"fr"),track(undefined,undefined,"en",7)]) {
    buffer.changeTrack(altered);
    assert.equal(buffer.get(line),undefined);
    assert(buffer.shouldForecast(line));
  }
  buffer.changeTrack(track());
  assert.equal(buffer.get(line),"只有这个。");
  assert.equal(buffer.get({...line,text:"Some other words."}),undefined);
  assert(!buffer.shouldForecast(line));
  buffer.clear();
  buffer.changeTrack(track());
  assert.equal(buffer.get(line),undefined);
});

test("a new caption source cannot inherit a live draft, an unfinished batch or a file translation", async () => {
  const { buffer, send, finish, cancelled } = forecast();
  const cue = {...timed("Wait."), end:2};
  const track = new CaptionTimeline("youtube", [cue], "en");
  const live = {text:"Wait."};
  send([{id:"1",text:"等"}]);
  buffer.remember(live,"等一下");
  buffer.changeTrack(track);
  assert(cancelled.aborted);
  finish([{id:"1",text:"等待。"}]);
  await Promise.resolve();
  assert.equal(buffer.get(cue),undefined);
  assert.equal(buffer.get(live),undefined);
  buffer.remember(cue,"等等。");
  buffer.changeTrack(new CaptionTimeline("file",[cue]));
  assert.equal(buffer.get(cue),undefined);
  buffer.remember(cue,"请等等。");
  buffer.changeTrack(track);
  assert.equal(buffer.get(cue),undefined);
});

test("playback joins an in-flight subtitle, replays its draft once and waits for validation", async () => {
  const { buffer, finish, send, calls } = forecast();
  send([{ id: "1", text: "等" }]);
  const shown: string[] = [];
  const task = buffer.follow(timed("Wait."), value => shown.push(value), new AbortController().signal);
  buffer.prefetch([timed("Already busy")]);
  send([{ id: "2", text: "出发" }, { id: "1", text: "等等" }]);
  assert.deepEqual(shown, ["等", "等等"]);
  assert.equal(buffer.get(timed("Wait.")), undefined);
  assert.equal(calls(), 1);
  finish([{ id: "1", text: "等等。" }, { id: "2", text: "出发吧。" }]);
  assert.equal(await task, "等等。");
  assert.equal(buffer.get(timed("Let's go.")), "出发吧。");
  assert(!buffer.busy);
});

test("moving to the next cue detaches the old painter without discarding the next draft", async () => {
  const { buffer, finish, send, cancelled } = forecast();
  const first = new AbortController();
  const old = buffer.follow(timed("Wait."), () => assert.fail("late paint"), first.signal);
  first.abort();
  send([{ id: "1", text: "等" }, { id: "2", text: "走" }]);
  assert.equal(await old, undefined);
  assert(!cancelled.aborted);
  assert(buffer.pending(timed("Let's go.")));
  const shown: string[] = [];
  const next = buffer.follow(timed("Let's go."), text => shown.push(text), new AbortController().signal);
  finish([{ id: "2", text: "出发吧。" }]);
  assert.equal(await next, "出发吧。");
  assert.deepEqual(shown, ["走"]);
});

test("seeking cancels the forecast instantly even if the provider ignores cancellation", async () => {
  const { buffer, finish, send, cancelled } = forecast();
  const task = buffer.follow(timed("Wait."), () => assert.fail("late paint"), new AbortController().signal);
  buffer.cancel();
  assert(cancelled.aborted);
  send([{ id: "1", text: "等" }]);
  finish([{ id: "1", text: "等等。" }]);
  assert.equal(await task, undefined);
  assert.equal(buffer.get(timed("Wait.")), undefined);
});

test("stalled or failed forecasts release the current line and never cache drafts", async () => {
  const stalled = forecast();
  assert.equal(await stalled.buffer.follow(timed("Wait."), () => {}, new AbortController().signal), undefined);
  assert(stalled.cancelled.aborted);
  assert(!stalled.buffer.busy);
  const failed = forecast();
  failed.send([{ id: "1", text: "等" }]);
  const task = failed.buffer.follow(timed("Wait."), () => {}, new AbortController().signal);
  failed.fail();
  assert.equal(await task, undefined);
  assert.equal(failed.buffer.get(timed("Wait.")), undefined);
});

test("track changes discard completed translations and the session has a bounded history", () => {
  const { buffer } = forecast();
  for (let i = 0; i < 161; i++) buffer.remember(timed(String(i)), "好");
  assert.equal(buffer.get(timed("0")), undefined);
  assert.equal(buffer.get(timed("1")), "好");
  buffer.clear();
  assert.equal(buffer.get(timed("1")), undefined);
  assert(!buffer.busy);
});

test("a seek that is already on the visible lane never races a second request", async () => {
  let done!: (t:Translation[])=>void;
  let calls = 0;
  const buffer=new CaptionBuffer({
    translate(_blocks, priority) {
      calls++;
      assert.equal(priority,"visible");
      return new Promise(resolve=>{done=resolve;});
    }
  });
  buffer.prefetch([timed("Still here.")],undefined,true);
  const settled = buffer.follow(timed("Still here."),()=>{},new AbortController().signal);
  await new Promise(resolve=>setTimeout(resolve,180));
  assert(buffer.busy);
  done([{id:"1",text:"还在这里。"}]);
  assert.equal(await settled,"还在这里。");
  assert.equal(calls,1);
});

test("an unsuccessful forecast stays eligible when visible, without a loop", async () => {
  const {buffer,fail}=forecast();
  fail();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert(!buffer.shouldForecast(timed("Wait.")));
  assert(!buffer.get(timed("Wait.")));
  buffer.clear();
  assert(buffer.shouldForecast(timed("Wait.")));
});

test("identical words in different scenes keep their own drafts and committed translations", async () => {
  const first = {text: "Bank", start: 0};
  const second = {...first, start: 212.3};
  let done!: (translations: Translation[]) => void;
  const buffer = new CaptionBuffer({
    async translate(blocks, _, preview) {
      assert.deepEqual(blocks, [{id: "1", text: "Bank"}, {id: "2", text: "Bank"}]);
      preview?.([{id: "2", text: "银"}, {id: "1", text: "岸"}]);
      return new Promise(resolve => { done = resolve; });
    },
  });
  buffer.prefetch([first, second]);
  const drafts: string[] = [];
  const joined = buffer.follow(second, text => drafts.push(text), new AbortController().signal);
  assert.deepEqual(drafts, ["银"]);
  done([{id: "2", text: "银行"}, {id: "1", text: "河岸"}]);
  assert.equal(await joined, "银行");
  assert.equal(buffer.get({...first}), "河岸");
  assert.equal(buffer.get({...second}), "银行");
  assert(buffer.shouldForecast({...second, start: 360}));
  assert.equal(buffer.get({text: "Break", start: 0}), undefined);
});

test("live captions without a timestamp never carry a translation into a later scene", () => {
  const { buffer } = forecast();
  const first = {text: "Bank"};
  buffer.remember(first, "河岸");
  assert.equal(buffer.get(first), "河岸");
  assert.equal(buffer.get({...first}), undefined);
});
