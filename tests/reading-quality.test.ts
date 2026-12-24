import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeGlossary, matchingTerms } from "../src/shared/glossary.js";
import { translationPrompt } from "../src/host/translation-prompt.js";
import { checkTranslation } from "../src/host/translation-quality.js";
import { SettingsStore, type Settings } from "../src/host/settings.js";
import { validateCommand } from "../src/shared/validation.js";

const instructions = (...args: Parameters<typeof translationPrompt>) => translationPrompt(...args).prompt;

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
  assert(spoken.includes("只输出简体中文译文") && spoken.includes("语气") && !spoken.includes("JSON"));
  const english = instructions({...settings, targetLanguage:"en"}, true, [{id:"2", text:"抬头。"}], "subtitle");
  assert(english.includes("subtitles") && !english.includes("简体中文") && !english.includes("JSON"));
  const dialogue = instructions(settings, false, [{id:"1",text:"Look."},{id:"2",text:"I know."}], "subtitle");
  assert(dialogue.includes("subtitles") && dialogue.includes("JSON"));
});

test("the system prefix depends on the task, never on matching a benchmark sentence", () => {
  for (const kind of ["subtitle", "document", undefined] as const) {
    const prompt = (text: string) => instructions(settings, true, [{ id: "1", text }], kind);
    for (const text of ["Apply a squash merge in Git.", "払ったつもりです。", "I'd have helped, too.",
      "Never give up without trying.", "They were telling me!", "New text."]) {
      assert.equal(prompt(text), prompt("Ordinary prose."));
    }
  }
  checkTranslation("A 50% share", "一半的份额", "zh-CN");
  checkTranslation("A 50% share", "百分之五十的份额", "zh-CN");
  checkTranslation("Up by 2.50%", "增长了 2.5%", "zh-CN");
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

test("concurrent language changes do not copy or overwrite another browser's credentials, glossary or draft", async () => {
  const dir = await mkdtemp(join(tmpdir(), "folio-language-"));
  try {
    const first = new SettingsStore(dir);
    const second = new SettingsStore(dir);
    const initial = await first.save({ ...settings, apiKey: "not-a-real-key" });
    await Promise.all([first.setLanguage("de"), second.save({ ...settings, apiKey: undefined,
      targetLanguage: undefined, customModel: "revised", glossary:"pier=栈桥" })]);
    const result = await first.read();
    assert.equal(result.targetLanguage, "de");
    assert.equal(result.apiKey, "not-a-real-key");
    assert.equal(result.customModel, "revised");
    assert.equal(result.glossary, "pier=栈桥");
    assert.notEqual(result.revision, initial.revision);
    assert.equal((await second.setLanguage("de")).revision, result.revision);
    for (const value of ["", "constructor", "/tmp", false, undefined]) {
      assert.throws(() => validateCommand({ type: "settings.language", targetLanguage: value }), { code: "INVALID_REQUEST" });
    }
    validateCommand({ type: "settings.language", targetLanguage: "fr" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("percentage changes and omissions block commit, equivalent fractions do not", () => {
  const check = (before: string, after: string) => checkTranslation(before, after, "zh-CN");
  for (const [from, to] of [["5% and 5%", "仅 5%"], ["50%", "只有百分之四十"], ["25%", "一半"],
    ["3.5%", "大约"], ["10%", "10% 和 30%"], ["−50%", "50%"]]) {
    assert.throws(() => check(from, to), { code: "VALUE_CHANGED" });
  }
  for (const [from, to] of [["50% and 25%", "一半和四分之一"], ["12.5%", "百分之十二点五"],
    ["From 20-50%", "从 20 到 50%"], ["75 percent", "3/4"], ["25,5 %", "百分之25.5"]]) check(from, to);
});

test("a reader's second pass changes only the editing task, never the source or glossary", () => {
  for (const text of ["His note.", "He asked for a cache refresh when the first request timed out, but nobody answered."]) {
    const blocks = [{ id: "1", text }];
    const context = { genre: "technical" as const, heading: "Operations", previous: ["The site was unreachable."] };
    const first = translationPrompt(settings, true, blocks, "document", context);
    const revised = translationPrompt(settings, true, blocks, "document", { ...context, polish: true });
    assert.equal(first.input, revised.input);
    assert(!first.prompt.includes("译审"));
    assert(revised.prompt.includes("译审"));
    assert(!revised.prompt.includes(context.heading));
    assert.equal(revised.prompt.includes("缓存"), first.prompt.includes("缓存"));
  }
});
