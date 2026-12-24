import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestQueue, Throttled } from "../src/host/queue.js";
import { localEndpoint, capacity, workerCeiling, workers } from "../src/shared/capacity.js";
import type { HostStatus } from "../src/shared/protocol.js";

const endpoint = { provider: "custom" as const, customBaseUrl: "http://127.0.0.1:1234/v1" };
test("offer extra slots only to an adaptive local companion on automatic mode", () => {
  assert.equal(capacity(endpoint), 2);
  const status = {settings: endpoint, capabilities: ["adaptive-queue"]} as HostStatus;
  assert.equal(workers(status), 2);
  assert.equal(workers({...status, capabilities: ["adaptive-queue","stream-window"]}), 8);
  for (const host of ["127.2.3.4", "[::1]", "localhost", "localhost."]) {
    assert.equal(workerCeiling({...endpoint, customBaseUrl: "http://" + host}), 8);
  }
  assert.equal(workerCeiling({...endpoint, parallelism: 3}), 3);
  assert.equal(workerCeiling({...endpoint, customBaseUrl:"http://192.168.0.12"}), 2);
  assert.equal(workerCeiling({...endpoint, customBaseUrl:"https://translate.test"}), 6);
  for (const host of ["127.example.org", "127.0.0.1.example.org", "10.example.org"]) {
    assert.equal(localEndpoint("https://" + host), false);
  }
});

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, resolve: release };
}

// Deliver reports in a controlled order while all the streams are alive.
async function wave(q: RequestQueue, order: number[], beforeFinish?: () => void) {
  const total = Math.max(...order) + 1;
  const reports: (() => void)[] = [];
  const gate = barrier();
  const promises = Array.from({ length: total }, () => q.run(AbortSignal.timeout(3000), async report => {
    reports.push(report);
    await gate.promise;
  }));
  await Promise.resolve();
  assert.equal(reports.length, total);
  for (const n of order) reports[n]();
  beforeFinish?.();
  gate.resolve();
  await Promise.all(promises);
}

test("a local stream must resume after a peer, not just finish beside it", async () => {
  const q = new RequestQueue();
  q.configure(2, false, 8);
  for (let i=0; i<4; ++i) await wave(q, [0,0,1,1]);
  assert.equal(q.limit, 2);
  await wave(q, [0,1,0,1]);
  assert.equal(q.limit, 4);
  q.configure(2, false, 8);
  await wave(q, [0,1,0]);
  assert.equal(q.limit, 4);
  await wave(q, [0,1,2,3,1]);
  assert.equal(q.limit, 8);
  q.configure(2, true, 8);
  assert.equal(q.limit, 2);
  await wave(q, [0,1,0], () => q.configure(2, true, 8));
  assert.equal(q.limit, 2);
  q.configure(2, false);
  await wave(q, [0,1,0]);
  assert.equal(q.limit, 2);
});

test("failed, cancelled and throttled streams do not train a wider limit", async () => {
  const q = new RequestQueue();
  q.configure(2, false, 8);
  const controller = new AbortController();
  const begin = barrier();
  const end = barrier();
  const a = q.run(controller.signal, async report => {
    report(); await begin.promise; report();
    controller.abort();
    end.resolve();
    throw Error("interrupted");
  });
  const b = q.run(new AbortController().signal, async report => {
    report(); begin.resolve(); await end.promise;
  });
  await assert.rejects(a);
  await b;
  assert.equal(q.limit, 2);
  await assert.rejects(q.run(new AbortController().signal, async () => { throw new Throttled(50); }, "visible", "subtitle"));
  assert.equal(q.limit, 1);
  for (let n = 0; n < 8; ++n) await q.run(new AbortController().signal, async () => 1);
  assert.equal(q.limit, 2);
});
