/** A small diagnostic for repeated homographs. These are authored probes,
 * never blind-test items, and this script never decides which wording is right. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { AppError } from "../src/shared/errors.js";
import { plainFile } from "../src/extension/files/document.js";
import { translateFile } from "../src/extension/files/translate.js";
import type { HostStatus, Translation } from "../src/shared/protocol.js";
import { modelSession } from "./model-session.js";

const examples = [
  ["Bank", "We rowed to shore. I pulled the boat up out of the water.", "I need to withdraw cash. Which branch is open?"],
  ["Match", "The two teams met on the field. What a game!", "We need to light the stove. Do you have anything to strike?"],
  ["Spring", "The snow has melted. The daffodils are blooming.", "The old clock has stopped. We need to replace the coil."],
  ["Seal", "The pup slid off the ice. It chased the fish underwater.", "This lid is leaking. We need a new rubber ring."],
  ["Draft", "The author wants my comments. This manuscript is unfinished.", "Please close the window. Cold air is blowing in."],
  ["Current", "Don't swim here. A powerful stream will carry you away.", "Connect the ammeter in series. Read the value in amperes."],
  ["Volume", "The radio is too loud. Please turn it down.", "Measure all three sides of the box. Multiply them together."],
  ["Bark", "That dog is noisy. Listen to the sound it makes.", "What's peeling off the tree? Look at the trunk."],
  ["File", "Save your work. Choose a folder on the disk.", "This metal edge is rough. We need a tool with fine teeth."],
  ["Date", "Our appointment is next Tuesday. Check the calendar.", "This fruit grows on a palm tree. Take out the pit before eating."],
  ["Pitch", "The strings are out of tune. The note is too high.", "Both football teams are ready. The grass is muddy after the rain."],
  ["Bat", "A mammal flew out of a cave. It hunted by echolocation.", "Who is at the plate? The baseball player just broke his wooden one."],
];

const endpoint = process.env.FOLIO_LOCAL_MODEL_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(endpoint)) throw Error("需要本机模型");
const output = process.env.FOLIO_SENSES_FILE ?? "test-results/senses.json";
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const { send, close } = await modelSession(process.env.FOLIO_BENCHMARK_HOST ?? "dist/host/main.cjs");
try {
  const status = await send({type: "settings.save", settings: {provider: "custom", chatgptModel: "",
    customModel: model, customBaseUrl: endpoint, targetLanguage: "zh-CN"}}) as HostStatus;
  const revision = status.settingsRevision;
  const results = [];
  let n = 0;
  for (const [word, left, right] of examples) {
    const file = plainFile([left, word, right, word].join("\n"));
    for (const useContext of [false, true]) {
      // Both lead-ins are already read. Translate just the two repeated labels
      // with the real reader queue, local host and normal provider path.
      const completed = new Map([[0, left], [2, right]]);
      const requests: unknown[] = [];
      const errors: string[] = [];
      await translateFile(file, {
        ready: Promise.resolve({revision, useContext, target: "zh-CN", workers: 1, individual: true}),
        async translate(blocks, priority, _preview, _signal, context) {
          requests.push({blocks, context});
          try {
            return await send({type: "translate", jobId: "sense", batchId: `w-${++n}`,
              kind: "document", blocks, priority, context, settingsRevision: revision}, () => {}) as Translation[];
          } catch (error) {
            // modelSession exposes the native error code as an Error message.
            // The real reader receives AppError and preserves that code.
            if (error instanceof Error && /^[A-Z_]+$/.test(error.message)) throw new AppError(error.message, "");
            throw error;
          }
        }, close() {},
      }, {completed, visible: new Set(), retrySingles: false,
        update(_index, _text, _state, error) { if (error) errors.push(error.code); }});
      results.push({word, left, right, useContext, requests, errors, result: [completed.get(1), completed.get(3)]});
    }
  }
  await mkdir(dirname(output), {recursive: true});
  await writeFile(output, JSON.stringify({model, results}, null, 2) + "\n");
  console.log(results.length, "pairs,", n, "requests,", results.flatMap(r => r.errors).length, "errors");
} finally {
  await close();
}
