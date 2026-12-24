import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RequestQueue, Throttled, retryDelay } from "../src/host/queue.js";
import { HostService } from "../src/host/service.js";
import { SettingsStore } from "../src/host/settings.js";
import { storageStamp } from "../src/host/storage-stamp.js";
import { ChatGPTAuth } from "../src/host/auth/index.js";
import { type ModelProviders } from "../src/host/providers.js";
import { type HostCommand, type HostStatus, type TextBlock } from "../src/shared/protocol.js";
import { capacity, workers, preferIndividual } from "../src/shared/capacity.js";
import { validateCommand } from "../src/shared/validation.js";
import { checkVersion } from "../src/extension/reading-background.js";

test("automatic capacity, manual limits, and old host capabilities", () => {
  for (const host of ["127.0.0.1", "[::1]", "localhost", "192.168.1.4", "10.1.2.3", "172.31.9.4", "home.local"]) {
    assert.equal(capacity({ provider: "custom", customBaseUrl: "http://" + host + ":8888/v1" }), 2);
  }
  const custom = { provider: "custom" as const, customBaseUrl: "https://api.example.org/", customModel: "x", chatgptModel: "", hasApiKey: false };
  assert.equal(capacity(custom), 6);
  const status = { protocolVersion: 2, settings: custom } as HostStatus;
  assert.equal(workers(checkVersion(status)), 2);
  const local = { ...status, settings: { ...custom, customBaseUrl: "http://localhost:8080" } };
  assert.ok(!preferIndividual(local));
  assert.ok(preferIndividual({ ...local, capabilities: ["adaptive-queue"] }));
  assert.ok(preferIndividual({ ...local, settings: { ...local.settings, parallelism: 4 }, capabilities: ["adaptive-queue"] }));
  assert.ok(!preferIndividual({ ...status, settings: { ...custom, parallelism: 1 }, capabilities: ["adaptive-queue"] }));
  assert.equal(workers({ ...status, capabilities: ["adaptive-queue"] }), 6);
  assert.throws(() => checkVersion({ ...status, protocolVersion: 1 }));
  assert.throws(() => checkVersion({ ...status, protocolVersion: 99 }));
  for (const value of [-1, null, "3", 1.5, 9, Infinity]) {
    assert.throws(() => validateCommand({ type: "settings.save", settings: { ...custom, parallelism: value } }));
  }
  assert.equal(capacity({ ...custom, parallelism: 1 }), 1);
  assert.equal(capacity({ ...custom, parallelism: 8 }), 8);
});

test("one wave of 429s halves capacity once, observes Retry-After and recovers gradually", async () => {
  const queue = new RequestQueue(6);
  const signal = AbortSignal.timeout(5000);
  const start = Date.now();
  let tries = 0;
  await Promise.all(Array.from({ length: 4 }, () => queue.run(signal, async () => {
    if (++tries <= 4) throw new Throttled(60);
    assert(Date.now() - start >= 58);
  })));
  assert.equal(queue.limit, 3);
  assert.equal(tries, 8);
  await Promise.all(Array.from({ length: 2 }, () => queue.run(signal, async () => 1)));
  assert.equal(queue.limit, 4);
  assert.equal(retryDelay("2"), 2000);
  assert.equal(retryDelay("Wed, 01 Jan 2025 00:00:05 GMT", Date.UTC(2025, 0, 1)), 5000);
  assert.equal(retryDelay("nonsense"), undefined);
});

test("throttled live captions are not replayed and cancelled waiting jobs cannot wake", async () => {
  const queue = new RequestQueue(6);
  const parent = new AbortController();
  let calls = 0;
  await assert.rejects(queue.run(parent.signal, async () => {
    calls++;
    throw new Throttled(30000);
  }, "visible", "subtitle"), { code: "LIMIT_REACHED" });
  const waiting = queue.run(parent.signal, async () => { calls++; });
  parent.abort();
  await assert.rejects(waiting, { code: "CANCELLED" });
  assert.equal(calls, 1);
});

test("visible captions overtake queued pages and files without interrupting active work", async () => {
  const queue = new RequestQueue(1);
  const signal = new AbortController().signal;
  const seen: number[] = [];
  const add = (n: number) => async () => { seen.push(n); };
  await Promise.all([
    queue.run(signal, add(0)),
    queue.run(signal, add(3), "background", "document"),
    queue.run(signal, add(2), "visible"),
    queue.run(signal, add(1), "visible", "subtitle"),
  ]);
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

test("the real stores share a stable snapshot; a different host invalidates it on atomic rename", async t => {
  const directory = await mkdtemp(join(tmpdir(), "folio-snapshot-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = new SettingsStore(directory);
  const auth = new ChatGPTAuth({ dataDir: directory, fetch: async () => { throw new Error("offline"); } });
  const model = {
    translate: async (_settings: unknown, blocks: TextBlock[]) => blocks.map(b => ({ id: b.id, text: "完成" })),
  } as unknown as ModelProviders;
  const service = new HostService(settings, auth, model, { stamp: storageStamp(directory) });
  t.after(() => service.close());
  const input = { provider: "custom" as const, customBaseUrl: "http://127.0.0.1/v1", customModel: "a", chatgptModel: "" };
  await settings.save(input);
  const read = t.mock.method(settings, "read");
  const session = t.mock.method(auth, "status");
  const [first] = await Promise.all(Array.from({length: 8}, () => service.status()));
  const task = (n: number): HostCommand => ({ type: "translate", settingsRevision: first.settingsRevision,
    jobId: "one", batchId: String(n), blocks: [{ id: "1", text: "OK" }] });
  await Promise.all(Array.from({length: 25}, (_, i) => service.handle(task(i))));
  assert.equal(read.mock.callCount(), 1, "one cold read, zero additional settings file reads");
  assert.equal(session.mock.callCount(), 1, "one cold read, zero additional account file reads");
  const other = new SettingsStore(directory);
  await other.save({ ...input, parallelism: 3 });
  const updated = await service.status();
  assert.equal(updated.settingsRevision, first.settingsRevision);
  assert.equal(workers(updated), 3);
  await other.save({ ...input, customModel: "b" });
  await assert.rejects(service.handle(task(26)), { code: "CONFIG_REQUIRED" });
  assert.equal(read.mock.callCount(), 3, "one reload for each change");
  const changed = await service.status();
  t.mock.method(model, "translate", async () => {
    await other.setLanguage("ja");
    return [{ id: "1", text: "late" }];
  });
  const late = { ...task(27), settingsRevision: changed.settingsRevision } as HostCommand;
  await assert.rejects(service.handle(late), { code: "CONFIG_REQUIRED" });
});

test("model-only changes keep endpoint, language, glossary and key, and reject an outdated dialog", {timeout:4000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "folio-model-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = new SettingsStore(directory);
  const auth = new ChatGPTAuth({ dataDir: directory, fetch: async () => { throw Error("offline"); } });
  await settings.save({provider:"custom", customModel:"first", customBaseUrl:"http://localhost:4321/v1",
    chatgptModel:"", targetLanguage:"fr", apiKey:"placeholder", glossary:"apple=pomme"});
  const service = new HostService(settings, auth, {} as ModelProviders, {stamp:storageStamp(directory)});
  t.after(()=>service.close());
  const revision = (await service.status()).settingsRevision;
  const command = { type:"settings.model", provider:"custom", model:"new", revision } as const;
  validateCommand(command);
  const status = await service.handle(command) as HostStatus;
  assert.equal(status.settings.customModel,"new");
  assert.equal(status.settings.targetLanguage,"fr");
  assert.equal(status.settings.glossary,"apple=pomme");
  assert.equal((await settings.read()).apiKey,"placeholder");
  assert(!JSON.stringify(status).includes("placeholder"));
  await assert.rejects(service.handle({...command,model:"later"}), {code:"CONFIG_REQUIRED"});
  assert.equal((await settings.read()).customModel,"new");
  const stale = {provider:"custom" as const,chatgptModel:"",customBaseUrl:"https://unused.invalid/v1",customModel:"first",
    keepConnection:true as const, glossary:"ice=glace",parallelism:1};
  validateCommand({type:"settings.save",settings:stale});
  assert.throws(()=>validateCommand({type:"settings.save",settings:{...stale,apiKey:"invalid combination"}}));
  await settings.save(stale);
  const latest = await settings.read();
  assert.equal(latest.glossary,"ice=glace");
  assert.equal(latest.parallelism,1);
  assert.equal(latest.customModel,"new");
  assert.equal(latest.targetLanguage,"fr");
  assert.equal(latest.customBaseUrl,"http://localhost:4321/v1");
  assert.equal(latest.apiKey,"placeholder");
});

test("a late 429 from the old model must not put the newly configured endpoint on cooldown", async () => {
  const queue = new RequestQueue(2);
  const { signal } = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const old = queue.run(signal, async () => {
    await gate;
    throw new Throttled(30_000);
  });
  await Promise.resolve();
  queue.configure(6, true);
  release();
  await assert.rejects(old, { code: "LIMIT_REACHED" });
  assert.equal(queue.limit, 6);
  let sent = false;
  const next = queue.run(signal, async () => { sent = true; }, "visible");
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert(sent, "a new endpoint should not inherit the old Retry-After");
  } finally {
    queue.configure(6, true);
    await next;
  }
});

test("a throttled operation is not replayed across an endpoint change", async () => {
  const queue = new RequestQueue(1);
  let calls = 0;
  const task = queue.run(new AbortController().signal, async () => {
    if (++calls === 1) throw new Throttled(5000);
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  queue.configure(1, true);
  await assert.rejects(task, { code: "LIMIT_REACHED" });
  assert.equal(calls, 1);
});
