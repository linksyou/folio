import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright";
import { fits, pass } from "./reading-checks.js";

export async function checkOpenMedia(reader: Page, calls: () => Promise<string[]>) {
  const n = (await calls()).length;
  const clip = { name:"The lake.webm", mimeType:"video/webm", buffer:await readFile("tests/fixtures/lake.webm") };
  const cue = { name:"Words.vtt", mimeType:"text/vtt", buffer:Buffer.from(
    "WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nMeet me at sunrise.\n") };
  const files = reader.locator("#file");
  const attached = () => reader.waitForFunction(() => {
    const video = document.querySelector("video")!;
    return video.readyState > 1 && video.paused && video.currentTime === 0 && !video.seeking
      && video.textTracks[0]?.activeCues?.length === 1 && video.textTracks[0].cues?.length === 1
      && document.querySelector('.cue[aria-current="true"]')
      && (video.textTracks[0].cues[0] as VTTCue).text === "Meet me at sunrise.";
  });
  await files.setInputFiles(clip);
  assert.equal(await reader.locator("#choose").innerText(), "选择字幕");
  assert.equal(await reader.locator("#clip-name").innerText(), clip.name);
  assert.equal(await reader.locator("video").getAttribute("src"), null);
  await fits(reader, 320, 620, "dark", "choose-caption-320");
  await reader.locator("#forget-clip").click();
  assert.equal(await reader.locator("#choose").innerText(), "选择文件");
  await files.setInputFiles({ ...clip, name: "a long recording ".repeat(9) + ".webm" });
  await fits(reader, 390, 844, "light", "choose-caption");
  await files.setInputFiles(cue);
  await attached();
  const initial = await reader.locator("video").getAttribute("src");
  assert(initial?.startsWith("blob:"));
  await files.setInputFiles([cue, { ...cue, name:"other.vtt" }]);
  await reader.locator("#file-error").waitFor();
  assert.equal(await reader.locator("video").getAttribute("src"), initial);
  await reader.locator("#remove-media").click();
  assert.equal(await reader.locator("video").getAttribute("src"), null);
  await files.setInputFiles(clip);
  await attached();
  const second = await reader.locator("video").getAttribute("src");
  assert.notEqual(second, initial);
  await files.setInputFiles([cue, clip]);
  await reader.waitForFunction(old => {
    const url = document.querySelector("video")!.getAttribute("src");
    return url && url !== old;
  }, second);
  await attached();
  await reader.reload();
  await reader.setViewportSize({width:1280,height:900});
  await reader.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file"; input.multiple = true; input.hidden = true; input.id = "drop-source";
    document.body.append(input);
  });
  await reader.locator("#drop-source").setInputFiles([clip, cue]);
  const drag = (type:string) => reader.evaluate(name=>{
    const dataTransfer = new DataTransfer();
    for (const file of document.querySelector<HTMLInputElement>("#drop-source")!.files!) dataTransfer.items.add(file);
    const event = new DragEvent(name, { dataTransfer, bubbles:true, cancelable:true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  },type);
  assert(await drag("dragover"));
  await reader.locator(".drop-overlay").waitFor();
  await fits(reader, 1280, 900, "light", "drop-media");
  assert.equal(await reader.locator(".drop-overlay:visible").count(), 1);
  const prompt = await reader.locator(".drop-overlay span").boundingBox();
  assert(prompt && Math.abs(prompt.x + prompt.width / 2 - 640) < 1);
  await drag("dragleave");
  assert(await reader.locator(".drop-overlay").isHidden());
  assert(await drag("dragover"));
  assert(await drag("drop"));
  await attached();
  assert(await reader.locator(".drop-overlay").isHidden());
  assert.equal(await reader.locator("#filename").textContent(), cue.name);
  await reader.waitForFunction(() => document.querySelector("video")!.readyState >= 3);
  // Allow the browser's native buffering indicator to finish fading.
  await reader.waitForTimeout(1550);
  await fits(reader, 1280, 900, "light", "drop-paired");
  assert.equal(await reader.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain","Just a local edit");
    const event = new DragEvent("drop", {bubbles:true, cancelable:true, dataTransfer:dt});
    document.querySelector("textarea")!.dispatchEvent(event);
    return event.defaultPrevented;
  }),false,"ordinary text drops should reach the editor");
  // A late metadata event must not pull the viewer back to zero.
  await reader.evaluate(() => { document.querySelector("video")!.currentTime = 9; });
  await reader.waitForFunction(() => !document.querySelector("video")!.seeking);
  await reader.evaluate(() => { document.querySelector("video")!.dispatchEvent(new Event("loadeddata")); });
  assert.equal(await reader.locator("video").evaluate(el => (el as HTMLVideoElement).currentTime), 9);
  await files.setInputFiles([clip, { ...cue, name:"Late.SRT", mimeType:"video/x-subrip",
    buffer:Buffer.from("1\n00:00:06,000 --> 00:00:09,000\nAfter six seconds.\n") }]);
  await reader.waitForFunction(() => document.querySelector("#filename")?.textContent === "Late.SRT" &&
    document.querySelector("video")!.readyState > 1);
  assert.deepEqual(await reader.evaluate(() => {
    const v = document.querySelector("video")!;
    return [v.paused, v.currentTime, v.textTracks[0].activeCues?.length, v.textTracks[0].cues?.[0]?.startTime];
  }), [true,0,0,6]);
  assert.equal((await calls()).length,n);
  await reader.reload();
  pass("reader · drop a movie with subtitles, in either order or separately, no translation request");
}
