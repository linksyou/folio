import { createRequire } from "node:module";
import { sampleContrast } from "./sample-contrast.js";
import type { Page } from "playwright";
import type { AxeResults } from "axe-core";

const path = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

function details(items: AxeResults["violations"]) {
  return items.flatMap(({ id, nodes }) => nodes.map(node => ({
    id, target: node.target.join(" "), reason: node.failureSummary,
  })));
}

// Runs only in isolated fixture pages, never in a user's extension or tab.
export async function checkAccessibility(page: Page) {
  if (!await page.evaluate(() => "axe" in window)) await page.addScriptTag({ path });
  const result = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import("axe-core") };
    const report = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      resultTypes: ["violations", "incomplete"],
    });
    return {
      version: report.testEngine.version, passed: report.passes.length,
      violations: report.violations, incomplete: report.incomplete,
    };
  });
  const incomplete = details(result.incomplete);
  const text = incomplete.filter(issue => issue.id === "color-contrast");
  const samples = await sampleContrast(page, text.map(item => item.target));
  return {
    ...result, violations: details(result.violations), incomplete, samples,
  };
}
