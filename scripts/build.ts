import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { appendFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { readingTheme } from "../src/extension/theme.js";
import { EXTENSION_PUBLIC_KEY } from "../src/shared/extension-identity.js";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
const readable = process.env.FOLIO_READABLE_BUILD === "1";
const browserBundle = {
  minify: !readable,
  sourcemap: readable ? true : "external",
  legalComments: "eof",
} as const;

await rm("dist", { recursive: true, force: true });
await mkdir("dist/extension", { recursive: true });
const [, host, reader] = await Promise.all([
  build({
    entryPoints: ["src/extension/background.ts", "src/extension/content.ts", "src/extension/captions.ts", "src/extension/popup.ts", "src/extension/options.ts"],
    bundle: true, outdir: "dist/extension", platform: "browser", target: "chrome120",
    format: "iife", ...browserBundle,
  }),
  build({
    entryPoints: ["src/host/main.ts"], bundle: true, outfile: "dist/host/main.cjs",
    platform: "node", target: "node22", format: "cjs", sourcemap: false, legalComments: "eof", metafile: true,
  }),
  build({
    entryPoints: { reader: "src/extension/reader.ts", "markdown-worker": "src/extension/files/markdown-worker.ts",
      "repack-worker": "src/extension/files/repack-worker.ts", "math-worker": "src/extension/files/math-worker.ts" },
    bundle: true, outdir: "dist/extension", platform: "browser",
    // The browser entry creates an HTML element. Workers have no document.
    alias: { "decode-named-character-reference": fileURLToPath(import.meta.resolve("decode-named-character-reference")) },
    format: "esm", target: "chrome120", splitting: true, chunkNames: "chunks/[name]-[hash]",
    ...browserBundle, metafile: true,
  }),
]);

// Keep notices with the component that actually ships these dependencies.
async function includeLicenses(files: string[], output: string) {
  const packages = new Set(files.flatMap((file) => {
    const match = /^(node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
    return match ? [match[1]] : [];
  }));
  for (const directory of [...packages].sort()) {
    const filename = (await readdir(directory)).find((name) => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(name));
    if (!filename) throw new Error(`Missing dependency license: ${directory}`);
    const license = await readFile(`${directory}/${filename}`, "utf8");
    await appendFile(output, `\n/* ${directory}\n${license.replaceAll("*/", "* /")}\n*/\n`);
  }
}
await includeLicenses(Object.keys(host.metafile!.inputs), "dist/host/main.cjs");
const readerDependencies = Object.values(reader.metafile!.outputs).flatMap(output =>
  Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0).map(([name]) => name));
await includeLicenses([...readerDependencies, "node_modules/pdfjs-dist/legacy/build/pdf.mjs"],
  "dist/extension/THIRD_PARTY_NOTICES.txt");
for (const module of ["pdf", "pdf.worker"]) {
  await cp(`node_modules/pdfjs-dist/legacy/build/${module}.min.mjs`, `dist/extension/${module}.mjs`);
}
await cp("node_modules/pdfjs-dist/standard_fonts", "dist/extension/standard_fonts", { recursive: true });
await cp("node_modules/pdfjs-dist/cmaps", "dist/extension/cmaps", { recursive: true });
const controls = await readFile("src/extension/ui.css", "utf8");
await writeFile("dist/extension/ui.css", readingTheme(":root") + controls);
for (const file of ["lettering.svg", "popup.html", "options.html", "options.css", "popup.css", "reader.html", "reader.css", "reader-pdf.css", "reader-review.css"]) {
  await cp(`src/extension/${file}`, `dist/extension/${file}`);
}
await cp("src/extension/icons", "dist/extension/icons", { recursive: true });
const icons = Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/icon-${size}.png`]));
await writeFile("dist/extension/manifest.json", JSON.stringify({
  manifest_version: 3,
  name: "Folio",
  version,
  description: "翻译网页、文件和视频字幕。使用 ChatGPT 或自定义 API，支持双语对照与仅译文阅读。",
  minimum_chrome_version: "120",
  key: EXTENSION_PUBLIC_KEY,
  icons,
  permissions: ["activeTab", "scripting", "nativeMessaging", "storage"],
  optional_host_permissions: ["http://*/*", "https://*/*"],
  commands: {
    "translate-page": { suggested_key: { default: "Alt+A" }, description: "翻译当前网页正文" },
    "restore-page": { suggested_key: { default: "Alt+R" }, description: "恢复当前网页原文" },
  },
  action: { default_popup: "popup.html", default_title: "Folio · 翻译当前网页", default_icon: icons },
  options_ui: { page: "options.html", open_in_tab: true },
  background: { service_worker: "background.js" },
}, null, 2) + "\n");
console.log("已构建 dist/extension 和 dist/host/main.cjs。");
