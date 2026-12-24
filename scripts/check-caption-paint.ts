import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { Page } from "playwright";

/** TextTrack.activeCues can contain new text while the paused frame still
 * displays the old caption. Compare the pixels in both directions, without
 * seeking, changing the frame or including the toolbar and transport controls. */
export async function checkCaptionPaint(page: Page, out: string) {
  const video = page.locator("video");
  const read = () => video.evaluate((v: HTMLVideoElement) => {
    const track = v.textTracks[0];
    const cue = track.activeCues?.[0] as VTTCue;
    return { text: cue?.text, time: v.currentTime, paused: v.paused, count: track.cues?.length, line: cue?.line };
  });
  const frame = async (name: string) => {
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    return video.screenshot({path: resolve(out, "paused-" + name + ".png")});
  };
  const toggle = async () => {
    const mode = await page.locator("#reading").evaluate(node => node.classList.contains("only-translation")
      ? "bilingual" : "translation-only");
    const menu = page.locator("#compact-mode");
    if (await menu.isVisible()) await menu.selectOption(mode);
    else await page.locator("#" + mode).click();
  };
  const controls = await video.evaluate((v: HTMLVideoElement) => {
    const shown = v.controls;
    v.controls = false;
    return shown;
  });
  try {
    await page.waitForFunction(() => {
      const v = document.querySelector("video")!;
      return !v.seeking && v.readyState >= 2 && v.textTracks[0]?.activeCues?.length === 1;
    });
    const initial = await read();
    assert(initial.paused && initial.text);
    const first = await frame("before");
    await toggle();
    const next = await read();
    assert.notEqual(next.text, initial.text);
    assert.deepEqual({...next, text: initial.text}, initial);
    const changed = await frame("after");
    await toggle();
    const restored = await frame("back");
    assert.deepEqual(await read(), initial);
    assert(!first.equals(changed), "the paused caption changed in the track but the pixels did not");
    assert(first.equals(restored), "the original paused frame was not restored");
  } finally {
    await video.evaluate((v: HTMLVideoElement, shown) => { v.controls = shown; }, controls);
  }
}
