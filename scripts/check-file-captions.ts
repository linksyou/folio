import assert from "node:assert/strict";
import { dialogue, vtt } from "../tests/fixtures/reading.js";
import type { FileActions } from "./check-files.js";
import { checkCaptionPaint } from "./check-caption-paint.js";
import { eventually, output, pass, snap } from "./reading-checks.js";

export async function checkFileCaptions({ reader, calls, pick, translate, download }: FileActions) {
  const edit = reader.locator("#edit-text");
  const srt = "7\r\n00:00:03,000 --> 00:00:04,900\r\n<i>Look!</i>\r\n\r\n8\r\n00:00:05,000 --> 00:00:08,200\r\nWhat a view!\r\n";
  await pick("lake.srt", srt);
  await translate();
  const sub = await download();
  assert(sub.includes("<i>Look!</i>") && sub.includes("真美啊！"));
  assert.deepEqual(sub.match(/.*-->.*\r\n/gu), srt.match(/.*-->.*\r\n/gu));
  await pick("Lake.vtt", vtt);
  await translate();
  const saved = await download();
  assert(saved.includes("NOTE keep-local") && saved.includes("What a view!\n真美啊！"));
  assert.deepEqual(saved.match(/.*-->.*\n/gu), vtt.match(/.*-->.*\n/gu));
  await reader.locator("#media-file").setInputFiles("tests/fixtures/lake.webm");
  await reader.waitForFunction(() => document.querySelector("video")!.readyState >= 2);
  await reader.locator(".location").nth(1).click();
  await reader.waitForFunction(() => document.querySelector("video")!.currentTime > 3 && document.querySelector("video")!.currentTime < 3.02 &&
    !document.querySelector("video")!.seeking && document.querySelector("video")!.textTracks[0].activeCues?.length === 1);
  assert.equal(await reader.evaluate(() => (document.querySelector("video")!.textTracks[0].activeCues?.[0] as VTTCue)?.text), dialogue[1].join("\n"));
  await reader.locator('.cue[aria-current="true"]').waitFor();
  await reader.evaluate(async () => {
    const media = document.querySelector("video")!;
    media.muted = true;
    await media.play();
    await new Promise<void>(resolve => media.requestVideoFrameCallback(() => resolve()));
    media.pause();
  });
  await reader.screenshot({ path: snap("subtitles") });
  const countBeforeEdit = (await calls()).length;
  const time = () => reader.evaluate(() => document.querySelector("video")!.currentTime);
  const cursor = await time();
  await reader.locator("#caption-tools").click();
  for (const [width, height] of [[1280,690],[320,568],[390,844],[1280,900]]) {
    await reader.setViewportSize({width,height});
    await reader.waitForFunction(() => {
      const panel = document.getElementById("caption-panel")!.getBoundingClientRect();
      const player = document.querySelector("video")!.getBoundingClientRect();
      return panel.height && panel.top >= 0 && panel.bottom <= innerHeight && panel.left >= 0 &&
        panel.right <= innerWidth && (panel.top >= player.bottom || panel.left >= player.right);
    });
  }
  await reader.locator("#caption-first").check();
  const active = () => reader.evaluate(() => (document.querySelector("video")!.textTracks[0].activeCues?.[0] as VTTCue)?.text);
  await eventually(async () => await active() === [...dialogue[1]].reverse().join("\n"), "translation above original");
  await reader.locator("#caption-size").focus();
  await reader.keyboard.press("ArrowRight");
  await eventually(() => reader.locator("video").evaluate(media => media.style.getPropertyValue("--cue-size") === "1.05"), "live subtitle scale");
  await reader.locator("#caption-reset").click();
  await eventually(async () => await active() === dialogue[1].join("\n"), "restored cue order");
  await reader.keyboard.press("Escape");
  assert(await reader.locator("#caption-panel").isHidden());
  assert.equal(await time(), cursor);
  assert.equal((await download()), saved);
  await checkCaptionPaint(reader, output);
  assert.equal((await calls()).length, countBeforeEdit);
  pass("caption pixels · changing and restoring a paused cue keeps the same media frame without a request");
  await reader.locator(".cue .edit-action").nth(1).click();
  await edit.fill("我们再待一会儿吧。");
  assert(await reader.locator(".cue[aria-current=true] #editor[open]").isVisible());
  assert.equal(await reader.locator("dialog:modal").count(), 0);
  await reader.screenshot({ path: snap("correction") });
  await reader.locator("#save-edit").click();
  assert.equal(await reader.evaluate(() => (document.querySelector("video")!.textTracks[0].cues![1] as VTTCue).text),
    dialogue[1][0] + "\n我们再待一会儿吧。");
  assert.equal((await download()), saved.replace(dialogue[1][1], "我们再待一会儿吧。"));
  await reader.locator("#translation-only").click();
  const cue = () => reader.evaluate(() => (document.querySelector("video")!.textTracks[0].cues![1] as VTTCue).text);
  assert.equal(await cue(), "我们再待一会儿吧。");
  await reader.keyboard.press("Control+Alt+f");
  await reader.locator("#term-from").fill("一会儿");
  await reader.locator("#term-to").fill("片刻");
  await reader.locator("#term-one").click();
  await reader.locator("#term-undo").waitFor();
  assert.equal(await cue(), "我们再待片刻吧。");
  await reader.locator("#term-undo").click();
  await reader.locator("#term-close").click();
  assert.equal(await cue(), "我们再待一会儿吧。");
  assert.equal((await calls()).length, countBeforeEdit);
  await reader.setViewportSize({ width: 390, height: 720 });
  await reader.locator("#compact-mode").selectOption("bilingual");
  const follow = reader.locator("#follow");
  await reader.mouse.move(110, 630);
  await reader.mouse.wheel(0, -90);
  await eventually(async () => await follow.getAttribute("aria-pressed") === "false", "manual scrolling disables follow");
  await reader.evaluate(() => { window.scrollTo(0, 0); document.querySelector("video")!.currentTime = 16; });
  await reader.locator(".cue[data-index='5'][aria-current]").waitFor();
  await reader.waitForFunction(() => Math.abs(scrollY) < 1);
  await follow.click();
  assert.equal(await follow.getAttribute("aria-pressed"), "true");
  await reader.waitForFunction(() => {
    const row = document.querySelector(".cue[aria-current]")!.getBoundingClientRect();
    return row.top >= document.querySelector("#local-media")!.getBoundingClientRect().bottom && row.bottom <= innerHeight;
  });
  await reader.screenshot({ path: snap("follow-mobile") });
  await reader.setViewportSize({ width: 1280, height: 900 });
  assert.equal((await calls()).length, countBeforeEdit);
  pass("transcript · manual scroll pauses follow, resume reveals current cue under sticky media");
  await reader.locator("#remove-media").click();
  assert.equal(await reader.locator("video").getAttribute("src"), null);
  pass("SRT and VTT · exact timestamps, tags, notes, pairing and seek");
}
