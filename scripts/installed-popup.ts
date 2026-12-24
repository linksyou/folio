import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import type { BrowserContext, Page } from "playwright";

/** Chromium owns the toolbar surface. It does not always appear in
 * context.pages(). Attach only to this extension's exact popup URL. */
export async function captureToolbar(context: BrowserContext, options: Page, state: string) {
  await options.waitForFunction(() => {
    const popup = chrome.extension.getViews({ type: "popup" })[0];
    return popup && popup.innerHeight >= popup.document.body.scrollHeight;
  }, undefined, { polling: 50, timeout: 2500 }).catch(() => {}); // report the actual dimensions below on failure
  const size = await options.evaluate(async () => {
    const popup = chrome.extension.getViews({ type: "popup" })[0];
    await popup.document.fonts.ready;
    const { scrollWidth, scrollHeight } = popup.document.body;
    return {
      width: popup.innerWidth, height: popup.innerHeight, scrollWidth, scrollHeight,
      scale: popup.devicePixelRatio, dark: popup.matchMedia("(prefers-color-scheme: dark)").matches,
    };
  });
  assert(size.width >= 320 && size.width >= size.scrollWidth && size.height >= size.scrollHeight && size.height <= 600,
    "Clipped toolbar " + state + " " + JSON.stringify(size));
  const browser = context.browser();
  assert(browser);
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const target = targetInfos.find(t => t.url === new URL("popup.html", options.url()).href);
    assert(target, "Missing toolbar target");
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
    const data = new Promise<string>((ok, fail) => {
      const timer = setTimeout(() => fail(Error("Toolbar capture timed out")), 5000);
      cdp.on("Target.receivedMessageFromTarget", event => {
        if (event.sessionId !== sessionId) return;
        const reply = JSON.parse(event.message);
        if (reply.id !== 1) return;
        clearTimeout(timer);
        if (reply.error) fail(Error(reply.error.message));
        else ok(reply.result.data);
      });
    });
    const message = JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } });
    const [, png] = await Promise.all([cdp.send("Target.sendMessageToTarget", { sessionId, message }), data]);
    await cdp.send("Target.detachFromTarget", { sessionId });
    const bytes = Buffer.from(png, "base64");
    assert.equal(bytes.readUInt32BE(16), size.width * size.scale);
    assert.equal(bytes.readUInt32BE(20), size.height * size.scale);
    await writeFile("test-results/toolbar-" + state + ".png", bytes);
    return size;
  } finally {
    await cdp.detach();
  }
}
