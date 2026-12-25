import assert from "node:assert/strict";
import type { Page } from "playwright";
import { readingInk } from "../src/extension/theme.js";
import { INKS, normalizeTranslationStyle, translationStyleCss } from "../src/extension/translation-style.js";

/** The two cards intentionally disagree with one another on the same page. */
export async function checkReadingInk(page: Page, scheme: "light" | "dark") {
  const pair = '<span class="folio-translation" data-folio="translation">译文</span>';
  await page.setContent('<style id="style"></style>'
    + '<p style="color:#26221e;background:white">Paper' + pair + '</p>'
    + '<p style="color:#eee9df;background:black">Night' + pair + '</p>');
  const paint = (value: unknown, single = false) => page.evaluate(({ css, single }) => {
    document.getElementById("style")!.textContent = css;
    // A relative color can be serialized as color(srgb ...), rgb() or rgba().
    const ctx = document.createElement("canvas").getContext("2d")!;
    return Array.from(document.querySelectorAll(".folio-translation"), node => {
      node.toggleAttribute("data-folio-single", single);
      ctx.fillStyle = getComputedStyle(node).color;
      ctx.fillRect(0, 0, 1, 1);
      const rgb = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3);
      return "#" + [...rgb].map(c => c.toString(16).padStart(2,"0")).join("");
    });
  }, { css: translationStyleCss(normalizeTranslationStyle(value)), single });
  for (const preset of ["border", "plain", "underline"]) {
    assert.deepEqual(await paint({preset}), [readingInk.light, readingInk.dark]);
  }
  assert.deepEqual(await paint({preset:"border"}, true), ["#26221e","#eee9df"]);
  assert.deepEqual(await paint({preset:"background"}), [readingInk[scheme], readingInk[scheme]]);
  assert.deepEqual(await paint({ink:"blue",preset:"plain"}), [INKS.blue[scheme], INKS.blue[scheme]]);
  assert.deepEqual(await paint({textColor:"#3d7185"}), ["#3d7185","#3d7185"]);
}
