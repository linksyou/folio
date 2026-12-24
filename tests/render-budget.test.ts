import assert from "node:assert/strict";
import { test } from "node:test";
import { RenderBudget } from "../src/extension/render-budget.js";

test("hot completions share one break, isolated network replies start fresh", async () => {
  const budget = new RenderBudget();
  for (const t of [23, 83, 198, 203, 205]) assert.equal(budget.checkpoint(t), undefined);
  const pending = budget.checkpoint(206);
  assert(pending);
  assert.equal(budget.checkpoint(208), pending);
  await pending;
  assert.equal(budget.checkpoint(209), undefined);
  assert.equal(budget.checkpoint(215), undefined);
  assert.equal(budget.checkpoint(300), undefined);
});

test("immediate replies share the scan's original budget while network replies get their own", async () => {
  const fast = new RenderBudget(12, 30);
  const pending = fast.checkpoint(31);
  assert(pending);
  await pending;
  assert.equal(fast.checkpoint(32), undefined);
  const network = new RenderBudget(12, 30);
  assert.equal(network.checkpoint(100), undefined);
});
