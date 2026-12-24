/** Public technical article → temporary extension → native or direct → loopback model.
 * Timings across processes use the same machine's wall clock, not local trace clocks. */
import assert from "node:assert/strict";
import { checkArticle, streamTiming } from "./article-integrity.js";
import { availableParallelism, freemem, loadavg, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { technicalCorpus } from "./technical-corpus.js";
import { matchingTerms, normalizeGlossary } from "../src/shared/glossary.js";
import { modelTap } from "./model-tap.js";

const article = await technicalCorpus();
const edit = normalizeGlossary(process.env.FOLIO_ARTICLE_GLOSSARY ?? "");
const affected = edit ? article.passages.flatMap((p,i) => matchingTerms(edit,[p]).length ? [i] : []) : [];
if (edit) assert(affected.length > 0 && affected.length < article.passages.length && process.env.FOLIO_SKIP_CACHE !== "1");
const jumpAfter = Number(process.env.FOLIO_ARTICLE_JUMP_AFTER_MS || 0);
assert(Number.isSafeInteger(jumpAfter) && jumpAfter >= 0 && jumpAfter <= 2_147_483_647);
const navigation = process.env.FOLIO_ARTICLE_STILL === "1" ? "still" : jumpAfter ? "after-" + jumpAfter : "jump";
assert(!jumpAfter || navigation !== "still", "Choose either a timed jump or continuous reading");
const load = () => ({ load:loadavg(), freeMiB:Math.round(freemem()/1048576), cores:availableParallelism() });
const out = resolve(process.env.FOLIO_ARTICLE_OUTPUT ?? "test-results/article");
const rounds = Number(process.env.FOLIO_MODEL_ROUNDS ?? 1);
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
assert(Number.isSafeInteger(rounds) && rounds > 0);
await mkdir(out, { recursive: true });
const save = (file: string, value: unknown) => writeFile(resolve(out, file + ".json"), JSON.stringify(value, null, 2));
await save("article", article);
if (edit) await save("glossary",{edit,affected});
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", article.passages);
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const html = `<!doctype html><html lang=en><meta charset=utf-8><style>
body{max-width:720px;font:19px/1.7 system-ui;margin:28px auto;overflow-anchor:none}p{margin:16px auto}
</style><article><h1>${article.title}</h1>${article.passages.map(p=>"<p>"+escape(p)+"</p>").join("")}</article></html>`;

async function profile(variant: string, dist: string) {
  // Attach a build fingerprint to each row. A branch name alone can refer
  // to different code when the second half of a crossover runs hours later.
  const sha = createHash("sha256");
  for (const entry of ["extension/background.js","extension/content.js","extension/popup.js","host/main.cjs"]) {
    sha.update(await readFile(resolve(dist,entry)));
  }
  const build = sha.digest("hex");
  const dir = await mkdtemp(resolve(tmpdir(), "folio-article-"));
  const direct = variant === "candidate" && process.env.FOLIO_CANDIDATE_DIRECT === "1";
  const ctx = await launchInstalled(dir, dist, undefined, undefined, {skipNative:direct, grantLoopback:direct}).catch(async err => {
    await rm(dir, { recursive: true, force: true });
    throw err;
  });
  const close = async () => { await ctx.close(); await rm(dir, { recursive: true, force: true }); };
  try {
    ctx.setDefaultTimeout(30000);
    await ctx.route("https://folio.test/**", route => route.fulfill({ contentType: "text/html", body: html }));
    const page = await ctx.newPage();
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    if (direct) {
      const options = await ctx.newPage();
      await options.goto(`chrome-extension://${EXTENSION_ID}/options.html`);
      const selected = await options.evaluate(input => chrome.runtime.sendMessage(input),
        {type:"local.change", active:true, port:Number(new URL(tap.url).port), model, acquired:false});
      assert(selected.ok && selected.result.active);
      await options.close();
    }
    const configuredSlots = variant === "candidate" ? process.env.FOLIO_MODEL_PARALLELISM : process.env.FOLIO_BASE_PARALLELISM;
    const slots = Number(configuredSlots ?? 0);
    const configured = await popup.evaluate(({settings,direct}) => chrome.runtime.sendMessage({
      type:"host.request", direct, command:{type:"settings.save",settings},
    }), { direct, settings:{provider:"custom", chatgptModel:"", customBaseUrl:tap.url, customModel:model,
      targetLanguage:"zh-CN", ...(slots ? {parallelism:slots} : {})} });
    assert(configured.ok);
    let cold: string[] = [];
    async function run(round: number, repeat = 0) {
      // An edit is a separate measurement, never a normal warm cache hit.
      const change = !edit ? undefined : repeat === 2 ? "add" : repeat === 4 ? "remove" : undefined;
      const warm = repeat > 0;
      const label = `${variant}-${round}${warm ? "-cached" : ""}${repeat > 1 ? "-" + repeat : ""}`;
      if (page.url().startsWith("https:")) {
        await popup.evaluate(() => chrome.runtime.sendMessage({ type: "page.action", action: "restore" }));
      }
      if (change) {
        const update = await popup.evaluate(({settings,direct}) => chrome.runtime.sendMessage({
          type:"host.request",direct,command:{type:"settings.save",settings},
        }),{direct,settings:{provider:"custom",chatgptModel:"",customBaseUrl:tap.url,customModel:model,
          keepConnection:true,glossary:change === "add" ? edit : "",glossaryBase:change === "add" ? "" : edit}});
        assert(update.ok && update.result.settings.glossary === (change === "add" ? edit : ""));
      }
      if (!warm) assert((await popup.evaluate(() => chrome.runtime.sendMessage({ type: "cache.clear" }))).ok);
      await page.goto("https://folio.test/sqlite");
      await page.bringToFront();
      await popup.reload();
      await popup.waitForFunction(model => document.querySelector("#connection-summary")?.textContent?.includes(model), model);
      await popup.waitForFunction(() => ["翻译此页","翻译正文"].includes(document.querySelector("#start")?.textContent?.trim() ?? ""));
      const watch = await page.evaluateHandle(({ jump, jumpAfter, geometry }) => {
        const rows = [...document.querySelectorAll("article p")];
        const top = rows.filter(el => el.getBoundingClientRect().top < innerHeight).length;
        const data = { top, first: Array<number>(rows.length).fill(0), done: Array<number>(rows.length).fill(0),
          opening:[] as number[][], landing:[] as number[][],
          jump:0, tasks:[] as number[], offsets:[] as number[][], firstFrame:0, screenFrame:0, jumpFrame:0 };
        const observer = new PerformanceObserver(list => data.tasks.push(...list.getEntries().map(e => e.duration)));
        observer.observe({ type: "longtask" });
        const ids = new WeakMap(rows.map((p,i)=>[p,i]));
        const actions = { jumpOnce() {
          if (!jump || data.jump) return;
          data.jump = Date.now();
          rows[75].scrollIntoView({ block: "start", behavior: "instant" });
        } };
        if (jump && geometry) {
          // Extra layout reads for diagnosis only. Disabled during normal measurements.
          window.addEventListener("scroll", () => {
            if (!data.jump || data.offsets.length >= 8) return;
            data.offsets.push([Date.now() - data.jump,
              ...rows.slice(72,78).map(p => Math.round(p.getBoundingClientRect().top))]);
          }, { passive: true });
        }
        if (jump) setTimeout(actions.jumpOnce, jumpAfter || 15_000);
        new MutationObserver(changes => {
          const time = Date.now();
          for (const node of new Set(changes.map(c=>c.target))) {
            const p = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest("p");
            const i = p ? ids.get(p) : undefined;
            if (i === undefined || data.done[i]) continue;
            const output = rows[i].querySelector(".folio-translation");
            if (!output?.textContent?.trim()) continue;
            if (i === 0 || i === 75) {
              const series = i === 0 ? data.opening : data.landing;
              const length = Array.from(output.textContent.replace(/\s/gu,"")).length;
              if (length !== series.at(-1)?.[1]) series.push([time,length]);
            }
            if (!data.first[i]) {
              data.first[i] = time;
              if (i === 0 || i === 75) requestAnimationFrame(() => {
                if (!output.isConnected) return;
                if (i === 0) data.firstFrame = Date.now();
                else if (data.jump) data.jumpFrame = Date.now();
              });
            }
            if (!output.hasAttribute("aria-busy")) {
              data.done[i] = time;
              if (i < top && data.done.slice(0,top).every(Boolean)) {
                requestAnimationFrame(() => { data.screenFrame = Date.now(); });
              }
            }
          }
          if (jump && !jumpAfter && !data.jump && data.done.slice(0, top).every(Boolean)) actions.jumpOnce();
        }).observe(document.querySelector("article")!, { subtree: true, childList: true, attributes: true, characterData: true });
        return data;
      }, { jump: !warm && navigation !== "still", jumpAfter, geometry: process.env.FOLIO_ARTICLE_GEOMETRY === "1" });
      const before = load();
      const from = tap.calls.length;
      const at = await popup.locator("#start").evaluate((b: HTMLElement) => { const t = Date.now(); b.click(); return t; });
      let timeout = false;
      try {
        await popup.waitForFunction(() => /恢复原文|重试|检查/.test(document.querySelector("#start")?.textContent ?? ""), undefined,
          { timeout: 480_000, polling: 200 });
      } catch { timeout = true; }
      const elapsed = Date.now() - at;
      const state = await watch.jsonValue();
      await watch.dispose();
      const calls = tap.calls.slice(from);
      const texts = await page.locator("article p").evaluateAll(ps => ps.map(p=>p.querySelector(".folio-translation:not([aria-busy])")?.textContent ?? ""));
      const screen = state.done.slice(0, state.top);
      const jumpAt = calls.find(c => c.ids.includes(75) && c.received >= state.jump)?.sent;
      const elapsedAt = (t?: number, start = at) => t && start && t >= start ? t - start : null;
      if (!warm) cold = texts;
      const first = streamTiming(state.opening,at,state.done[0]);
      const jump = streamTiming(state.landing,state.jump,state.done[75]);
      const metrics = {
        variant, round, warm, build, navigation, before, after:load(), slots, direct, timeout, elapsed, aboveFold: state.top,
        completed: texts.filter(Boolean).length, requests: calls.length,
        ...(edit && {repeat, change, affected, textChanges:texts.flatMap((s,i) => s !== cold[i] ? [i] : [])}),
        http: elapsedAt(calls[0]?.sent), first: elapsedAt(state.first[0]),
        firstReadable:first.readable, firstGap:first.gap, firstDone:elapsedAt(state.done[0]),
        jumpReadable:jump.readable, jumpGap:jump.gap, jumpDone:elapsedAt(state.done[75],state.jump),
        firstScreen: screen.every(Boolean) ? elapsedAt(Math.max(...screen)) : null,
        firstFrame: elapsedAt(state.firstFrame), screenFrame:elapsedAt(state.screenFrame),
        jumpFrame:elapsedAt(state.jumpFrame, state.jump),
        jumpedAt: elapsedAt(state.jump), jumpHTTP: elapsedAt(jumpAt, state.jump), jumpText: elapsedAt(state.first[75], state.jump),
        full: texts.every(Boolean) && state.done.every(Boolean) ? elapsedAt(Math.max(...state.done)) : null,
      };
      console.log(JSON.stringify(metrics));
      await save(label, { model, version: ctx.browser()?.version(), article: article.sha256, metrics, at, state, calls, texts,
        trace: (await popup.evaluate(() => chrome.runtime.sendMessage({ type: "diagnostics.get" }))).result });
      if (round === 1 && repeat < 2) await page.screenshot({ path: resolve(out, label + ".png") });
      checkArticle(metrics);
      if (edit && variant === "candidate" && change) {
        const ids = calls.flatMap(c=>c.ids).sort((a,b)=>a-b);
        const expected = change === "add" ? affected : [];
        assert.equal(calls.length,expected.length);
        assert.deepEqual(ids,expected);
        assert(metrics.textChanges?.every(i=>expected.includes(i)));
      }
      return metrics;
    }
    return { run, close };
  } catch (error) { await close(); throw error; }
}

const profiles: Awaited<ReturnType<typeof profile>>[] = [];
try {
  if (process.env.FOLIO_TEST_BASE_DIST) profiles.push(await profile("baseline", process.env.FOLIO_TEST_BASE_DIST));
  profiles.push(await profile("candidate", process.env.FOLIO_TEST_DIST ?? "dist"));
  if (process.env.FOLIO_MODEL_REVERSE === "1") profiles.reverse();
  const rows = [];
  const crossed = process.env.FOLIO_MODEL_CROSSOVER === "1";
  for (let i = 1; i <= rounds; ++i) for (const active of (crossed && !(i%2) ? [...profiles].reverse() : profiles)) {
    const fresh = await active.run(i);
    rows.push(fresh);
    await save("results", rows);
    assert(!fresh.timeout, "Article timed out. Recorded measurements are partial.");
    const repeats = edit ? 5 : process.env.FOLIO_SKIP_CACHE === "1" ? 0 : Number(process.env.FOLIO_CACHE_ROUNDS ?? 1);
    assert(Number.isSafeInteger(repeats) && repeats >= 0);
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const cached = await active.run(i, repeat);
      rows.push(cached);
      await save("results", rows);
      assert(!cached.timeout, "Restoration timed out. Recorded measurements are partial.");
    }
  }
} finally {
  await Promise.all(profiles.map(p => p.close()));
  tap.close();
}
