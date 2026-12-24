import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Page, Worker } from "playwright";

/** Continue reading during a second pass. Neither stop, reload nor a rejected
 * model response may remove the last complete draft or the user's edits. */
export async function exerciseRevision(reader:Page, worker:Worker, snap:(name:string)=>string) {
  const lines = reader.locator(".result");
  const saved = () => reader.waitForFunction(() => !document.querySelector("[data-saving]"));
  const count = () => worker.evaluate(()=>nativeFixture.calls.length);
  const polish = async () => {
    await reader.locator("#file-menu summary").click();
    await reader.locator("#polish-file").click();
    await reader.locator("#confirm").click();
  };
  await reader.locator(".edit-action").first().click();
  await reader.locator("#edit-text").fill("我在原稿上改的第一句。");
  await reader.locator("#save-edit").click();
  await saved();
  const original = await lines.allTextContents();
  assert.equal(original.length,32);
  const verify = async () => {
    assert.deepEqual(await lines.allTextContents(),original);
    assert.equal(await reader.locator("[data-edited]").count(),1);
  };
  const again = async () => {
    await saved();
    const before = await count();
    await reader.reload();
    await reader.locator("#download").waitFor();
    assert.equal(await count(),before);
    await verify();
  };
  await worker.evaluate(() => {
    nativeFixture.delay = 350;
    nativeFixture.dictionary["Record 1 walks along the bay."]="精译后的第二句。";
  });
  await polish();
  await reader.getByRole("button",{name:"停止",exact:true}).waitFor();
  await verify();
  await reader.screenshot({path:snap("refining")});
  await reader.locator("#translate").click();
  await delay(430);
  await again();
  await polish();
  await reader.getByRole("button",{name:"停止",exact:true}).waitFor();
  await again();

  await worker.evaluate(() => { nativeFixture.delay=10; nativeFixture.mode="all"; });
  await polish();
  await reader.locator("#file-error").waitFor();
  await again();

  await worker.evaluate(() => { nativeFixture.mode="ok"; nativeFixture.delay=20; });
  const before = await count();
  await polish();
  await reader.getByText("精译后的第二句。",{exact:true}).waitFor();
  await reader.locator("#download").waitFor();
  await saved();
  const called = await worker.evaluate(n=>nativeFixture.calls.slice(n),before);
  assert.equal(called.length,31);
  assert(!called.includes("Record 0 walks along the bay."));
  const finished = await count();
  await reader.reload();
  await reader.locator("#download").waitFor();
  assert.equal(await count(),finished);
  assert.equal(await lines.first().textContent(),original[0]);
  assert.equal(await lines.nth(1).textContent(),"精译后的第二句。");
  assert.equal(await reader.locator("[data-edited]").count(),1);
  await reader.locator(".edit-action").first().click();
  await reader.locator("#undo-edit").click();
  await reader.locator("#save-edit").click();
  assert.notEqual(await lines.first().textContent(),original[0]);
  await saved();
  await worker.evaluate(() => { nativeFixture.delay=5; delete nativeFixture.dictionary["Record 1 walks along the bay."]; });
}
