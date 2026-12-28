import assert from "node:assert/strict";
import type { Page, Worker } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { eventually, pass, snap } from "./reading-checks.js";
import { dialogue } from "../tests/fixtures/reading.js";

type PlayerCheck = {
  web: Page;
  popup: Page;
  worker: Worker;
  calls(): Promise<string[]>;
  click(selector: string): Promise<void>;
  open(): Promise<void>;
};

export async function checkPlayer({ web, popup, worker, calls, click, open }: PlayerCheck) {
  await web.goto("https://folio.test/movie");
  await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
  await web.evaluate(async lines => {
    const video = document.querySelector("video")!;
    const track = video.addTextTrack("subtitles", "English", "en");
    for (const [i, text] of lines.entries()) track.addCue(new VTTCue(i * 3, i * 3 + 3, text));
    track.mode = "disabled";
  }, dialogue.map(pair => pair[0]));
  await open();
  const caption = web.locator('[data-folio-ui="captions"]');
  const currentCaption = async (text: string) => {
    await eventually(async () => await caption.count() === 1 && await caption.isVisible() &&
      (await caption.locator("span").last().innerText()) === text, "missing subtitle " + text);
  };
  const seek = (seconds: number) => web.evaluate(async time => {
    const video = document.querySelector("video")!;
    video.pause();
    await new Promise<void>(resolve => {
      video.addEventListener("seeked", () => resolve(), { once: true });
      video.currentTime = time;
    });
  }, seconds);
  await click("#captions");
  await currentCaption(dialogue[0][1]);
  assert.equal(await web.evaluate(() => document.querySelector("video")!.currentTime), 0);
  await web.evaluate(async () => {
    const video = document.querySelector("video")!;
    await video.play();
    await new Promise<void>(resolve => video.addEventListener("timeupdate", () => resolve(), { once: true }));
    video.pause();
  });
  assert.equal(await caption.locator("span").first().innerText(), dialogue[0][0]);
  const beforeToggle = (await calls()).length;
  await click("#translation-only");
  await eventually(async () => await caption.locator("span").first().textContent() === "", "hide Folio original");
  await currentCaption(dialogue[0][1]);
  await web.screenshot({ path: snap("captions-only") });
  await click("#bilingual");
  await eventually(async () => await caption.locator("span").first().innerText() === dialogue[0][0], "restore Folio original");
  await click("#more summary");
  await popup.locator("#video-timing").waitFor({ state: "visible" });
  assert.match(await popup.locator("#video-timing").innerText(), /^字幕首条 \d+ 毫秒$/u);
  await click("#more summary");
  assert.equal((await calls()).length, beforeToggle);
  pass("subtitles · live bilingual switch without generation, timings on demand");
  const idle = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "page.action", action: "status" }));
  assert(idle.ok && idle.result.status === "idle", "captions must not break page-only commands");
  await web.screenshot({ path: snap("captions") });
  const bar = caption.getByRole("group",{name:"字幕样式"});
  await eventually(async () => await bar.evaluate(e=>getComputedStyle(e).opacity==="0"),"captions idle");
  const showTools = async () => {
    const r = (await caption.boundingBox())!;
    await web.mouse.move(r.x+r.width/2,r.y+r.height/2);
    await eventually(async () => await bar.evaluate(e=>getComputedStyle(e).opacity==="1"),"reveal caption controls");
  };
  await showTools();
  const font = () => caption.evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
  const prior = await font();
  await bar.getByRole("button",{name:"放大字幕"}).click();
  await eventually(async () => (await font()) > prior,"size");
  await bar.getByRole("button",{name:"减小字幕"}).click();
  const slider = bar.getByRole("slider");
  const background = () => caption.locator(".translation").evaluate(e=>getComputedStyle(e).backgroundColor);
  const oldColor = await background();
  assert.equal(oldColor, "rgba(17, 15, 13, 0.8)");
  await slider.press("ArrowLeft");
  assert.equal(await slider.inputValue(),"79");
  assert.notEqual(await background(), oldColor);
  await slider.press("ArrowRight");
  await bar.getByRole("button",{name:"显示双语"}).click();
  await eventually(async () => await caption.locator("span").first().textContent()==="", "toolbar bilingual off");
  await bar.getByRole("button",{name:"显示双语"}).click();
  await eventually(async () => await caption.locator("span").first().textContent()===dialogue[0][0],"toolbar bilingual on");
  const handle = bar.locator(".handle");
  const r = (await handle.boundingBox())!;
  const startY = (await caption.boundingBox())!.y;
  await web.mouse.move(r.x+r.width/2,r.y+r.height/2);
  await web.mouse.down();
  await web.mouse.move(r.x+r.width/2,r.y+r.height/2-60,{steps:8});
  await web.mouse.up();
  await eventually(async () => (await caption.boundingBox())!.y < startY-45, "drag caption");
  await web.screenshot({path:snap("caption-controls")});
  await handle.press("Home");
  await eventually(async () => Math.abs((await caption.boundingBox())!.y-startY)<3,"reset caption");
  await handle.press("Escape");
  await eventually(async () => await bar.evaluate(e=>getComputedStyle(e).opacity==="0"),"hide tools");
  assert.equal((await calls()).length,beforeToggle);
  pass("controls · drag captions, change opacity, size and language, keyboard reset, no generation");
  const ahead = await worker.evaluate(() => nativeFixture.requests.filter(r => r.kind === "subtitle" && r.priority === "prefetch"));
  assert.equal(ahead.length, 1);
  assert.deepEqual(ahead[0].texts, dialogue.slice(1,5).map(d => d[0]));
  await web.evaluate(() => document.querySelector("video")!.requestFullscreen());
  const nativeLine = async () => web.evaluate(() =>
    (document.querySelector<HTMLTrackElement>("track[data-folio-ui]")?.track.activeCues?.[0] as VTTCue)?.text);
  await eventually(async () => await nativeLine() === dialogue[0].join("\n"), "native fullscreen captions");
  const order = (translationFirst: boolean) => worker.evaluate(async first => {
    const key = "folio.captionStyle";
    const current = (await chrome.storage.local.get(key))[key] as object;
    await chrome.storage.local.set({[key]:{...current,translationFirst:first}});
  }, translationFirst);
  await order(true);
  await eventually(async () => await nativeLine() === [...dialogue[0]].reverse().join("\n"), "reverse active fullscreen pair");
  await order(false);
  await eventually(async () => await nativeLine() === dialogue[0].join("\n"), "restore active fullscreen pair");
  assert.equal((await calls()).length, beforeToggle);
  await seek(6.2);
  await eventually(async () => await nativeLine() === dialogue[2].join("\n"), "native fullscreen seek");
  await web.screenshot({ path: snap("fullscreen") });
  await web.evaluate(() => document.exitFullscreen());
  await currentCaption(dialogue[2][1]);
  assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks.length), 1);
  assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks[0].mode), "hidden");
  pass("fullscreen video · native subtitle track, seek and automatic cleanup");
  const metrics = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "video.action", action: "status" }));
  assert(metrics.ok && metrics.result.readyOnTime >= 1);
  await web.evaluate(() => {
    const video = document.querySelector("video")!;
    const second = video.addTextTrack("subtitles", "Another track");
    second.addCue(new VTTCue(0, 18, "A quiet morning"));
    second.mode = "showing";
  });
  await currentCaption("静谧的清晨");
  assert.equal(await caption.locator("span").first().textContent(), "");
  await click("#captions");
  await caption.waitFor({ state: "detached" });
  assert.deepEqual(await web.evaluate(() => Array.from(document.querySelector("video")!.textTracks, t => t.mode)), ["disabled", "showing"]);
  pass("online video · real playback, native track, 4 upcoming lines, seek, warm hit, track change, cleanup");

  await worker.evaluate(() => nativeFixture.delay = 460);
  await web.evaluate(() => document.querySelector("video")!.textTracks[1].mode = "disabled");
  await seek(0.3);
  const previous = (await calls()).length;
  await click("#captions");
  await eventually(async () => (await calls()).length > previous, "current caption not requested");
  await seek(15.1);
  await currentCaption(dialogue[5][1]);
  assert(!(await caption.locator("span").allTextContents()).some(s => s.includes(dialogue[0][1])));
  await seek(5);
  await click("#captions");
  await delay(500);
  assert.equal(await caption.count(), 0);
  assert.equal(await web.evaluate(() => document.querySelector("video")!.textTracks[0].mode), "disabled");
  pass("video · slow late replies rejected on seek and stop, restored track state");

  // Freeze only the forecast's final response. Real playback must adopt
  // the draft, and no additional request should be made for the second cue.
  await worker.evaluate(() => { nativeFixture.delay = 20; nativeFixture.holdForecast = true; });
  await web.reload();
  await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
  await web.evaluate(([one, two]) => {
    const video = document.querySelector("video")!;
    const track = video.addTextTrack("subtitles", "Preview", "en");
    track.addCue(new VTTCue(0, 0.5, one));
    track.addCue(new VTTCue(0.5, 3.5, two));
  }, dialogue.slice(0, 2).map(row => row[0]));
  await open();
  const beforeAdvance = (await calls()).length;
  await click("#captions");
  await currentCaption(dialogue[0][1]);
  await web.evaluate(() => document.querySelector("video")!.play());
  await currentCaption(dialogue[1][1].slice(0, 2));
  await web.evaluate(() => document.querySelector("video")!.pause());
  await worker.evaluate(() => { nativeFixture.releaseForecast(); nativeFixture.holdForecast = false; });
  await currentCaption(dialogue[1][1]);
  assert.deepEqual((await calls()).slice(beforeAdvance).sort(), dialogue.slice(0, 2).map(row => row[0]).sort());
  await click("#captions");
  await caption.waitFor({ state: "detached" });
  pass("playback · adopt a live draft, complete without resending, then discard on stop");

  await web.reload();
  await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
  await web.evaluate(() => {
    const track = document.querySelector("video")!.addTextTrack("subtitles", "Reruns", "en");
    track.addCue(new VTTCue(0, 1, "We rowed to shore."));
    track.addCue(new VTTCue(1, 3, "Bank"));
    track.addCue(new VTTCue(12.5, 14, "I need to withdraw cash."));
    track.addCue(new VTTCue(14, 16, "Bank"));
  });
  await open();
  await worker.evaluate(() => nativeFixture.dictionary.Bank = "河岸");
  const beforeHomonym = (await calls()).length;
  await click("#captions");
  await seek(1.5);
  await currentCaption("河岸");
  await worker.evaluate(() => nativeFixture.dictionary.Bank = "银行");
  await seek(14.8);
  await currentCaption("银行");
  const beforeReplay = (await calls()).slice(beforeHomonym).filter(c => c === "Bank").length;
  await seek(1.5);
  await currentCaption("河岸");
  assert.equal((await calls()).slice(beforeHomonym).filter(c => c === "Bank").length, beforeReplay);
  const contexts = await worker.evaluate(() => nativeFixture.requests.filter(r => r.texts.includes("Bank")).map(r => r.preceding?.at(-1)));
  assert(contexts.includes("We rowed to shore.") && contexts.includes("I need to withdraw cash."));
  await click("#captions");
  await caption.waitFor({ state: "detached" });
  pass("native cues · a repeated word keeps its own context and translation on seek and replay");

  await web.reload();
  await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
  await open();
  await click("#captions");
  await popup.waitForFunction(() => document.querySelector("#video-info")?.textContent?.includes("打开字幕"));
  const hint = web.locator('[data-folio-ui="caption-status"]');
  await hint.waitFor({state:"visible"});
  assert.match(await hint.innerText(), /SRT/);
  const external = "1\n00:00:00,000 --> 00:00:02,000\n" + dialogue[0][0]
    + "\n\n2\n00:00:03,000 --> 00:00:05,000\n" + dialogue[1][0] + "\n";
  await worker.evaluate(() => { nativeFixture.mode = "error:INVALID_RESPONSE"; });
  await popup.locator("#local-caption").setInputFiles({
    name:"private-file-name.srt",mimeType:"application/x-subrip",buffer:Buffer.from(external),
  });
  await eventually(async () => popup.evaluate(async () => {
    const status = await chrome.runtime.sendMessage({type:"video.action",action:"status"});
    return status.result?.missed > 0;
  }), "invalid cue exhausted its budget");
  assert.doesNotMatch(await popup.locator("#video-info").textContent() ?? "", /原文|失败|重试|跳过/);
  assert.equal(await caption.locator("span").first().innerText(),dialogue[0][0]);
  assert.equal(await caption.locator("span").last().textContent(),"");
  await worker.evaluate(() => { nativeFixture.mode = "ok"; });
  assert.equal(await popup.locator("#add-caption").textContent(),"移除字幕");
  assert.equal(await hint.count(), 0);
  await seek(3.2);
  await currentCaption(dialogue[1][1]);
  pass("video · one malformed cue keeps its original and the next still translates");
  await seek(.2);
  await currentCaption(dialogue[0][1]);
  const beforeAway = (await calls()).length;
  await web.evaluate(() => {
    document.body.style.height = "300vh";
    scrollTo(0, innerHeight * 2);
  });
  await popup.waitForFunction(() => document.querySelector("#video-info")?.textContent === "切回视频后继续");
  await caption.waitFor({state:"hidden"});
  await web.evaluate(() => { scrollTo(0,0); document.body.style.height = ""; });
  await currentCaption(dialogue[0][1]);
  assert.equal((await calls()).length, beforeAway);
  pass("video · scrolling away and back retains the same file without resending");
  assert(!(await calls()).some(text=>text.includes("private-file-name")||text.includes("-->")));
  await click("#add-caption");
  await popup.waitForFunction(() => document.querySelector("#video-info")?.textContent?.includes("打开字幕"));
  await caption.waitFor({state:"hidden"});
  await web.evaluate(() => {
    const menu = document.createElement("div");
    menu.className = "bpx-player-ctrl-subtitle";
    menu.innerHTML = '<div class="bili-subtitle-x-subtitle-panel-text">Preview should never leave this page</div>';
    document.querySelector(".html5-video-player")!.append(menu);
  });
  pass("web sidecar · load SRT into active player, seek, leave the filename local, detach");
  await web.evaluate(([original]) => {
    const outer = document.createElement("div");
    outer.className = "caption-window";
    outer.innerHTML = '<span class="ytp-caption-segment"></span>';
    document.querySelector(".html5-video-player")!.append(outer);
    const span = outer.firstElementChild!;
    span.textContent = "incomplete-live-word";
    setTimeout(() => span.textContent = original, 20);
  }, dialogue[0]);
  await currentCaption(dialogue[0][1]);
  assert(!(await calls()).includes("incomplete-live-word"));
  assert(!(await calls()).some(line=>line.includes("Preview should never leave this page")));
  await web.screenshot({ path: snap("visible-captions") });
  await web.evaluate(text => {
    document.querySelector(".html5-video-player")!.className = "bpx-player-container";
    document.querySelector(".caption-window")!.className = "bpx-player-subtitle-wrap";
    const node = document.querySelector(".ytp-caption-segment")!;
    node.className = "bpx-player-subtitle-panel-text";
    node.textContent = text;
  }, dialogue[1][0]);
  await currentCaption(dialogue[1][1]);
  await web.evaluate(() => {
    const player = document.querySelector(".bpx-player-container")!;
    player.className = "html5-video-player";
    const error = document.createElement("div");
    error.className = "ytp-error";
    error.textContent = "Playback failed";
    player.append(error);
  });
  await caption.waitFor({state:"hidden"});
  await web.locator(".ytp-error").evaluate(node=>node.remove());
  await currentCaption(dialogue[1][1]);
  pass("video · no overlays during player failure, automatically recover after playback resumes");
  const sameLanguage = "这是一段已经完成翻译的中文文章。";
  const beforeChinese = (await calls()).length;
  await web.locator(".bpx-player-subtitle-panel-text").evaluate((el, text) => el.textContent = text, sameLanguage);
  await popup.waitForFunction(() => document.querySelector("#video-info")?.textContent?.includes("已是"));
  await caption.waitFor({ state: "hidden" });
  assert.equal((await calls()).length, beforeChinese);
  for (const [index, [container, wrapper, selector]] of [
    ["video-js", "vjs-text-track-display", "vjs-text-track-cue"],
    ["plyr", "plyr__captions", "plyr__caption"],
    ["dplayer", "dplayer-subtitle", ""],
  ].entries()) {
    const [source, translated] = dialogue[index + 2];
    await web.evaluate(({ container, wrapper, selector, source }) => {
      const player = document.querySelector("video")!.parentElement!;
      player.className = container;
      const box = player.lastElementChild!;
      box.className = wrapper;
      const p = document.createElement("p");
      p.className = selector;
      p.textContent = source;
      const hidden = p.cloneNode() as HTMLElement;
      hidden.textContent = "hidden subtitle";
      hidden.style.opacity = "0";
      box.replaceChildren(p, hidden);
    }, { container, wrapper, selector, source });
    await currentCaption(translated);
  }
  assert(!(await calls()).some(text => text.includes("hidden subtitle")));
  pass("player layouts · Video.js, Plyr and DPlayer DOM fixtures, hidden text and target language");
  await web.evaluate(() => history.pushState(null, "", "/different"));
  await caption.waitFor({ state: "detached" });
  pass("player layouts · missing track, YouTube and Bilibili DOM fixtures, interim words, SPA navigation");

  // Fully intercepted watch page, no YouTube network or user profile.
  const watch = async (occupied = false, rail = false, ignoreFirst = false, prepare?: () => Promise<void>) => {
    await web.goto("https://www.youtube.com/watch?v=fixture");
    await web.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
    await web.evaluate(({occupied, first, rail, ignoreFirst}) => {
      const watch = document.createElement("ytd-watch-flexy");
      watch.setAttribute("video-id", "fixture");
      const player = document.querySelector(".html5-video-player")!;
      document.body.prepend(watch);
      watch.append(player);
      const metadata = document.createElement("ytd-watch-metadata");
      metadata.innerHTML = `<div id="description-inline-expander"><button id="expand">More</button>
          <ytd-video-description-transcript-section-renderer hidden><button id="view">Transcript</button>
          </ytd-video-description-transcript-section-renderer></div>`;
      watch.append(metadata);
      const button = metadata.querySelector<HTMLButtonElement>("#view")!;
      metadata.querySelector<HTMLButtonElement>("#expand")!.onclick = () => { button.parentElement!.hidden = false; };
      if (rail) {
        const menu = document.createElement("div");
        menu.id = "fixed-side-menu";
        menu.innerHTML = '<yt-side-rail-view-model><button id="different">Comments</button><button aria-label="Description, keyboard shortcut" id="rail">Description</button></yt-side-rail-view-model>';
        const details = document.createElement("ytd-engagement-panel-section-list-renderer");
        details.setAttribute("target-id","engagement-panel-structured-description");
        details.append(button.parentElement!);
        details.hidden = true;
        watch.append(menu,details);
        metadata.remove();
        menu.querySelector<HTMLButtonElement>("#different")!.onclick = () => { throw Error("wrong side action"); };
        menu.querySelector<HTMLButtonElement>("#rail")!.onclick = () => {
          if (!details.hidden) throw Error("toggled twice");
          details.hidden = false;
          details.setAttribute("visibility","ENGAGEMENT_PANEL_VISIBILITY_EXPANDED");
          setTimeout(() => {button.parentElement!.hidden = false;},300);
        };
      }
      const panel = document.createElement("ytd-engagement-panel-section-list-renderer");
      panel.setAttribute("visibility","ENGAGEMENT_PANEL_VISIBILITY_EXPANDED");
      if (occupied) { panel.textContent = "Chapter list"; watch.append(panel); }
      button.onclick = () => {
        button.dataset.clicks = String(Number(button.dataset.clicks ?? 0) + 1);
        if (ignoreFirst && button.dataset.clicks === "1") return;
        panel.innerHTML = '<ytd-transcript-segment-renderer><b class="segment-timestamp">0:03</b><span class="segment-text"></span></ytd-transcript-segment-renderer>';
        panel.querySelector(".segment-text")!.textContent = first;
        watch.append(panel);
      };
    }, {occupied, first:dialogue[0][0], rail, ignoreFirst});
    await prepare?.();
    await open();
    await click("#captions");
  };
  const asset = "https://www.youtube.com/api/timedtext?v=fixture&lang=en&fmt=json3";
  await web.route(asset, route => route.fulfill({json:{events: [
    {tStartMs:0,dDurationMs:3000,segs:[{utf8:dialogue[1][0]}]},
    {tStartMs:3000,dDurationMs:3000,segs:[{utf8:dialogue[2][0]}]},
  ]}}));
  const beforeLoad = (await calls()).length;
  await watch(false, false, false, async () => {
    await web.evaluate(async url => {
      const video = document.querySelector("video")!;
      video.removeAttribute("src");
      video.load();
      const cc = document.createElement("button");
      cc.className = "ytp-subtitles-button";
      cc.ariaPressed = "true";
      video.after(cc);
      await (await fetch(url)).text();
    }, asset);
  });
  await eventually(async () => (await popup.evaluate(async () =>
    (await chrome.runtime.sendMessage({type:"video.action",action:"status"})).result.track)) === "youtube", "track before metadata");
  await delay(500);
  assert.equal((await calls()).length,beforeLoad,"never translate a provisional time-zero caption");
  assert(!await caption.isVisible());
  await web.evaluate(() => {
    const video = document.querySelector("video")!;
    video.addEventListener("loadedmetadata", () => { video.currentTime = 3.4; }, {once:true});
    video.src = "/lake.webm";
  });
  await currentCaption(dialogue[2][1]);
  assert(!(await calls()).slice(beforeLoad).includes(dialogue[1][0]));
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),null);
  pass("watch fixture · wait for first playable frame on a time link");
  // The player sometimes keeps showing English well past the timed boundary.
  // The overlay must neither go blank nor submit the same words as a live cue.
  await seek(2.3);
  await currentCaption(dialogue[1][1]);
  const countBeforeSwap = (await calls()).length;
  await web.evaluate(text => {
    const line = document.createElement("span");
    line.className = "ytp-caption-segment";
    line.textContent = text;
    document.querySelector("video")!.after(line);
  }, dialogue[1][0]);
  await eventually(async () => !await caption.locator(".original").innerText(), "native original should replace ours");
  await caption.locator(".translation").evaluate(node => {
    const expected = node.textContent;
    const observer = new MutationObserver(() => {
      if (node.textContent !== expected) node.setAttribute("data-changed","true");
    });
    observer.observe(node, { childList: true, characterData: true, subtree: true });
  });
  await web.evaluate(() => document.querySelector("video")!.play());
  await web.waitForFunction(() => document.querySelector("video")!.currentTime > 3.45);
  await web.evaluate(() => document.querySelector("video")!.pause());
  await delay(120);
  assert.equal(await caption.locator(".translation").getAttribute("data-changed"),null,"Chinese blinked while native words were unchanged");
  assert.equal((await calls()).length,countBeforeSwap,"late DOM must not trigger live translation");
  await web.locator(".ytp-caption-segment").evaluate((n,text) => n.textContent = text,dialogue[2][0]);
  await currentCaption(dialogue[2][1]);
  await web.locator(".ytp-caption-segment").evaluate(n => n.remove());
  await eventually(async () => (await caption.locator(".original").innerText()) === dialogue[2][0], "restore original with the same translation");
  await currentCaption(dialogue[2][1]);
  pass("watch fixture · late native words keep their warmed translation across cue boundaries");
  await web.locator(".ytp-subtitles-button").evaluate(button => button.ariaPressed = "false");
  await currentCaption(dialogue[0][1]);
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),"1");
  await click("#captions");
  await web.unroute(asset);
  pass("watch fixture · fall back to transcript when site CC is turned off during playback");

  const beforeTargetTrack = (await calls()).length;
  await watch(false, false, false, async () => {
    await web.evaluate(text => {
      const line = document.createElement("span");
      line.className = "ytp-caption-segment";
      line.textContent = text;
      document.querySelector("video")!.after(line);
    }, sameLanguage);
  });
  await hint.waitFor({ state:"visible" });
  assert.match(await hint.innerText(), /原声语言/);
  await delay(1050);
  assert(await hint.isVisible(), "the next player tick must not clear the explanation");
  assert.equal((await calls()).length,beforeTargetTrack);
  await web.locator(".ytp-caption-segment").evaluate((el,text) => el.textContent = text,dialogue[1][0]);
  await currentCaption(dialogue[1][1]);
  assert.equal(await hint.count(),0);
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),null);
  await click("#captions");
  pass("watch fixture · a matching site language explains how to switch, English resumes without an extra click");

  const beforeMenu = (await calls()).length;
  const chinese = asset.replace("lang=en","lang=zh-Hans");
  await web.route(chinese, route => route.fulfill({json:{events:[
    {tStartMs:0,dDurationMs:3000,segs:[{utf8:"Sam"}]},
    {tStartMs:3000,dDurationMs:3000,segs:[{utf8:dialogue[2][0]}]},
  ]}}));
  const withLanguageMenu = async () => {
    await web.evaluate(async url => {
      const player = document.querySelector(".html5-video-player")!;
      player.insertAdjacentHTML("beforeend", `
        <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
        <button class="ytp-settings-button" aria-expanded="false">Settings</button>
        <div hidden class="ytp-settings-menu">
          <button class="ytp-menuitem" role="menuitem" id="other"><span class="ytp-menuitem-label">播放速度</span></button>
          <button class="ytp-menuitem" role="menuitem" id="cc"><span class="ytp-menuitem-label">字幕</span></button>
          <button role="menuitemradio" hidden id="english">英语</button>
        </div>`);
      const settings = player.querySelector<HTMLButtonElement>(".ytp-settings-button")!;
      const menu = player.querySelector<HTMLElement>(".ytp-settings-menu")!;
      settings.onclick = () => {
        menu.hidden = !menu.hidden;
        settings.ariaExpanded = String(!menu.hidden);
      };
      player.querySelector<HTMLElement>("#other")!.onclick = () => { throw Error("unrelated menu selected"); };
      const en = player.querySelector<HTMLButtonElement>("#english")!;
      player.querySelector<HTMLElement>("#cc")!.onclick = () => { en.hidden = false; };
      en.onclick = () => { settings.click(); void fetch(url.replace("lang=zh-Hans", "lang=en")); };
      await (await fetch(url)).text();
    }, chinese);
  };
  await watch(false, false, false, withLanguageMenu);
  const choose = hint.getByRole("button",{name:"选原文"});
  await choose.waitFor({state:"visible"});
  await popup.locator("#caption-source").waitFor({state:"visible"});
  await choose.evaluate((button:HTMLButtonElement) => button.click());
  assert.equal(await web.locator(".ytp-settings-button").getAttribute("aria-expanded"), "false");
  await choose.click();
  await web.locator("#english").waitFor({state:"visible"});
  assert.equal((await calls()).length,beforeMenu,"names on the selected target track are not translated");
  assert.equal(await web.locator(".ytp-subtitles-button").getAttribute("aria-pressed"), "true");
  await web.route(asset,route => route.fulfill({json:{events:[
    {tStartMs:0,dDurationMs:3000,segs:[{utf8:dialogue[1][0]}]},
  ]}}));
  await web.locator("#english").click();
  await currentCaption(dialogue[1][1]);
  await popup.locator("#caption-source").waitFor({state:"hidden"});
  const callsOnEnglish = (await calls()).length;
  // The player can reuse its exact timed-text URL when changing languages.
  // Deliver the preceding selection after the user already switched back.
  const slower = asset.replace("lang=en","lang=de");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let lateReads = 0;
  await web.route(slower, async route => {
    lateReads++;
    await held;
    await route.fulfill({json:{events:[
      {tStartMs:0,dDurationMs:3000,segs:[{utf8:dialogue[2][0]}]},
    ]}});
  });
  const initiated = web.waitForRequest(slower);
  await web.evaluate(url => { void fetch(url).then(r => r.text()); },slower);
  await initiated;
  try {
    await web.evaluate(async url => { await (await fetch(url)).text(); },chinese);
    await choose.waitFor({state:"visible"});
  } finally { release(); }
  await web.waitForFunction(url => performance.getEntriesByName(url).length>0,slower);
  await web.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(lateReads,1,"do not fetch an obsolete track again");
  assert.equal(await caption.locator(".original").innerText(),"Sam");
  await choose.click();
  await web.locator("#english").click();
  await currentCaption(dialogue[1][1]);
  await popup.locator("#caption-source").waitFor({state:"hidden"});
  assert.equal((await calls()).length,callsOnEnglish,"switching back must reuse the completed English line");
  await web.unroute(slower);
  pass("watch fixture · return to a previously selected track, ignore an obsolete response");
  await click("#captions");
  await web.unroute(chinese);
  pass("watch fixture · user opens YouTube's language picker, no implicit preference change or target-track translation");

  // A minimal watch player can report CC as pressed, but return a zero-byte
  // track and offer no transcript at all. Let the viewer pick a usable one.
  const beforeEmpty = (await calls()).length;
  await web.route(chinese, route => route.fulfill({body:"",contentType:"application/json"}));
  const playerOnly = async () => {
    await web.locator("ytd-watch-metadata").evaluate(el => el.remove());
    await withLanguageMenu();
  };
  await watch(false, false, false, playerOnly);
  await hint.waitFor({state:"visible"});
  assert.doesNotMatch(await hint.innerText(), /打开播放器字幕/);
  await popup.locator("#caption-source").waitFor({state:"visible"});
  await choose.click();
  assert.equal((await calls()).length,beforeEmpty);
  assert.equal(await web.locator(".ytp-subtitles-button").getAttribute("aria-pressed"),"true");
  await web.locator("#english").click();
  await currentCaption(dialogue[1][1]);
  await hint.waitFor({state:"hidden"});
  // A newly chosen empty language needs a fresh warning, even after a
  // successful earlier translation. No unseen cue should be submitted.
  const beforeReturn = (await calls()).length;
  await web.evaluate(async url => { await (await fetch(url)).text(); },chinese);
  await eventually(async () => !!await hint.count() && /未读到中文字幕/.test(await hint.textContent() ?? ""), "empty language after a successful selection");
  assert(!await caption.isVisible());
  assert.equal((await calls()).length,beforeReturn);
  await choose.click();
  await web.locator("#english").click();
  await currentCaption(dialogue[1][1]);
  await hint.waitFor({state:"hidden"});
  assert.equal((await calls()).length,beforeReturn,"switching past an empty language keeps the original result");
  await click("#captions");
  await web.unroute(asset);
  pass("watch fixture · CC already on with empty subtitles and no public transcript, change language and continue");

  const beforeBothEmpty = (await calls()).length;
  await web.route(asset,route => route.fulfill({body:"",contentType:"application/json"}));
  await watch(false, false, false, playerOnly);
  await choose.waitFor({state:"visible"});
  assert.match(await hint.innerText(),/未读到中文字幕/);
  await choose.click();
  await web.locator("#english").click();
  await eventually(async () => /未读到英语字幕.*SRT/.test(await hint.textContent() ?? ""), "explain second empty selection");
  assert.equal((await calls()).length,beforeBothEmpty);
  await web.evaluate(text => {
    const line = document.createElement("span");
    line.className = "ytp-caption-segment";
    line.textContent = text;
    document.querySelector("video")!.after(line);
  },dialogue[0][0]);
  await currentCaption(dialogue[0][1]);
  await hint.waitFor({state:"hidden"});
  await web.locator(".ytp-caption-segment").evaluate(el => el.remove());
  await caption.waitFor({state:"hidden"});
  await delay(900); // Include a regular inspection while the speaker is silent.
  assert(!await hint.isVisible(),"no empty-language warning between live lines");
  await click("#captions");
  await web.unroute(chinese);
  await web.unroute(asset);
  pass("watch fixture · two empty selections use no model quota, late native captions recover");

  // The player may deliver an empty CC response while the public transcript
  // remains readable. This language picker belongs to the panel, not CC.
  await web.route(asset,route => route.fulfill({body:"",contentType:"application/json"}));
  await watch(false, false, false, async () => {
    await web.evaluate(({zh,en}) => {
      const watch = document.querySelector("ytd-watch-flexy")!;
      watch.insertAdjacentHTML("beforeend", `
        <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
        <ytd-engagement-panel-section-list-renderer visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED">
          <button id="settings" aria-label="转写设置">More</button>
          <ytd-transcript-segment-renderer>
            <b class="segment-timestamp">0:00</b><span class="segment-text"></span>
          </ytd-transcript-segment-renderer>
        </ytd-engagement-panel-section-list-renderer>`);
      document.querySelector("video")!.after(watch.querySelector(".ytp-subtitles-button")!);
      const text = watch.querySelector<HTMLElement>(".segment-text")!;
      text.textContent = zh;
      watch.querySelector<HTMLElement>("#settings")!.onclick = () => {
        document.body.insertAdjacentHTML("beforeend", `
          <yt-transcript-settings-view-model>
            <yt-list-item-view-model><span class="ytListItemViewModelTitle">语言</span></yt-list-item-view-model>
            <button hidden id="language">英语</button>
          </yt-transcript-settings-view-model>`);
        const english = document.querySelector<HTMLButtonElement>("#language")!;
        document.querySelector<HTMLElement>(".ytListItemViewModelTitle")!.onclick = () => { english.hidden = false; };
        english.onclick = () => { text.textContent = en; };
      };
    },{zh:sameLanguage,en:dialogue[0][0]});
  });
  await choose.click();
  await web.locator("#language").waitFor({state:"visible"});
  assert.equal(await web.locator(".segment-text").innerText(),sameLanguage);
  await web.evaluate(async url => { await (await fetch(url)).text(); },asset);
  await eventually(async()=> (await hint.textContent())?.includes("仍显示中文文稿") === true, "explain missing CC");
  await web.locator("#language").click();
  await currentCaption(dialogue[0][1]);
  await hint.waitFor({state:"hidden"});
  await click("#captions");
  await web.unroute(asset);
  pass("watch fixture · empty selected captions keep the transcript, user switches its language without restarting");

  await watch(false, false, false, async () => {
    await worker.evaluate(() => { nativeFixture.holdPage = true; });
    await web.evaluate(text => {
      const line = document.createElement("span");
      line.className = "ytp-caption-segment";
      line.textContent = text;
      document.querySelector("video")!.after(line);
    },dialogue[2][0]);
  });
  await eventually(() => worker.evaluate(() => !!nativeFixture.pendingPage.length), "an in-flight caption request");
  await worker.evaluate(() => {
    nativeFixture.holdPage = false;
    nativeFixture.disconnect();
  });
  await currentCaption(dialogue[2][1]);
  assert.doesNotMatch(await popup.locator("#video-info").textContent() ?? "", /失败|重试|跳过/);
  const dropped = (await calls()).length;
  await delay(1000);
  assert.equal((await calls()).length,dropped);
  await web.locator(".ytp-caption-segment").evaluate((el,text) => el.textContent = text,dialogue[3][0]);
  await currentCaption(dialogue[3][1]);
  await worker.evaluate(() => nativeFixture.pendingPage.splice(0).forEach(send=>send()));
  await delay(120);
  await currentCaption(dialogue[3][1]);
  assert.equal((await calls()).length,dropped+1);
  await click("#captions");
  pass("watch fixture · automatic reconnect on the current cue, next cue resumes, late reply ignored");

  await watch();
  await hint.waitFor({state:"visible"});
  assert.match(await hint.innerText(), /0:03/);
  await seek(3.3);
  await currentCaption(dialogue[0][1]);
  assert.equal(await hint.count(), 0);
  await web.evaluate(text => {
    history.replaceState(null,"","?v=fixture&t=6&list=sample");
    const line = document.querySelector("ytd-transcript-segment-renderer")!;
    const next = line.cloneNode(true) as Element;
    next.querySelector(".segment-timestamp")!.textContent = "0:06";
    next.querySelector(".segment-text")!.textContent = text;
    line.after(next);
  },dialogue[1][0]);
  await seek(6.3);
  await currentCaption(dialogue[1][1]);
  await web.locator("ytd-engagement-panel-section-list-renderer").evaluate(e=>e.remove());
  await seek(3.2);
  await currentCaption(dialogue[0][1]);
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),"1");
  await web.evaluate(() => history.pushState(null,"","?v=different"));
  await caption.waitFor({state:"detached"});
  pass("watch fixture · one switch, collapsed transcript, late rows, time links, panel closed and video changed");
  await watch(true);
  await popup.locator("#use-transcript").waitFor({state:"visible"});
  await hint.waitFor({state:"visible"});
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),null);
  await click("#use-transcript");
  await seek(3.3);
  await currentCaption(dialogue[0][1]);
  await click("#captions");
  await caption.waitFor({state:"detached"});
  assert.equal(await hint.count(),0);
  pass("watch fixture · respect an occupied panel, manual selection and cleanup");
  await watch(false, false, true);
  await hint.waitFor({state:"visible",timeout:10000});
  await seek(3.3);
  await currentCaption(dialogue[0][1]);
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),"2");
  await click("#captions");
  pass("watch fixture · retry a no-op transcript click once");
  await watch(false, true);
  await hint.waitFor({state:"visible"});
  await seek(3.3);
  await currentCaption(dialogue[0][1]);
  assert.equal(await web.locator("#view").getAttribute("data-clicks"),"1");
  pass("watch fixture · delayed side-rail description and a single transcript click");
  const recovery = web.locator('[data-folio-ui="caption-recovery"]');
  await web.evaluate(text => {
    const line = document.querySelector("ytd-transcript-segment-renderer")!;
    const next = line.cloneNode(true) as Element;
    next.querySelector(".segment-timestamp")!.textContent = "0:16";
    next.querySelector(".segment-text")!.textContent = text;
    line.after(next);
  },dialogue[1][0]);
  await eventually(async()=> (await popup.evaluate(async()=> (await chrome.runtime.sendMessage({type:"video.action",action:"status"})).result.cueCount))===2, "delayed second cue");
  await currentCaption(dialogue[0][1]);
  await web.evaluate(() => {
    const error = document.createElement("div");
    error.className = "ytp-error";
    error.textContent = "Playback failed";
    document.querySelector(".html5-video-player")!.append(error);
    document.querySelector("video")!.currentTime = 0;
  });
  const retry = recovery.getByRole("button",{name:"从 0:03 重试"});
  await retry.waitFor({state:"visible"});
  const requests = (await calls()).length;
  await retry.evaluate(b=>(b as HTMLElement).click());
  await delay(950);
  assert.equal(web.url(),"https://www.youtube.com/watch?v=fixture");
  assert.equal((await calls()).length,requests);
  await recovery.getByText("接着读字幕").click();
  await recovery.getByText(dialogue[0][1],{exact:true}).waitFor();
  await recovery.getByText("下一句").click();
  await recovery.getByText(dialogue[1][1],{exact:true}).waitFor();
  await recovery.getByText("上一句").click();
  await recovery.getByText(dialogue[0][1],{exact:true}).waitFor();
  assert.equal((await calls()).length,requests+1);
  await recovery.getByText("收起").click();
  pass("watch fixture · keep last timestamp, no automatic navigation, read on demand, ignore untrusted clicks");
  await retry.click();
  await web.waitForURL("https://www.youtube.com/watch?v=fixture&t=3s");
  await web.waitForFunction(()=>document.querySelector("video")!.readyState>=2);
  await web.evaluate(text => {
    const node = document.createElement("div");
    node.className = "ytp-caption-segment";
    node.textContent = text;
    document.querySelector(".html5-video-player")!.append(node);
  },dialogue[2][0]);
  await currentCaption(dialogue[2][1]);
  assert.equal(await recovery.count(),0);
  await web.reload();
  await delay(1100);
  assert.equal(await popup.evaluate(async()=> (await chrome.runtime.sendMessage({type:"video.action",action:"status"})).result.state),"off");
  pass("watch fixture · retry restores subtitles exactly once on the timestamped watch page");
}
