/** A self-contained unpacked install. Include licenses, never user configuration or source maps. */
import { readFile, readdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { strToU8, zipSync } from "fflate";
import { waves } from "../tests/fixtures/equations.js";
import { dialogue, story } from "../tests/fixtures/reading.js";

const { version } = JSON.parse(await readFile("dist/extension/manifest.json", "utf8"));
const name = "Folio-" + version;
const installer = await build({ entryPoints: ["scripts/install-host.ts"], format: "esm",
  bundle: true, platform: "node", target: "node22", write: false });
const files: Record<string, Uint8Array> = {
  "LICENSE": await readFile("LICENSE"),
  "README.md": await readFile("docs/TRY.md"),
  "scripts/install-host.mjs": installer.outputFiles[0].contents,
  "dist/host/main.cjs": await readFile("dist/host/main.cjs"),
  "examples/waves.md": strToU8(waves+"\n"),
  "examples/lake.md": strToU8("# " + story.map(([line]) => line).join("\n\n") + "\n"),
  "examples/lake.webm": await readFile("tests/fixtures/lake.webm"),
};
const time = (i: number) => "00:00:" + String(i * 3).padStart(2, "0");
for (const format of ["srt", "vtt"]) {
  const suffix = format === "vtt" ? ".000" : ",000";
  const cues = dialogue.map(([line], i) => `${i + 1}\n${time(i) + suffix} --> ${time(i + 1) + suffix}\n${line}\n`);
  files["examples/lake." + format] = strToU8((format === "vtt" ? "WEBVTT\n\n" : "") + cues.join("\n"));
}
const dir = "dist/extension";
for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || entry.name.endsWith(".map") || entry.name.startsWith(".")) continue;
  const file = entry.parentPath + "/" + entry.name;
  files[file] = await readFile(file);
}
const path = "dist/" + name + ".zip";
const sorted = Object.fromEntries(Object.keys(files).sort().map(file => [file, files[file]]));
await writeFile(path, zipSync({ [name]: sorted }, { level: 7, mtime: new Date(2000, 0, 1) }));
console.log(path);
