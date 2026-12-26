/** Optional public-player or local course verification. Fresh profile,
 * no login. Record only counts, timings and visible screenshots. */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import type { VideoStatus } from "../src/shared/protocol.js";
import { serveLecture } from "./lecture-sample.js";
import { localTimeline } from "../src/extension/page/caption-timeline.js";
import { transcriptTimeline } from "../src/extension/page/transcript.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";

const samples = {
  cs50: "https://folio.test/lecture",
  harvard: "https://www.youtube.com/watch?v=2WtPyqwTLKM",
  ted: "https://www.youtube.com/watch?v=iG9CE55wbtY",
  sintel: "https://www.youtube.com/watch?v=eRsGyueVLvQ",
};
const course = process.env.FOLIO_VIDEO_SAMPLE === "cs50" ? process.env.FOLIO_COURSE_DIR : undefined;
if (process.env.FOLIO_VIDEO_SAMPLE === "cs50") assert(course,"FOLIO_COURSE_DIR must contain lecture0-360p.mp4 and lecture0.srt");
const requested = process.env.FOLIO_VIDEO_SAMPLE;
const sample = course ? "cs50" : requested === "sintel" || requested === "harvard" ? requested : "ted";
const url = samples[sample];
const switchOnly = process.env.FOLIO_VIDEO_SWITCH_ONLY === "1";
// Allow a separate check of the public player with the university's own
// subtitle download. Never count it as the player's built-in track.
const sidecar = course ?? (sample === "harvard" && process.env.FOLIO_COURSE_SIDECAR === "1"
  ? process.env.FOLIO_COURSE_DIR : undefined);
assert(!switchOnly || !sidecar, "The one-switch test cannot attach a subtitle file");
const testSeconds = Number(process.env.FOLIO_VIDEO_SECONDS ?? 600);
const begin = Number(process.env.FOLIO_VIDEO_FROM ?? 0);
const until = begin + testSeconds;
assert(Number.isFinite(testSeconds) && testSeconds>0 && Number.isFinite(begin) && begin>=0);
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const out = resolve(process.env.FOLIO_VIDEO_OUTPUT ?? "test-results/live-video");
const path = (file:string)=>resolve(out,file);
await mkdir(out,{recursive:true});
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "", []);
const root = await mkdtemp(resolve(tmpdir(),"folio-video-"));
const results: Record<string,unknown> = { url, model, begin, testSeconds, switchOnly, localVideo:!!course, localCaptions:!!sidecar, calls:tap.calls };
const save = () => writeFile(path("observations.json"),JSON.stringify(results,null,2));
const tracks: { status:number; size:number }[] = [];
try {
  const ctx = await launchInstalled(root,process.env.FOLIO_TEST_DIST ?? "dist",[new URL(url).origin],"en-US");
  try {
    ctx.setDefaultTimeout(35000);
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const configured = await popup.evaluate(settings=>chrome.runtime.sendMessage({
      type:"host.request",command:{type:"settings.save",settings}
    }),{provider:"custom",chatgptModel:"",customBaseUrl:tap.url,customModel:model,targetLanguage:"zh-CN"});
    assert(configured.ok);
    const page = await ctx.newPage();
    results.tracks = tracks;
    const media: Record<string,number> = {};
    const count = (k:string) => media[k] = 1 + (media[k] ?? 0);
    results.media = media;
    page.on("requestfailed",r=>{
      if(r.url().includes("videoplayback")) count("failed");
    });
    page.on("response",async r=>{
      if(r.url().includes("videoplayback")) count(String(r.status()));
      if (new URL(r.url()).pathname === "/api/timedtext") {
        tracks.push({status:r.status(), size:await r.body().then(b=>b.length,()=>-1)});
      }
    });
    if(course) await serveLecture(page,course);
    await page.goto(url,{waitUntil:"domcontentloaded",timeout:60000});
    const v = await page.waitForSelector("video");
    const button = page.locator(".ytp-subtitles-button").first();
    await page.waitForFunction(()=> (document.querySelector("video")?.readyState ?? 0)>=2);
    results.duration = await v.evaluate(el=>{el.pause();el.muted=true;return el.duration;});
    assert(Number(results.duration) > until);
    if (course && begin > 0) {
      await v.evaluate((el,seconds)=>{el.currentTime=seconds;},begin);
      await page.waitForFunction(()=>{const el=document.querySelector("video");return el && el.readyState>=2 && !el.seeking;});
    }
    await v.hover({force:true});
    if (!switchOnly && !course && sample !== "harvard" && await button.getAttribute("aria-pressed")==="false") await button.click({force:true});
    await page.waitForTimeout(1200);
    await page.bringToFront();
    await popup.reload();
    const click = (selector:string)=>popup.locator(selector).evaluate((el:HTMLElement)=>el.click());
    const status = async ():Promise<VideoStatus> => (await popup.evaluate(()=>chrome.runtime.sendMessage({type:"video.action",action:"status"}))).result;
    const shot = async (name:string) => {
      await page.screenshot({path:path(name+".png"),timeout:5000}).catch(()=>{});
    };
    await popup.waitForFunction(()=>!document.querySelector<HTMLInputElement>("#captions")?.disabled);
    await click("#captions");
    await popup.waitForFunction(()=>document.getElementById("video-controls")?.hidden===false);
    await page.waitForTimeout(1400);
    console.log("started",await status());
    if (!switchOnly && !sidecar && (await status())?.canOpenTranscript) {
      await popup.locator("#use-transcript").waitFor();
      await click("#use-transcript");
    }
    let timeline: ReturnType<typeof transcriptTimeline>;
    if (sidecar) {
      const file = resolve(sidecar,"lecture0.srt");
      timeline = localTimeline(await readFile(file,"utf8"),"srt");
      results.times = timeline.cues.filter(c=>c.end > begin && c.start < until).map(c=>[c.start,c.end]);
      await popup.locator("#local-caption").setInputFiles(file);
    }
    const deadline = Date.now()+30_000;
    while (Date.now() < deadline && !(await status())?.cueCount) await page.waitForTimeout(350);
    const initial = await status();
    if (initial?.track === "transcript") {
      const english = await page.locator("transcript-segment-view-model span[role=text], ytd-transcript-segment-renderer .segment-text").evaluateAll(nodes =>
        nodes.length > 1 && nodes.slice(1,10).every(n=>/[A-Za-z]{3,}/.test(n.textContent ?? "")));
      assert(english,"an English transcript was not selected");
      results.english = english;
      const rows = await page.locator('ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"] :is(transcript-segment-view-model, ytd-transcript-segment-renderer)').evaluateAll(nodes=>nodes.map(n=>({
        start: (n.querySelector(".ytwTranscriptSegmentViewModelTimestamp,.segment-timestamp")?.textContent ?? "").trim()
          .split(":").reduce((s,d)=>s*60+Number(d),0),
        text: (n.querySelector('span[role="text"], .segment-text')?.textContent ?? "").trim().replace(/\s+/gu," "),
      })).filter(row=>row.text.length>0));
      results.rows = rows.length;
      timeline = transcriptTimeline(rows,Number(results.duration));
      if(timeline) results.times = timeline.cues.map(c=>[c.start,c.end]);
    }
    console.log("track",initial);
    results.start = initial;
    await page.evaluate(()=>scrollTo(0,0));
    await shot("track");
    await popup.locator(".panel").screenshot({path:path("panel.png")});
    await save();
    assert(initial?.cueCount,"no timed lines");
    const state = await page.evaluateHandle(()=>{
      const v=document.querySelector("video")!;
      const seen:{time:number;wall:number;length:number}[]=[];
      let host:ShadowRoot|undefined;
      let previous="", original="";
      const callbacks={ inspect() {
        const root=document.querySelector('[data-folio-ui="captions"]')?.shadowRoot;
        if (root && root!==host) {host=root;new MutationObserver(callbacks.inspect).observe(host,{subtree:true,childList:true,characterData:true});}
        const text=host?.querySelector(".translation")?.textContent??"";
        const source=host?.querySelector(".original")?.textContent??"";
        if (host?.host.getClientRects().length && text && (!previous || original!==source)) {
          seen.push({time:v.currentTime,wall:Date.now(),length:text.length});
        }
        previous=text;
        original=source;
      }};
      callbacks.inspect();
      new MutationObserver(callbacks.inspect).observe(document.documentElement,{childList:true});
      return seen;
    });
    const samples: unknown[] = [];
    results.samples = samples;
    const start = await v.evaluate(async (video,begin)=>{
      // Avoid a synthetic seek through the first caption once playback is ready.
      if (Math.abs(video.currentTime-begin)>.04) video.currentTime=begin;
      video.playbackRate=1;
      await video.play();
      return Date.now();
    },begin);
    let next = begin;
    let checkpoint = 0;
    let best = begin, progressed = start, lastPlayingTime = begin;
    while (Date.now()-progressed<120_000 && Date.now()-start < testSeconds*8_000+150_000) {
      const playback = await v.evaluate(video=>({
        time:video.currentTime, playing:!video.paused, ready:video.readyState,
        rate:video.playbackRate, buffered:video.buffered.length ? video.buffered.end(video.buffered.length-1) : 0,
        error:!!video.error || !!document.querySelector(".ytp-error")?.getClientRects().length,
      }));
      if(playback.time>best+.5) {best=playback.time;progressed=Date.now();}
      if (playback.error || !playback.playing) {
        results.interruption=playback;
        break;
      }
      lastPlayingTime = playback.time;
      if (playback.time >= next || Date.now()-checkpoint > 25_000) {
        const entry = { ...playback, status:await status(), requests:tap.calls.length, wall:Date.now()-start };
        samples.push(entry);
        console.log(JSON.stringify(entry));
        checkpoint=Date.now();
        next=Math.floor(playback.time/30)*30+30;
        if (playback.time >= begin + 12 && playback.time < begin + 31 || playback.time >= 290 && playback.time < 302
            || playback.time > begin + 465 && playback.time < begin + 500) await shot("minute-"+Math.round(playback.time/60));
        await save();
      }
      if (playback.time >= until) break;
      results.maxPlayed = best;
      await page.waitForTimeout(320);
    }
    // A failed player can reset currentTime to zero. Keep the raw reset
    // and the last confirmed playback position, never count this as a pass.
    const clock = await v.evaluate(el=>el.currentTime);
    const end = results.interruption ? lastPlayingTime : clock;
    results.stopClock = clock;
    results.played=end-begin;
    results.end=end;
    results.playWall=Date.now()-start;
    results.during = await status();
    results.paint = await state.jsonValue();
    await state.dispose();
    await shot("before-seek");
    if (timeline) {
      const shown = results.paint as {time:number}[];
      const eligible = timeline.cues.filter(c=>c.end > begin && c.start < end && /\p{L}/u.test(c.text));
      const latency = eligible.map(c=>{
        const first = shown.find(v=>v.time >= c.start-.03 && v.time < c.end);
        return first ? Math.round((first.time - Math.max(begin,c.start))*1000) : null;
      });
      results.display = {eligible:eligible.length, visible:latency.filter(t=>t!==null).length, latency};
    }
    if(timeline) results.inRange = timeline.cues.filter(c=>c.end > begin && c.start < end).length;
    assert(!results.interruption && Number(results.played)>=testSeconds, "playback interrupted");
    const anchors = sample === "cs50" || sample === "harvard" ? [1289,1674,4012] : sample === "ted" ? [834,972,1091] : [649,111,401];
    const testJumps = anchors.map(t=>timeline?.cues.find(c=>c.start>=t && c.end-c.start>1.8)?.start ?? t);
    const seek:unknown[] = [];
    results.seek = seek;
    for (const to of testJumps) {
      const from = await status();
      const n=tap.calls.length;
      const at=await v.evaluate((video,time)=>{
        const started=Date.now();
        const el=video as HTMLVideoElement & {folioSeek?:number};
        delete el.folioSeek;
        el.addEventListener("seeked",()=>{el.folioSeek=Date.now();},{once:true});
        video.currentTime=time+.12; return started;
      },to);
      const answer = await page.waitForFunction(({at})=>{
        const v=document.querySelector("video") as HTMLVideoElement & {folioSeek?:number};
        if(!v.folioSeek||v.seeking||v.readyState<2||Date.now()-at<10)return;
        const result=document.querySelector('[data-folio-ui="captions"]')?.shadowRoot?.querySelector(".translation");
        if(result?.getClientRects().length && result.textContent?.trim())return {ready:v.folioSeek-at,wall:Date.now(),time:v.currentTime,length:result.textContent.length};
      },{at},{timeout:20_000,polling:16}).then(h=>h.jsonValue(),()=>null);
      const correctTime = !!answer && (!timeline || timeline.at(answer.time)?.start===to);
      const row = {to, ms:answer && correctTime ? answer.wall-at : null,
        requests:tap.calls.length-n, answer, correctTime, from, after:await status()};
      seek.push(row);
      console.log("seek",to,row.ms);
      await shot("seek-"+to);
      await page.waitForTimeout(750);
    }
    await v.evaluate(el=>el.pause());
    await click("#captions");
    await page.locator('[data-folio-ui="captions"]').waitFor({state:"detached"});
    results.final = await status();
    await save();
    assert(Number(results.played)>=testSeconds);
    if (switchOnly) {
      const shown = results.paint as {time:number}[];
      assert(shown.length, "no translation displayed after enabling subtitles");
      assert.equal((results.final as VideoStatus).state, "off");
    }
  } catch(e) {
    for(const [i,p] of ctx.pages().entries()) await p.screenshot({path:path("debug-"+i+".png"),timeout:3000}).catch(()=>{});
    throw e;
  } finally { await ctx.close(); }
} finally { tap.close(); await save(); await rm(root,{recursive:true,force:true}); }
