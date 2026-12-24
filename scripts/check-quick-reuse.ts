import assert from "node:assert/strict";
import type { Page, Worker } from "playwright";
import { pass } from "./reading-checks.js";

type Action = (name:string) => Promise<void>;

/** Cache only confirmed plain first drafts, never corrections or inputs.
 * Count actual provider calls and verify the card's final visible wording. */
export async function checkQuickReuse(web: Page, popup: Page, worker: Worker,
  press: Action, ready: Action, text: () => Promise<string | null | undefined>) {
  const previous = await worker.evaluate(() => ({
    revision: nativeFixture.status.settingsRevision, delay: nativeFixture.delay,
  }));
  const count = () => worker.evaluate(() => nativeFixture.calls.length);
  const policy = async (enabled?: boolean) => {
    const reply = await popup.evaluate(enabled => chrome.runtime.sendMessage(enabled === undefined
      ? {type:"cache.clear", origin:"https://github.com"} : {type:"cache.set",enabled}),enabled);
    assert(reply.ok);
  };
  const status = await popup.evaluate(() => chrome.runtime.sendMessage({type:"cache.status"}));
  assert(status.ok);
  const close = async () => {
    await web.keyboard.press("Escape");
    await web.locator("[data-folio-ui=selection]").waitFor({state:"detached"});
  };
  const word = async (expected: number) => {
    const n = await count();
    await web.locator("h1").dblclick({position:{x:31,y:22}});
    await press("译");
    await ready("复制");
    assert.equal(await text(), "灯笼");
    assert.equal(await count() - n, expected);
  };
  const paragraph = async (expected: number) => {
    const n = await count();
    await web.keyboard.press("Alt+KeyT");
    await ready("复制");
    assert.equal(await text(),"窗台上搁着一本书。");
    assert.equal(await count() - n, expected);
    await close();
  };
  try {
    await policy(true);
    await word(1);
    await press("修改译文");
    await web.keyboard.press("ControlOrMeta+a");
    await web.keyboard.insertText("个人校订");
    await web.keyboard.press("ControlOrMeta+Enter");
    await ready("复制");
    assert.equal(await text(),"个人校订");
    await close();
    await word(0);
    await close();
    await worker.evaluate(() => nativeFixture.status.settingsRevision = "another-model");
    await word(1);
    await close();
    await policy();
    await word(1);
    await close();
    await policy(false);
    for (let i=0; i<2; i++) { await word(1); await close(); }
    pass("quick · repeated selection reuses only model text, honours settings, site clear and disable");

    await policy(true);
    const field = web.locator("textarea");
    const n = await count();
    for (let i=0; i<2; i++) {
      await field.focus();
      await field.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(6,15));
      await web.keyboard.press("Alt+KeyT");
      await ready("替换");
      await close();
    }
    assert.equal(await count() - n, 2);
    await web.locator("p").first().click();
    await paragraph(1);
    await paragraph(0);
    pass("quick · hover reopens on the same paragraph, private field selections never reuse it");
  } finally {
    await worker.evaluate(p => {
      nativeFixture.status.settingsRevision = p.revision;
      nativeFixture.delay = p.delay;
    },previous);
    await policy(status.result.enabled);
  }
}
