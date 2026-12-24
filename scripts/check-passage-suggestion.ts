import assert from "node:assert/strict";
import { story } from "../tests/fixtures/reading.js";
import type { FileActions } from "./check-files.js";
import { eventually, pass, snap } from "./reading-checks.js";

export async function checkPassageSuggestion({ reader, worker, calls, download }: FileActions) {
  const section = reader.locator('#passages section[data-index="1"]');
  const open = async () => {
    await section.scrollIntoViewIfNeeded();
    await section.locator(".edit-action").click();
  };
  const field = reader.locator("#edit-text");
  const propose = reader.locator("#refine-edit");
  const use = reader.locator("#adopt-edit");
  const save = reader.locator("#save-edit");
  const suggestion = reader.locator("#offer-text");
  const waiting = () => eventually(async () => worker.evaluate(() =>
    nativeFixture.pendingPage.length === 1), "expected one pending passage");
  const release = () => worker.evaluate(() => nativeFixture.pendingPage.shift()!());
  const [source, old] = story[1];
  const alternative = "日出前不久，我们到了湖边。只有湖水拍打木栈桥的声音。";
  const draft = "天刚蒙蒙亮，我们就到了湖畔。";
  const start = (await calls()).length;
  const before = await download();
  await worker.evaluate(({ source, alternative }) => {
    nativeFixture.holdPage = true;
    nativeFixture.dictionary[source] = alternative;
  }, { source, alternative });
  await open();
  assert.equal(await field.inputValue(), old);
  await propose.click();
  await waiting();
  await field.fill(draft);
  await release();
  await use.waitFor();
  assert.equal(await field.inputValue(), draft, "late results cannot replace the reader's own edits");
  assert.equal(await suggestion.innerText(), alternative);
  assert.equal(await section.locator(".result").textContent(), old);
  assert.deepEqual((await calls()).slice(start), [source]);
  const request = await worker.evaluate(() => nativeFixture.requests.at(-1)!);
  assert.deepEqual([request.polish, request.priority, request.kind], [true, "visible", "document"]);
  assert(!JSON.stringify(request).includes(draft));
  await suggestion.scrollIntoViewIfNeeded();
  await reader.screenshot({ path: snap("offer-320") });
  assert(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await use.click();
  assert.equal(await field.inputValue(), alternative);
  assert.equal(await section.locator(".result").textContent(), old);
  await propose.click(); // Undo back to the exact unsaved input.
  assert.equal(await field.inputValue(), draft);
  assert.equal((await calls()).length, start + 1);

  // Neither a stopped attempt nor a dismissed editor can publish a late candidate.
  await propose.click();
  await waiting();
  await propose.click();
  await release();
  assert.equal(await field.inputValue(), draft);
  await propose.click();
  await waiting();
  await field.press("Escape");
  await open();
  await release();
  await worker.evaluate(() => { nativeFixture.holdPage = false; });
  assert.equal(await field.inputValue(), old);
  assert(await suggestion.isHidden());
  await reader.setViewportSize({ width: 1280, height: 840 });
  await reader.emulateMedia({ colorScheme: "dark" });
  await propose.click();
  await use.waitFor();
  await reader.screenshot({ path: snap("offer-dark") });
  await use.click();
  await save.click();
  assert.equal(await section.locator(".result").textContent(), alternative);
  assert.equal(await download(), before.replace(old, alternative));
  await open();
  await reader.locator("#undo-edit").click();
  await save.click();
  assert.equal(await download(), before);
  assert.deepEqual((await calls()).slice(start), Array(4).fill(source));
  await worker.evaluate(({ source, old }) => { nativeFixture.dictionary[source] = old; }, { source, old });
  pass("single passage · suggest without sending edits, preserve typing, stop, ignore late replies, adopt, save, undo and export");

  const revision = await worker.evaluate(() => {
    const original = nativeFixture.status.settingsRevision;
    nativeFixture.status.settingsRevision = "other-settings";
    return original;
  });
  await open();
  await propose.click();
  await suggestion.filter({ hasText: "设置已变" }).waitFor();
  assert(await use.isHidden());
  await field.press("Escape");
  assert.equal((await calls()).length, start + 4);
  await worker.evaluate(previous => { nativeFixture.status.settingsRevision = previous; }, revision);
  pass("single passage · refuse a stale file before sending any sentence to a different profile");
}
