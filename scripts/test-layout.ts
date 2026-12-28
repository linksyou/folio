/** Exercise the built surfaces with local API fixtures. Installed Chrome is tested separately. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium, webkit, type Browser, type Locator } from "playwright";
import { build } from "esbuild";
import { checkBookLayout } from "./check-book-layout.js";
import type { checkGeometry } from "./check-geometry.js";
import { checkReaderEquations } from "./check-reader-equations.js";
import { checkReaderSearch } from "./check-reader-search.js";
import { checkReadingInk } from "./check-reading-ink.js";
import { verifyContrastProbe } from "./sample-contrast.js";
import { checkAccessibility } from "./check-accessibility.js";
import { checkCaptionPaint } from "./check-caption-paint.js";
import { PROTOCOL_VERSION } from "../src/shared/protocol.js";
import type { ReadingReply, ReadingRequest } from "../src/extension/reading-channel.js";
import { markdown, vtt } from "../tests/fixtures/reading.js";

// Bundle the actual probe, including generated helpers, into the page realm.
const probe = (await build({
  entryPoints: ["scripts/check-geometry.ts"], bundle: true, write: false, format: "iife", globalName: "geometry",
  footer: { js: "geometry.checkGeometry()" },
})).outputFiles[0].text;
const shelfOnly = process.env.FOLIO_SHELF_ONLY === "1";
const out = resolve(shelfOnly ? "test-results/book-layout" : "test-results/layout");
const root = resolve("dist/extension");
const measurements: Record<string, ReturnType<typeof checkGeometry>> = {};
const issues: string[] = [];
const audits: Record<string, Awaited<ReturnType<typeof checkAccessibility>>> = {};
const browsers: Record<string, string> = {};

// The hit target can work even when the moving background falls behind it.
// Measure the rendered edges, including the transform, with motion reduced.
async function checkChoice(choice: Locator, keyboard = false) {
  const { selected, maxError, focus } = await choice.evaluate(el => {
    const group = el.closest(".proof-choices")!;
    const well = group.getBoundingClientRect();
    const hit = el.getBoundingClientRect();
    const fill = getComputedStyle(group, "::after");
    const left = well.left + parseFloat(fill.left) + new DOMMatrixReadOnly(fill.transform).m41;
    const top = well.top + parseFloat(fill.top);
    const style = getComputedStyle(el);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    return {
      selected: el.matches(':checked, [aria-pressed="true"]'),
      maxError: Math.max(Math.abs(left - hit.left), Math.abs(left + parseFloat(fill.width) - hit.right),
        Math.abs(top - hit.top), Math.abs(top + parseFloat(fill.height) - hit.bottom)),
      focus: document.activeElement === el && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2 &&
        ring <= Math.min(hit.left - well.left, well.right - hit.right, hit.top - well.top, well.bottom - hit.bottom),
    };
  });
  assert(selected && maxError <= .5, `${choice}: selected=${selected}, highlight off by ${maxError}px`);
  if (keyboard) assert(focus, `${choice}: keyboard focus must stay visible inside the group`);
}

async function examine(browser: Browser, engine: string, width: number, colorScheme: "dark" | "light") {
  const output = resolve(out, engine);
  await mkdir(output, { recursive: true });
  const context = await browser.newContext({
    viewport: { width, height: width < 720 ? 844 : 940 }, colorScheme,
    reducedMotion: "reduce", hasTouch: true, deviceScaleFactor: 2,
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
      const data: Record<string, unknown> = location.search === "?paint" ? { "folio.captionStyle": {size: 150} } : {};
      const status = {
        protocolVersion, settingsRevision: "local", capabilities: ["adaptive-queue"],
        settings: { provider: "custom", customBaseUrl: "http://127.0.0.1/v1", customModel: "local-reader",
          chatgptModel: "", hasApiKey: false, targetLanguage: "zh-CN" },
        auth: { state: "signed_out", profiles: [], planEnabled: false },
      };
      if (!("chrome" in window)) Object.defineProperty(window, "chrome", { value: {} });
      if (location.search.startsWith("?shelf")) {
        Object.assign(window.chrome, {
          extension: { inIncognitoContext: false },
          tabs: { async getCurrent() { return { incognito: false }; } },
        });
      }
      Object.assign(window.chrome, {
        storage: { local: { async get() { return data; }, async set(value: object) { Object.assign(data, value); } },
          onChanged: { addListener() {} } },
        runtime: { connect() {
          let reply: (packet: ReadingReply) => void;
          let sent = 0;
          return {
            onDisconnect: {addListener() {}}, disconnect() {},
            onMessage: {addListener(fn: typeof reply) {
              reply = fn;
              queueMicrotask(() => reply({type:"ready",preferences:{revision:"fixture",target:"zh-CN",useContext:true}}));
            }},
            postMessage(request: ReadingRequest) {
              if (request.type !== "translate") return;
              const {id, blocks} = request;
              const text = location.search === "?compare" ? "在 ⟪FOLIO:1⟫ 时刻测量波幅 ⟪FOLIO:0⟫，再与上一次读数比较。"
                : request.context?.polish
                ? "船靠岸时，薄雾还没散去。远处隐约传来一声钟响。"
                : location.search === "?paint" ? "我们到达湖对岸时，天边的云已经染上粉色。" : "靠岸时雾还没散，一声钟响从远处传来。";
              const first = location.search === "?mixed" && sent++ === 0;
              queueMicrotask(() => reply(first || ["?paint", "?suggest", "?compare"].includes(location.search)
                ? { type: "result", id, translations: blocks.map(b => ({id: b.id, text})) }
                : { type:"error", id, error:{code:"INVALID_RESPONSE", message:"未译出"} }));
            },
          };
        }, async sendMessage(message: { type: string; command?: { type: string } }) {
          if (location.search === "?offline" && message.type === "host.request")
            return { ok: false, error: { code: "HOST_UNAVAILABLE", message: "本地辅助程序未连接" } };
          const responses: Record<string, unknown> = {
            "host.request": message.command?.type === "status" ? status : { ready: true },
            "page.action": { status: "idle", total: 0, completed: 0, failed: 0, message: "" },
            "reader.status": { target: "zh-CN" }, "video.action": { state: "off" },
            "site.list": location.search === "?saved" ? [{origin:"https://example.org", enabled:true, quick:true}] : [],
            "local.status": { active: false, port: 11434, model: "", access: false },
            "site.status": { supported: false, enabled: false, permission: false },
            "cache.status": location.search === "?saved"
              ? { enabled: true, entries: 3172, bytes: 512000, origins: ["https://long-publication-name.example.org", "https://example.org"] }
              : { enabled: true, entries: 0, bytes: 0, origins: [] },
          };
          return { ok: true, result: responses[message.type] ?? {} };
        } },
      });
    }, PROTOCOL_VERSION);
    const capture = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      const key = `${name}-${width}-${colorScheme}`;
      const size = await page.evaluate<ReturnType<typeof checkGeometry>>(probe);
      measurements[engine + "/" + key] = size;
      if (process.env.FOLIO_ACCESSIBILITY === "1") {
        const audit = await checkAccessibility(page);
        audits[engine + "/" + key] = audit;
        for (const { target, ratio, required } of audit.samples) {
          if (ratio !== null && ratio < required) issues.push(`${engine}/${key} contrast ${target} ${ratio.toFixed(2)}`);
        }
        for (const { id, target } of audit.violations) issues.push(`${engine}/${key} ${id} ${target}`);
      }
      if (size.issues.length || process.env.FOLIO_LAYOUT_SHOTS !== "issues")
        await page.screenshot({ path: resolve(output, key + ".png") });
      for (const issue of [...size.issues, ...errors.splice(0)]) issues.push(`${engine}/${key} ${issue}`);
    };
    if (shelfOnly) return await checkBookLayout(page, capture);
    if (width === widths[0]) await checkReadingInk(page, colorScheme);
    await page.goto("https://folio.test/popup.html");
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("#start")?.disabled);
    assert(await page.locator("#open-reader").isEnabled());
    assert(await page.locator("#captions").isDisabled());
    await capture("restricted");
    // The two labels differ in width. Both the inside edge and the middle of
    // “仅译文” must select it. Revisiting the selected side cannot toggle it off.
    const right = page.getByText("仅译文",{exact:true}).first();
    const rect = await right.boundingBox();
    assert(rect);
    const stored = () => page.evaluate(async () => {
      // Flush the write lock after the native click/change handler.
      await navigator.locks?.request("folio-display-settings", () => {});
      return (await chrome.storage.local.get("translationDisplayMode")).translationDisplayMode;
    });
    await page.touchscreen.tap(rect.x+1, rect.y+rect.height/2);
    assert.equal(await stored(),"translation-only");
    await page.touchscreen.tap(rect.x+rect.width/2, rect.y+rect.height/2);
    assert.equal(await stored(),"translation-only");
    const active = page.getByRole("radio",{name:"仅译文"});
    await active.focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await stored(),"bilingual");
    await checkChoice(page.getByRole("radio",{name:"双语"}), true);
    await page.keyboard.press("ArrowRight");
    assert.equal(await stored(),"translation-only");
    await checkChoice(active, true);
    await active.tap();
    assert.equal(await active.evaluate(el => getComputedStyle(el).outlineStyle), "none");
    assert.equal(await stored(), "translation-only");
    const sample = page.locator("#sample-type");
    const preset = page.locator("#style-choice");
    await preset.focus();
    await active.tap();
    await preset.focus();
    // WebKit on macOS needs Option+Tab to include form controls such as radios.
    await page.keyboard.press(engine === "webkit" && process.platform === "darwin" ? "Alt+Shift+Tab" : "Shift+Tab");
    await checkChoice(active, true);
    for (const style of ["plain", "underline", "background", "border"]) {
      await preset.selectOption(style);
      await page.locator(`#sample-type[data-preset="${style}"]`).waitFor();
      const singleLine = await sample.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth;
      });
      assert(singleLine, `Aa clipped or wrapped in ${style}`);
    }
    await page.goto("https://folio.test/options.html");
    await page.locator("#custom-section").waitFor();
    await capture("settings");
    await page.locator('input[name=provider][value=chatgpt]').tap();
    assert(await page.locator("#login").isVisible());
    assert(await page.locator("#chatgpt-model").isHidden());
    assert(await page.locator("#test").isHidden());
    await capture("signed-out");
    await page.locator('input[name=provider][value=custom]').tap();
    assert(await page.locator("#test").isVisible());
    await page.locator("#connection-switch").tap();
    await page.locator("#local-dialog").waitFor();
    await page.locator("#local-model").fill("local-model-with-very-long-name-".repeat(4));
    await capture("local");
    await page.locator("#local-close").tap();
    for (const key of ["appearance", "caption", "cache","reading"]) {
      await page.locator('a[href="#'+key+'-settings"]').tap();
      await page.locator("#"+key+"-settings").waitFor();
      await capture(key);
      if (key === "cache") {
        assert(await page.locator("#cache-clear-all").isHidden());
        assert(await page.locator(".sites-sheet").isHidden());
      }
      if (key === "appearance") {
        for (const group of ["#display-mode", "#font-options"]) {
          const buttons = page.locator(group + " button");
          for (const button of [buttons.last(), buttons.first()]) {
            await button.tap();
            await checkChoice(button);
          }
        }
        await page.locator(".custom-colors summary").tap();
        await capture("colors");
      }
    }
    await page.locator(".term-sample summary").tap();
    await page.locator("#term-sample").fill("What causes a cache miss?");
    await capture("match");
    await page.locator("#term-raw-toggle").tap();
    await page.locator("#glossary").fill("cache miss = 缓存未命中");
    await capture("terms");
    await page.goto("https://folio.test/options.html?saved");
    await page.locator('a[href="#cache-settings"]').tap();
    await page.locator("#cache-clear-site:enabled").waitFor();
    assert(await page.locator("#cache-clear-all").isVisible());
    assert.equal(await page.locator("#site-list .site-row").count(), 1);
    await capture("cache-saved");
    await page.goto("https://folio.test/options.html?offline");
    await page.locator("#host-help").waitFor();
    await capture("missing");
    await page.locator("#host-guide").tap();
    await page.locator("#guide-dialog").waitFor();
    await capture("guide");
    await page.goto("https://folio.test/reader.html");
    await capture("welcome");
    await page.locator("#file").setInputFiles({ name:"Extended title ".repeat(12) + ".mp4",
      mimeType:"video/mp4", buffer:Buffer.alloc(8) });
    await page.locator("#chosen-clip").waitFor();
    await capture("pair-video");
    await page.locator("#forget-clip").tap();
    await page.locator("#chosen-clip").waitFor({state:"hidden"});
    for (const [ext, raw] of [["md", markdown + "\n" + "word".repeat(80)], ["vtt", vtt]]) {
      await page.locator("#file").setInputFiles({ name: "翻译文件".repeat(10) + "." + ext,
        mimeType: "text/plain", buffer: Buffer.from(raw) });
      await page.locator(ext === "vtt" ? ".cue" : ".heading").first().waitFor();
      assert(await page.locator("#read-modes").isHidden(), "no translation view before there is a translation");
      await capture(ext);
      await page.locator("#file-menu summary").tap();
      await capture(ext + "-menu");
      await page.locator("#file-menu summary").tap();
      await page.locator("#find-open").tap();
      await page.locator("#find-text").fill(ext === "vtt" ? "ferry" : "lake");
      await capture(ext + "-find");
      await page.locator("#find-text").press("Escape");
      assert(await page.locator("#find-bar").isHidden());
      await page.locator("#translate").tap();
      await page.getByRole("button",{name:"继续",exact:true}).waitFor();
      assert(await page.locator("#file-error").isHidden());
      const rows = page.locator('[data-state="failed"]');
      assert(await rows.count() > 0);
      assert.equal(await rows.locator(".result").count(), 0);
      assert.equal(await page.locator(".retry-action,#next-failed,#failed-count,#file-progress").count(), 0);
      await capture(ext + "-original");
      if (width < 375) {
        assert(await page.locator("#filename").isVisible());
        await page.locator("#file-menu summary").tap();
        const title = page.locator("#document-name");
        assert(await title.isVisible());
        assert.equal(await title.textContent(), "翻译文件".repeat(10) + "." + ext);
        await page.locator("#file-menu summary").tap();
      }
      // Keep only the first passage translated so all controls share the smallest toolbar.
      await page.evaluate(() => history.replaceState(null, "", "?mixed"));
      await page.locator("#translate").tap();
      await page.locator('[data-state="done"]').first().waitFor();
      await page.getByRole("button",{name:"继续",exact:true}).waitFor();
      await page.evaluate(() => { scrollTo(0, 0); history.replaceState(null, "", location.pathname); });
      assert(await rows.count() > 0);
      assert(await page.locator("#file-error").isHidden());
      if (width <= 920) await page.locator("#compact-mode").selectOption("translation-only");
      else {
        await checkChoice(page.locator("#bilingual"));
        await page.locator("#source-only").tap();
        await checkChoice(page.locator("#source-only"));
        await page.locator("#translation-only").tap();
        await checkChoice(page.locator("#translation-only"));
      }
      await capture(ext + "-partial");
      assert.equal(await page.locator("#columns").isVisible(), width > 920 && ext === "md");
      if (ext === "md") await page.goto("https://folio.test/reader.html");
    }
    if ((width === 390 || width === 320) && colorScheme === "light") {
      await page.goto("https://folio.test/reader.html?paint");
      await page.locator("#file").setInputFiles({ name: "Sky.vtt", mimeType: "text/vtt",
        buffer: Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:15.000\nBy the time we made it across the lake, the sky had turned pink.\n") });
      await page.locator("#translate").tap();
      await page.locator(".cue .result").waitFor();
      // A paused WebKit player may stop after metadata unless we request a frame.
      await page.locator("video").evaluate((v:HTMLVideoElement) => { v.muted = true; v.controls = false; v.preload = "auto"; });
      await page.locator("#media-file").setInputFiles("tests/fixtures/lake.webm");
      await page.waitForFunction(() => document.querySelector("video")!.readyState >= 2).catch(async error => {
        console.error(await page.locator("video").evaluate((v:HTMLVideoElement) => ({
          state:v.readyState, network:v.networkState, duration:v.duration, source:!!v.src, error:v.error?.message,
        })), errors);
        throw error;
      });
      await page.locator("video").evaluate((v:HTMLVideoElement) => { v.currentTime = 6; });
      const folder = resolve(output, "cue-" + width);
      await mkdir(folder, {recursive:true});
      await checkCaptionPaint(page, folder);
      const video = page.locator("video");
      if (width === 320) {
        const limit = await video.evaluate((v:HTMLVideoElement) => parseFloat(v.style.getPropertyValue("--cue-ceiling")));
        assert(limit >= 11 && limit <= 17, "no size limit on a long caption at 150%");
      }
      await video.evaluate((v:HTMLVideoElement) => { v.controls = true; });
      await video.screenshot({path:resolve(folder, "with-controls.png")});
      console.log(engine, "PASS paused subtitle repaint and restoration");
    }
    for (const kind of ["md", "vtt"]) {
      await page.goto("https://folio.test/reader.html?suggest");
      const cue = kind === "vtt" ? "WEBVTT\n\n00:00:00.000 --> 00:00:08.000\n" : "";
      await page.locator("#file").setInputFiles({ name: "The harbour." + kind, mimeType: "text/plain",
        buffer: Buffer.from(cue + "The air was still misty as we pulled ashore. A bell sounded faintly in the distance." + (cue ? "" : "\n\nAnother bell sounded later.")) });
      await page.locator("#translate").tap();
      await page.locator("#download").waitFor();
      if (kind === "md") {
        if (width > 920) {
          await page.locator("#columns").tap();
          assert(await page.locator("#reading.columns").isVisible());
          await capture("split");
        } else {
          await page.locator("#compact-mode").selectOption("source-only");
          assert(await page.locator(".result").first().isHidden());
          await capture("source");
          await page.locator("#compact-mode").selectOption("bilingual");
        }
      }
      await page.locator(".edit-action").first().tap();
      await page.locator("#edit-text").fill("船靠岸的时候，雾还没有散。远处传来淡淡的钟声。");
      await page.locator("#save-edit").tap();
      await page.locator(".edit-action").first().tap();
      await page.locator("#refine-edit").tap();
      await page.locator("#adopt-edit").waitFor();
      await capture(kind + "-suggest");
      await page.locator("#adopt-edit").tap();
      await page.locator("#refine-edit").tap();
      assert.match(await page.locator("#edit-text").inputValue(), /淡淡的钟声/);
      await page.locator("#cancel-edit").tap();
      if (kind === "md") {
        if (width > 920) await page.locator("#columns").tap();
        await page.locator("#file-menu summary").tap();
        await page.locator("#term-open").tap();
        await page.locator("#term-from").fill("远处");
        await page.locator("#term-to").fill("海面上");
        await capture("replace-preview");
        await page.locator("#term-all").tap();
        await page.locator("#term-undo").waitFor();
        await capture("replace-done");
        await page.locator("#term-undo").tap();
        await page.locator("#term-close").tap();
        assert.deepEqual(await page.locator(".result").allTextContents(),
          ["船靠岸的时候，雾还没有散。远处传来淡淡的钟声。","靠岸时雾还没散，一声钟响从远处传来。"]);
      }
    }
    await checkReaderSearch(page, () => capture("long-find"));
    await checkReaderEquations(page, capture);
    await checkBookLayout(page, capture);
  } finally { await context.close(); }
}

const widths = process.env.FOLIO_LAYOUT_WIDTHS?.split(",").map(Number) ?? [320, 390, 1024, 1280, 1440];
for (const [type, executablePath] of [
  [chromium, process.env.FOLIO_BROWSER_EXECUTABLE], [webkit, process.env.FOLIO_WEBKIT_EXECUTABLE],
] as const) {
  const engine = type.name();
  if (process.env.FOLIO_LAYOUT_ENGINE && process.env.FOLIO_LAYOUT_ENGINE !== engine) continue;
  const browser = await type.launch({ headless: true, executablePath });
  browsers[engine] = browser.version();
  try {
    if (process.env.FOLIO_ACCESSIBILITY === "1") await verifyContrastProbe(browser);
    for (const width of widths) for (const scheme of ["light", "dark"] as const) {
      await examine(browser, engine, width, scheme);
      console.log(engine, scheme, width, Object.keys(measurements).length, "screens,", issues.length, "issues");
    }
  } finally { await browser.close(); }
}
assert(Object.keys(measurements).length > 0, "No layouts selected");
await writeFile(resolve(out, "results.json"), JSON.stringify({ browsers, measurements, audits, issues }, null, 2));
if (issues.length) console.log(issues.slice(0, 40).join("\n"));
assert.equal(issues.length, 0, "See test-results/layout/results.json");
console.log("PASS", Object.keys(measurements).length, "layouts with stubbed extension APIs");
