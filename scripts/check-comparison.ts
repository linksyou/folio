import assert from "node:assert/strict";
import type { Page } from "playwright";
import { markdownFile } from "../src/extension/files/markdown.js";
import type { FileActions } from "./check-files.js";
import { eventually, pass, snap } from "./reading-checks.js";

async function matched(page: Page, symbol: string) {
  const pair = page.locator('.formula-pair [aria-pressed="true"]');
  await eventually(async () => (await pair.locator("annotation").allTextContents()).join("|") === symbol + "|" + symbol,
    "Opposite sides should highlight the same original formula");
  assert.equal(await pair.count(), 2);
  const [a,b] = await pair.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  assert.equal(a,b);
}

export async function checkComparison({reader, worker, pick, translate, download, calls}: FileActions) {
  const sample = [
    "The displacement $x$ measured at time $t_0$ is positive. The next point is also marked $x$.",
    "Choose $n$ samples from the full set of $N$ elements.",
    "Let $y$ denote the height and $v$ the velocity.",
  ].join("\n\n");
  const translated = [
    "在 ⟪FOLIO:1⟫ 时刻测得的位移 ⟪FOLIO:0⟫ 为正。下一个点也标作 ⟪FOLIO:2⟫。",
    "从全部 ⟪FOLIO:1⟫ 个元素中选取 ⟪FOLIO:0⟫ 个样本。",
    "用 ⟪FOLIO:0⟫ 表示高度，⟪FOLIO:1⟫ 表示速度。",
  ];
  await worker.evaluate(pairs => Object.assign(nativeFixture.dictionary, pairs),
    Object.fromEntries(markdownFile(sample).passages.map((item, i) => [item.input, translated[i]])));
  await pick("Observations.md", sample);
  const open = async (count: number) => {
    await reader.locator("#file-menu summary").click();
    const button = reader.locator("#check-math");
    assert.equal(await button.innerText().then(s => s.replace(/\s+/g,"")), "核对公式" + count + "段");
    await button.click();
    await reader.locator("#equation-review").waitFor();
  };
  assert(await reader.locator("#check-math").isHidden());
  await translate();
  const before = await calls();
  await open(2);
  await matched(reader, "x");
  await reader.locator("#math-source button").last().focus();
  await matched(reader, "x");
  assert(await reader.locator("#math-result button").last().evaluate(node => node.matches('[aria-pressed=true]')));
  await reader.locator("#math-source button").nth(1).click();
  await matched(reader,"t_0");
  await reader.screenshot({path:snap("formula-compare")});
  await reader.keyboard.press("ArrowRight");
  await matched(reader,"n");
  await reader.evaluate(() => {
    for (let i=0; i<21; i++) document.querySelector<HTMLButtonElement>("#math-next")!.click();
  });
  await matched(reader,"x");
  await reader.keyboard.press("Escape");
  await reader.locator("#equation-review").waitFor({state:"hidden"});
  await reader.waitForFunction(() => document.activeElement?.matches("#file-menu summary"));
  await open(2);
  await reader.locator("#math-next").click();
  await matched(reader,"n");
  await reader.locator("#math-edit").click();
  const field = reader.locator("#edit-text");
  assert.equal(await field.inputValue(),"从全部 $N$ 个元素中选取 $n$ 个样本。");
  await reader.waitForFunction(() => document.activeElement?.id === "edit-text");
  const correction = "选取 $n$ 个样本，全集共有 $N$ 个元素。";
  await field.fill(correction);
  await reader.locator("#save-edit").click();
  assert((await download()).includes(correction));
  await open(1);
  await matched(reader, "x");
  assert(await reader.locator("#math-next").isHidden());
  await reader.locator("#math-close").click();
  await reader.locator(".edit-action").nth(1).click();
  await reader.locator("#undo-edit").click();
  await reader.locator("#save-edit").click();
  await open(2);
  await reader.locator("#math-close").click();
  assert((await download()).includes("从全部 $N$ 个元素中选取 $n$ 个样本。"));
  assert.deepEqual(await calls(), before);
  await pick("Short.md","One stable reading of $k$.");
  assert(await reader.locator("#check-math").evaluate(node => node.hasAttribute('hidden')));
  pass("Markdown · inspect reordered pairs, distinct repeated symbols, rapid paging, edit, undo and export locally");
}
