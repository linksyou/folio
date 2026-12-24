/** Opt in to a loopback model with a known public corpus. Never read installed credentials. */
import { mkdir, writeFile } from "node:fs/promises";
import { modelSession } from "./model-session.js";
import type { HostStatus, Translation } from "../src/shared/protocol.js";

import { sentences } from "../tests/fixtures/sentences.js";

// All three sets are now development examples. Keep them separate from the blind corpus.
const extra = process.env.FOLIO_QUALITY_EXTRA === "1";
const fresh = process.env.FOLIO_QUALITY_FRESH === "1";
const corpus = fresh ? [
  ["web", "After you squash the last four commits, push the branch to your fork."],
  ["web", "The box must be at least 12 cm wide but no more than 15 cm tall."],
  ["web", "Your files stay on this device unless you choose to share them."],
  ["web", "In v1.8.0, reports that used to take 30 seconds open 40% faster."],
  ["document", "切符を買ったつもりでしたが、予約しただけでした。"],
  ["document", "She set the cup down so gently that the tea barely moved."],
  ["document", "There were twice as many bicycles as there were cars."],
  ["document", "By refusing to sign, he neither accepted the offer nor gave up his right to appeal."],
  ["subtitle", "If it had been you, I'd have come back, too."],
  ["subtitle", "You're telling me! I was there for three hours."],
  ["subtitle", "We can take the stairs. It's only one floor."],
  ["subtitle", "I said next Friday, not this Friday."],
] as const : extra ? [
  ["web", "Do not turn sync back on until both devices have finished downloading."],
  ["web", "Selecting Cancel here keeps the draft but discards the attachment."],
  ["web", "An increase from 4% to 5% is one percentage point, or 25% in relative terms."],
  ["web", "Only v3.1.4 and later support ⟪FOLIO:0⟫. Older clients ignore it."],
  ["document", "Rain was still falling at noon, although the forecast had promised a clear morning."],
  ["document", "Fewer than half of the respondents said they would rule out a second visit."],
  ["document", "By the time we noticed that the tide had turned, the footprints were gone."],
  ["document", "ドアを閉めたつもりだったが、猫はもう外にいた。"],
  ["subtitle", "Don't mention it. You'd have done the same for me."],
  ["subtitle", "Great. Another meeting that could have been an email."],
  ["subtitle", "Easy does it. That box is heavier than it looks."],
  ["subtitle", "You didn't have to come all this way."],
] as const : sentences;

// Whole batches exercise real streaming JSON, correct ordering and cross-sentence context.
// These examples are kept separate from the twenty single-sentence checks.
const groups = [
  ["web", ["Release notes", "The update is optional. Existing projects will continue to work.", "Back up the project before installing the update."]],
  ["web", ["After a cache miss, wait for the first request to finish.", "If that request fails, both tabs should show the same error.", "Keep the original paragraph visible until then."]],
  ["document", ["At six the boats were still tied to the pier.", "By seven they had all disappeared into the mist.", "Only the ropes were left, tapping against the wood."]],
  ["subtitle", ["Did you get the tickets?", "I thought you had them.", "Then we'd better run!"]],
  ["subtitle", ["You could have called.", "I know. I'm sorry.", "Just don't do it again."]],
  ["document", ["The old bridge was closed to cars but remained open to pedestrians.", "None of the three proposed routes would take less than 20 minutes."]],
  ["web", ["Select ⟪FOLIO:0⟫ to open the menu.", "Do not remove ⟪FOLIO:0⟫ until the changes have been saved."]],
  ["document", ["出発の前に、もう一度だけ海を見に行った。", "波の音しか聞こえなかった。"]],
] as const;

const endpoint = process.env.FOLIO_LOCAL_MODEL_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(endpoint)) throw Error("设置 FOLIO_LOCAL_MODEL_URL 指向本机 127.0.0.1 端口的 /v1 接口。");
const { send, close } = await modelSession(process.env.FOLIO_BENCHMARK_HOST ?? "dist/host/main.cjs");

try {
  const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
  const glossary = process.env.FOLIO_QUALITY_GLOSSARY ?? "";
  const status = await send({ type: "settings.save", settings: { provider: "custom", chatgptModel: "",
    customBaseUrl: endpoint, customModel: model, targetLanguage: "zh-CN", glossary } }) as HostStatus;
  const results = [];
  const batches = [];
  const legacy = process.env.FOLIO_QUALITY_LEGACY_IDS === "1";
  const output = fresh ? "test-results/quality-fresh.json" : extra ? "test-results/quality-extra.json" : "test-results/quality.json";
  await mkdir("test-results", { recursive: true });
  for (const [index, [kind, source]] of corpus.entries()) {
    const start = performance.now();
    let previewMs: number | null = null;
    let translation = "", error = "";
    try {
      const response = await send({ type: "translate", jobId: "quality", batchId: `q-${index}`,
        settingsRevision: status.settingsRevision, blocks: [{ id: "1", text: source }],
        ...(kind === "web" ? {} : { kind }) }, () => { previewMs ??= Math.round(performance.now() - start); });
      translation = (response as Translation[])[0].text;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "unknown";
    }
    const completeMs = Math.round(performance.now() - start);
    results.push({ kind, source, translation, error, previewMs, completeMs });
    await writeFile(output, JSON.stringify({ model, glossary, results }, null, 2) + "\n");
    console.log(index + 1, previewMs, completeMs, error || translation);
    if (index >= 1 && results.every(item => item.error)) throw Error("连续失败，请检查本机模型。");
  }
  if (!extra && !fresh && process.env.FOLIO_QUALITY_BATCHES === "1") for (const [index, [kind, sources]] of groups.entries()) {
    const blocks = sources.map((text, i) => ({ id: legacy ? crypto.randomUUID() : String(i + 1), text }));
    const start = performance.now();
    let previewMs: number | null = null;
    let translations: string[] = [], error = "";
    try {
      const response = await send({ type: "translate", jobId: "reading", batchId: `g-${index}`,
        settingsRevision: status.settingsRevision, blocks, ...(kind === "web" ? {} : { kind }) },
      () => { previewMs ??= Math.round(performance.now() - start); }) as Translation[];
      translations = blocks.map(b => response.find(item => item.id === b.id)!.text);
    } catch (cause) { error = cause instanceof Error ? cause.message : "unknown"; }
    const completeMs = Math.round(performance.now() - start);
    batches.push({ kind, sources, translations, error, previewMs, completeMs });
    console.log(`G${index+1}`, previewMs, completeMs, error || translations.join(" / "));
  }
  await writeFile(output, JSON.stringify({ model, glossary, results, batches, legacy }, null, 2) + "\n");
  if (results.some(item => item.error) || batches.some(item => item.error)) process.exitCode = 1;
} finally {
  await close();
}
