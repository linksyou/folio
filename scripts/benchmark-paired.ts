/** Blind single-passage comparison. Only public input and loopback inference
 * in fresh homes, with neither access to nor fallback to installed accounts. */
import { originalSingles } from "../tests/fixtures/sentences.js";
import { randomInt, createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import type { HostStatus, Translation } from "../src/shared/protocol.js";
import { type TranslationContext, type Genre } from "../src/shared/translation-context.js";
import { preservesProtectedText, type ProtectedText } from "../src/shared/protected-text.js";
import { modelSession } from "./model-session.js";

interface Sample {
  id: string; genre: Genre; text: string; context?: TranslationContext; protectedText: ProtectedText[];
  kind?: string; paired?: boolean;
}
const endpoint = process.env.FOLIO_LOCAL_MODEL_URL ?? "";
assert(/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(endpoint));
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const reverse = process.env.FOLIO_MODEL_REVERSE === "1";
const bundled = process.argv.includes("--singles");
const legacy = bundled || !!process.env.FOLIO_SINGLES_FILE;
const refine = process.argv.includes("--polish");
const input = process.env.FOLIO_SINGLES_FILE ?? process.env.FOLIO_HOLDOUT_FILE;
const replay = process.env.FOLIO_REPLAY === "1";
const continuous = process.argv.includes("--continuous");
if (continuous) assert(legacy && !refine && !replay, "Use --continuous with paired single sentences only");
assert((bundled || input) && (refine || replay || process.env.FOLIO_TEST_BASE_DIST) && process.env.FOLIO_PAIRS_OUTPUT);
if (refine) assert(!legacy && !replay, "polish compares the same build with and without explicit refinement");
const out = resolve(process.env.FOLIO_PAIRS_OUTPUT);
const rounds = legacy ? Number(process.env.FOLIO_MODEL_ROUNDS ?? 3) : 1;
assert(Number.isSafeInteger(rounds) && rounds > 0);
const loaded = bundled ? originalSingles : JSON.parse(await readFile(input!, "utf8"));
const samples: Sample[] = legacy ? loaded.results.map((r: { kind: string; source: string; error: string }, i: number) => ({
  id: String(i+1), kind: r.kind, genre: r.kind === "subtitle" ? "dialogue" : "article",
  paired: !r.error, text: r.source, protectedText: [],
})) : loaded.samples;
if (!legacy) {
  assert.equal(samples.length, 100);
  assert.equal(loaded.digest, createHash("sha256").update(JSON.stringify(samples)).digest("hex"));
}
await mkdir(out, { recursive: true });
const save = (label: string, value: unknown) => writeFile(resolve(out, label + ".json"), JSON.stringify(value, null, 2));
const profiles: Awaited<ReturnType<typeof open>>[] = [];
async function open(variant: "baseline" | "candidate", dist: string) {
  const source = resolve(dist, "host/main.cjs");
  const sha256 = createHash("sha256").update(await readFile(source)).digest("hex");
  const { send, close } = await modelSession(source);
  try {
    const preferences = await send({ type: "settings.save", settings: { provider: "custom", chatgptModel: "",
      customBaseUrl: endpoint, customModel: model, targetLanguage: "zh-CN" } }) as HostStatus;
    if (refine) assert(preferences.capabilities?.includes("context") && samples.every(s => s.context && !s.context.polish));
    async function translate(sample: Sample, round: number) {
      const context = refine && variant === "candidate" ? { ...sample.context!, polish: true } : sample.context;
      const kind = sample.kind ?? (sample.genre === "dialogue" ? "subtitle"
        : ["academic", "literature"].includes(sample.genre) ? "document" : "web");
      const command = { type: "translate", jobId: "review", batchId: sample.id + "-" + round,
        settingsRevision: preferences.settingsRevision, blocks: [{id: "1", text: sample.text}],
        ...(preferences.capabilities?.includes("context") && context ? { context } : {}),
        ...(kind === "web" || preferences.protocolVersion === 1 ? {} : { kind }) };
      const start = performance.now();
      let first: number | null = null, text = "", error = "";
      try {
        const items = await send(command, () => { first ??= performance.now() - start; }) as Translation[];
        text = items[0].text;
      } catch (cause) { error = (cause as Error).message; }
      const total = performance.now() - start;
      return { id: sample.id, round, first, total, text, error, variant, paired: sample.paired,
        preserved: preservesProtectedText(sample.text, text), context: !!command.context, polish: !!command.context?.polish };
    }
    return { close, translate, variant, sha256, protocol: preferences.protocolVersion };
  } catch (err) { await close(); throw err; }
}
try {
  const build = process.env.FOLIO_TEST_DIST ?? "dist";
  if (!replay) profiles.push(await open("baseline", refine ? build : process.env.FOLIO_TEST_BASE_DIST!));
  profiles.push(await open("candidate", build));
  if (refine) assert.equal(profiles[0].sha256, profiles[1].sha256);
  const entries: Awaited<ReturnType<typeof profiles[number]["translate"]>>[] = [], keys: object[] = [], pairs: object[] = [];
  await save("versions", { model, profiles, rounds, reverse, continuous, input: loaded.digest ?? createHash("sha256").update(JSON.stringify(samples)).digest("hex"), singles: legacy, refine });
  for (let r = 1; r <= rounds; r++) {
    // Continuous puts a whole set through one version before switching.
    // Keep the actual order on disk, including failed or missing answers.
    const order = (i: number) => (i + r + Number(reverse)) % 2 ? profiles : [...profiles].reverse();
    const start = entries.length;
    if (continuous) {
      const [leading] = order(0);
      for (const sample of samples) entries.push(await leading.translate(sample, r));
      await save("raw", entries);
    }
    for (const [i, sample] of samples.entries()) {
      const [leading, trailing] = order(continuous ? 0 : i);
      const first = continuous ? entries[start + i] : await leading.translate(sample, r);
      if (!continuous) entries.push(first);
      if (replay) {
        if ((i + 1) % 10 === 0 || i === samples.length - 1) {
          await save("raw", entries);
          console.log({ round: r, n: entries.length, errors: entries.filter(x=>x.error).length });
        }
        continue;
      }
      const second = await trailing.translate(sample, r);
      const [a, b] = randomInt(2) ? [second, first] : [first, second];
      entries.push(second);
      pairs.push({ id: sample.id, genre: sample.genre, source: sample.text, context: sample.context,
        markers: sample.protectedText, round: r, A: a.text, B: b.text });
      keys.push({ id: sample.id, round: r, A: a.variant, B: b.variant });
      if ((i + 1) % 10 === 0 || i === samples.length - 1) {
        await save("raw", entries);
        await save("pairs", pairs);
        await save("key", keys);
        console.log({ round: r, n: pairs.length, errors: entries.filter(x=>x.error).length });
      }
    }
  }
} finally {
  for (const p of profiles) await p.close();
}
