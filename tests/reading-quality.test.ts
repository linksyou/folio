import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeGlossary, matchingTerms } from "../src/shared/glossary.js";
import { checkTranslation, instructions } from "../src/host/translation-quality.js";
import { SettingsStore, type Settings } from "../src/host/settings.js";
import { validateCommand } from "../src/shared/validation.js";

const settings: Settings = { provider: "custom", customModel: "fixture", chatgptModel: "", customBaseUrl: "http://127.0.0.1:7777/v1",
  revision: "one", apiKey: "", targetLanguage: "zh-CN", glossary: "C++=C++\ncache miss=缓存未命中\nAPI=接口\n天光=日光" };

test("glossary entries are literal, case-sensitive and bounded", () => {
  assert.equal(normalizeGlossary(" API = 接口 \r\n\n  term=术语"), "API=接口\nterm=术语");
  for (const text of ["API", "API=", "=API", "API=a=b", "API=甲\n API=乙", `${"a".repeat(81)}=乙`,
    Array.from({ length: 101 }, (_, i) => "key" + i + "=值").join("\n")]) assert.throws(() => normalizeGlossary(text));
  assert.deepEqual(matchingTerms(settings.glossary!, ["XAPI and api", "using C++, 天光正好", "caches misses"]),
    [["C++","C++"], ["天光","日光"]]);
});

test("only matched terms reach the prompt and synthetic markers are absent from ordinary prose", () => {
  const prompt = instructions(settings, true, [{ id: "1", text: "Another cache miss!" }]);
  assert(prompt.includes("缓存未命中"));
  assert(!prompt.includes("FOLIO") && !prompt.includes("日光") && !prompt.includes("接口"));
  const masked = instructions(settings, false, [{ id: "1", text: "See ⟪FOLIO:10⟫ first." }], "document");
  assert(masked.includes("⟪FOLIO:") && masked.includes("JSON") && masked.includes("document"));
  const spoken = instructions(settings, true, [{ id: "2", text: "Look up!" }], "subtitle");
  assert(spoken.includes("subtitles") && !spoken.includes("JSON"));
});

test("language-specific guidance is local to matching contexts and respects custom Git terminology", () => {
  const prompt = (text: string, preferences = settings) => instructions(preferences, true, [{ id: "1", text }], "subtitle");
  assert(prompt("Apply a squash merge in Git.").includes("Squashing"));
  assert(!prompt("Serve the squash.").includes("Squashing"));
  assert(!prompt("Squash these commits.", { ...settings, glossary: "commits=提交记录" }).includes("Squashing"));
  assert(prompt("払ったつもりです。").includes("时态"));
  assert(!prompt("払うつもりです。").includes("时态"));
  assert(prompt("I'd have helped, too.").includes("我也会"));
  assert(!prompt("I'd have helped, too.", { ...settings, targetLanguage: "en" }).includes("我也会"));
  assert(!prompt("I'd have chosen this one.").includes("我也会"));
});

test("revisions change with glossary edits but old clients do not erase terms", async () => {
  const dir = await mkdtemp(join(tmpdir(), "folio-glossary-"));
  try {
    const store = new SettingsStore(dir);
    const saved = await store.save(settings);
    const legacy = await store.save({ ...settings, glossary: undefined });
    assert.equal(saved.revision, legacy.revision);
    assert.equal(legacy.glossary, settings.glossary);
    const reset = await store.save({ ...settings, glossary: "" });
    assert.notEqual(reset.revision, legacy.revision);
    assert.equal(reset.glossary, "");
    await assert.rejects(store.save({ ...settings, glossary: "broken" }), { code: "INVALID_CONFIG" });
    assert.equal((await store.read()).revision, reset.revision);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("wire rejects out-of-range scene kinds and terms", () => {
  const command = { type: "translate", jobId: "j", settingsRevision: "m", blocks: [{ id: "1", text: "hello" }] };
  for (const kind of [undefined, "document", "subtitle"]) validateCommand({ ...command, kind });
  assert.throws(() => validateCommand({ ...command, kind: "arbitrary" }));
  assert.throws(() => validateCommand({ type: "settings.save", settings: { ...settings, glossary: "x".repeat(4_001) } }));
});

test("check verifiable mistakes without treating identical technical labels as failures", () => {
  checkTranslation("Deploy v2.3.1 at 3.5%.", "部署 v2.3.1，比例为 3.5％。", "zh-CN");
  checkTranslation("C++", "C++", "zh-CN");
  checkTranslation("Folio API", "Folio API", "zh-CN");
  checkTranslation("Growth: 5.6%", "Croissance de 5,6 %", "fr");
  checkTranslation("⟪FOLIO:3⟫", "⟪FOLIO:3⟫", "zh-CN");
  for (const [input, output] of [["Use v1.9.1", "使用 v1.9.2"], ["From 45% to 60%", "从 45% 到 65%"]]) {
    assert.throws(() => checkTranslation(input, output, "zh-CN"), { code: "VALUE_CHANGED" });
  }
  assert.throws(() => checkTranslation("Read ⟪FOLIO:1⟫", "阅读", "zh-CN"), { code: "INVALID_RESPONSE" });
  assert.throws(() => checkTranslation("Read this", "译文 ⟪FOLIO:0⟫", "zh-CN"), { code: "INVALID_RESPONSE" });
  const text = "We reached the lake just before the sun rose.";
  assert.throws(() => checkTranslation(text, text, "zh-CN"), { code: "UNTRANSLATED" });
  checkTranslation(text, text, "en");
});
