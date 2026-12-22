/** WebKit checks only the document layout. Chrome APIs and data are local stubs. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { webkit } from "playwright";
import { PROTOCOL_VERSION } from "../src/shared/protocol.js";
import { markdown, vtt } from "../tests/fixtures/reading.js";

const output = resolve("test-results/layout");
const root = resolve("dist/extension");
await mkdir(output, { recursive: true });
const browser = await webkit.launch({ headless: true, executablePath: process.env.FOLIO_WEBKIT_EXECUTABLE });
const checks: string[] = [];
try {
  for (const width of [320, 390, 1024, 1440]) {
    const colorScheme = width === 390 || width === 1440 ? "dark" : "light";
    const context = await browser.newContext({
      viewport: { width, height: width < 720 ? 844 : 940 }, colorScheme,
      reducedMotion: "reduce", hasTouch: width < 720, deviceScaleFactor: 2,
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const errors: string[] = [];
      page.on("pageerror", err => errors.push(err.message));
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.protocol === "blob:" && url.origin === "https://folio.test") return route.continue();
        const path = resolve(root, "." + url.pathname);
        if (url.origin !== "https://folio.test" || !path.startsWith(root + sep)) return route.abort();
        await route.fulfill({ path });
      });
      await page.addInitScript(protocolVersion => {
        const data: Record<string, unknown> = {};
        const status = {
          protocolVersion, settingsRevision: "local",
          settings: { provider: "custom", customBaseUrl: "http://127.0.0.1/v1", customModel: "local-reader",
            chatgptModel: "", hasApiKey: false, targetLanguage: "zh-CN" },
          auth: { state: "signed_out", profiles: [], planEnabled: false },
        };
        Object.defineProperty(window, "chrome", { value: {
          storage: { local: { async get() { return data; }, async set(value: object) { Object.assign(data, value); } },
            onChanged: { addListener() {} } },
          runtime: { async sendMessage(message: { type: string; command?: { type: string } }) {
            const responses: Record<string, unknown> = {
              "host.request": message.command?.type === "status" ? status : { ready: true },
              "page.action": { status: "idle", total: 0, completed: 0, failed: 0, message: "" },
              "reader.status": { target: "zh-CN" }, "video.action": { state: "off" },
              "site.status": { supported: false, enabled: false, permission: false },
              "cache.status": { enabled: true, entries: 0, bytes: 0, origins: [] },
            };
            return { ok: true, result: responses[message.type] ?? {} };
          } },
        } });
      }, PROTOCOL_VERSION);
      const capture = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        const size = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: innerWidth }));
        const key = `${name}-${width}-${colorScheme}`;
        await page.screenshot({ path: resolve(output, key + ".png") });
        assert(size.content <= size.viewport, `${key} overflow ${size.content} > ${size.viewport}`);
        assert.deepEqual(errors, [], key + " JavaScript errors");
        checks.push(key);
      };
      await page.goto("https://folio.test/popup.html");
      await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("#start")?.disabled);
      assert(await page.locator("#open-reader").isEnabled());
      assert(await page.locator("#captions").isDisabled());
      await capture("restricted");
      await page.goto("https://folio.test/options.html");
      await page.locator("#custom-section").waitFor();
      await page.locator('a[href="#reading-settings"]').click();
      await page.locator("#glossary").fill("cache miss = 缓存未命中");
      await capture("terms");
      await page.goto("https://folio.test/reader.html");
      await capture("welcome");
      for (const [ext, raw] of [["md", markdown + "\n" + "word".repeat(80)], ["vtt", vtt]]) {
        await page.locator("#file").setInputFiles({ name: "翻译文件".repeat(10) + "." + ext,
          mimeType: "text/plain", buffer: Buffer.from(raw) });
        await page.locator(ext === "vtt" ? ".cue" : ".heading").first().waitFor();
        await page.locator("#bilingual").click();
        await capture(ext);
      }
    } finally { await context.close(); }
  }
  console.log("PASS", checks.length, "WebKit layouts with stubbed extension APIs", browser.version());
  await writeFile(resolve(output, "results.json"), JSON.stringify({ browser: browser.version(), checks }, null, 2));
} finally { await browser.close(); }
