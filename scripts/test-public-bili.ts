/** Anonymous player check. If the player requires sign-in, do not try to
 * obtain restricted tracks. Demonstrate a local, clearly synthetic sidecar. */
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import { launchInstalled } from "./isolated-host.js";
import { modelTap } from "./model-tap.js";
import type { VideoStatus } from "../src/shared/protocol.js";

const url = "https://www.bilibili.com/video/BV1rL4y177Xg/";
const model = process.env.FOLIO_LOCAL_MODEL ?? "default_model";
const out = resolve(process.env.FOLIO_VIDEO_OUTPUT ?? "test-results/bili");
await mkdir(out,{recursive:true});
const shot = (name:string) => resolve(out,name+".png");
const root = await mkdtemp(resolve(tmpdir(),"folio-sidecar-"));
const sample = `1
00:00:00,000 --> 00:00:03,000
Subtitle layout test. This is a local file.

2
00:00:03,000 --> 00:00:05,000
The second line follows the video.

3
00:00:05,000 --> 00:00:08,000
The test ends here.
`;
const tap = await modelTap(process.env.FOLIO_LOCAL_MODEL_URL ?? "",["Subtitle layout","second line","test ends"]);
const log:Record<string,unknown> = {url,model,requests:tap.calls,synthetic:sample};
try {
  const ctx = await launchInstalled(root,process.env.FOLIO_TEST_DIST ?? "dist",[new URL(url).origin],"zh-CN");
  try {
    ctx.setDefaultTimeout(25_000);
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
    const reply = await popup.evaluate(settings=>chrome.runtime.sendMessage({
      type:"host.request",command:{type:"settings.save",settings}
    }),{provider:"custom",chatgptModel:"",customBaseUrl:tap.url,customModel:model,targetLanguage:"zh-CN"});
    assert(reply.ok);
    const page = await ctx.newPage();
    const response = await page.goto(url,{waitUntil:"domcontentloaded",timeout:50000});
    log.code = response?.status();
    const video = page.locator(".bpx-player-container video").first();
    await video.waitFor();
    await page.waitForFunction(()=> (document.querySelector<HTMLVideoElement>(".bpx-player-container video")?.readyState ?? 0)>=2);
    log.player = await video.evaluate(async (el: HTMLVideoElement) => {
      el.muted=true;
      await el.play();
      return {duration:el.duration,width:el.videoWidth,height:el.videoHeight};
    });
    await video.hover({force:true});
    await page.waitForTimeout(1200);
    const cc = page.locator(".bpx-player-ctrl-subtitle").first();
    if (await cc.isVisible()) await cc.hover({force:true});
    await page.waitForTimeout(1200);
    log.loginRequired = await page.locator(".bpx-player-ctrl-subtitle-box").evaluateAll(controls=>controls.some(c=>c.textContent?.includes("登录可享")));
    log.panels = await page.locator(".bili-subtitle-x-subtitle-panel-text").evaluateAll(nodes=>nodes.map(n=>{
      const names=[];
      for(let p:Element|null=n;p&&p!==document.body;p=p.parentElement) names.push(p.className);
      return {names, rects:n.getClientRects().length,visible:n.checkVisibility({opacityProperty:true,visibilityProperty:true})};
    }));
    await page.screenshot({path:shot("controls")});
    await video.evaluate((el:HTMLVideoElement)=>{el.pause();el.currentTime=.25;});
    await page.mouse.move(8,8);
    await page.bringToFront();
    await popup.reload();
    const click = (selector:string)=>popup.locator(selector).evaluate((el:HTMLElement)=>el.click());
    const status = async ():Promise<VideoStatus> => (await popup.evaluate(()=>chrome.runtime.sendMessage({type:"video.action",action:"status"}))).result;
    await popup.waitForFunction(()=>!document.querySelector<HTMLInputElement>("#captions")?.disabled);
    await click("#captions");
    await popup.waitForFunction(()=>document.getElementById("video-controls")?.hidden===false);
    await page.waitForTimeout(1700);
    log.initial=await status();
    await popup.locator(".panel").screenshot({path:shot("panel")});
    console.log(JSON.stringify(log.initial),log.loginRequired,tap.calls.length);
    if (log.loginRequired) {
      const hint = page.locator('[data-folio-ui="caption-status"]');
      await hint.waitFor({state:"visible"});
      log.hint = await hint.textContent();
      assert.match(String(log.hint),/登录 B 站/);
      await page.screenshot({path:shot("login")});
      assert.equal(tap.calls.length,0,"no preview or restricted tracks");
    }
    await popup.locator("#local-caption").setInputFiles({
      name:"layout-only.srt",mimeType:"application/x-subrip",buffer:Buffer.from(sample),
    });
    const translated = page.locator('[data-folio-ui="captions"] span:last-child');
    await translated.waitFor();
    await page.waitForFunction(()=>/\p{Script=Han}/u.test(document.querySelector('[data-folio-ui="captions"]')?.shadowRoot?.querySelector("span:last-child")?.textContent ?? ""));
    await page.waitForTimeout(1200);
    log.attached=await status();
    await page.screenshot({path:shot("attached")});
    await video.evaluate((el:HTMLVideoElement)=>el.play());
    await page.waitForFunction(()=> (document.querySelector<HTMLVideoElement>(".bpx-player-container video")?.currentTime ?? 0)>=5.25);
    log.time=await video.evaluate((el:HTMLVideoElement)=>{el.pause();return el.currentTime});
    await page.waitForTimeout(350);
    await page.screenshot({path:shot("end")});
    const last = await status();
    log.after = last;
    await click("#add-caption");
    await translated.waitFor({state:"hidden"});
    log.removed = await status();
    await click("#captions");
    await page.locator('[data-folio-ui="captions"]').waitFor({state:"detached"});
    log.final = await status();
    assert.equal(last.track,"file");
    assert((last.shown ?? 0) >= 3);
    assert(tap.calls.every(c=>c.ids.length>0));
  } catch(e) {
    for(const [i,p] of ctx.pages().entries()) await p.screenshot({path:shot("debug-"+i),timeout:3000}).catch(()=>{});
    throw e;
  } finally { await ctx.close(); }
} finally {
  tap.close();
  await writeFile(resolve(out,"observations.json"),JSON.stringify(log,null,2));
  await rm(root,{recursive:true,force:true});
}
