import assert from "node:assert/strict";
import type { Browser, Page } from "playwright";

type RGB = number[];
function luminance(rgb: RGB) {
  const [r, g, b] = rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(ink: RGB, paper: RGB) {
  const a = luminance(ink);
  const b = luminance(paper);
  return (Math.max(a,b) + .05) / (Math.min(a,b) + .05);
}

/** Supplement axe's unresolved text checks on isolated fixtures. Compare
 * the declared foreground to the painted backdrop under the glyphs, not
 * to a container's nominal background or an antialiased edge pixel.
 * Keep unsampled and translucent cases explicit. */
export async function sampleContrast(page: Page, selectors: string[]) {
  if (!selectors.length) return [];
  // Custom highlights can paint their own ink. Clear that as well during
  // the background pass; otherwise antialiased glyphs become a "background".
  // Exclude the shadow from both passes. A shadow can extend beyond a caption's
  // background. Counting those pixels as glyphs samples the scene at its edges.
  const noShadow = selectors.join(",") + " { text-shadow: none !important; }";
  const mask = noShadow + selectors.join(",") + " { -webkit-text-fill-color: transparent !important; }"
    + " ::highlight(found), ::highlight(matches) { color: transparent !important; text-decoration-color: transparent !important; }";
  // Full-page coordinates match getBoundingClientRect only at the top.
  // Do not scroll an interactive reader or dismiss its open menu to get a score.
  const fullPage = await page.evaluate(targets => !scrollY && !scrollX && targets.some(t =>
    document.querySelector(t)!.getBoundingClientRect().bottom > innerHeight), selectors);
  const capture = (style?: string) => page.screenshot({ fullPage, animations: "disabled", scale: "css", style });
  const before = await capture(noShadow);
  const after = await capture(mask);
  const samples = await page.evaluate(async ({ selectors, images }) => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const layers: Uint8ClampedArray[] = [];
    for (const src of images) {
      const img = new Image();
      img.src = "data:image/png;base64," + src;
      await img.decode();
      canvas.width = img.width;
      canvas.height = img.height;
      context.drawImage(img, 0, 0);
      layers.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
    }
    const [normal, hidden] = layers;
    return selectors.map(target => {
      const node = document.querySelector(target)!;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      // A paragraph can contain controls painted with another ink. Associate
      // each changed pixel with its actual foreground instead of comparing
      // the paragraph's dark ink to a selected button's dark background.
      const inks = new Map<string, number[]>();
      const children = new Map<Element, number[]>();
      let main!: number[];
      let opaque = true;
      for (const child of [node, ...node.querySelectorAll("*")]) {
        if (child !== node && !child.textContent?.trim()) continue;
        const paint = getComputedStyle(child);
        const key = paint.webkitTextFillColor || paint.color;
        let value = inks.get(key);
        if (!value) {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = key;
          context.fillRect(0, 0, 1, 1);
          value = [...context.getImageData(0, 0, 1, 1).data];
          inks.set(key, value);
        }
        if (child === node) main = value;
        else if (value !== main) children.set(child, value);
        if (paint.opacity !== "1" && child.getClientRects().length) opaque = false;
      }
      const colors = new Map<number[], Map<number, number>>();
      // Require an appreciable change so font smoothing cannot pick out
      // stray pixels from tiny changes in the ambient layout.
      for (let y = Math.max(0, Math.floor(rect.top)); y < Math.min(canvas.height, rect.bottom); y++) {
        for (let x = Math.max(0, Math.floor(rect.left)); x < Math.min(canvas.width, rect.right); x++) {
          const i = (y * canvas.width + x) * 4;
          if (Math.max(Math.abs(normal[i] - hidden[i]), Math.abs(normal[i + 1] - hidden[i + 1]),
              Math.abs(normal[i + 2] - hidden[i + 2])) < 12) continue;
          const rgb = (hidden[i] << 16) | (hidden[i + 1] << 8) | hidden[i + 2];
          const hit = children.size ? document.elementFromPoint(x + .5, y + .5) : null;
          const foreground = hit && children.get(hit) || main;
          if (foreground[3] !== 255) opaque = false;
          const paper = colors.get(foreground) ?? new Map<number, number>();
          paper.set(rgb, (paper.get(rgb) ?? 0) + 1);
          colors.set(foreground, paper);
        }
      }
      for (let parent: Element | null = node; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).opacity !== "1") opaque = false;
      }
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (parseInt(style.fontWeight) >= 700 && size >= 18.67);
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const covering = center?.closest("details[open], dialog[open]");
      const covered = !!covering && !covering.contains(node);
      const pairs = [...colors].flatMap(([rgba, paper]) => [...paper].map(([rgb, count]) =>
        ({ ink: rgba.slice(0, 3), rgb, count })));
      return { target, pairs, ink: main.slice(0, 3), opaque, covered, required: large && !children.size ? 3 : 4.5 };
    });
  }, { selectors, images: [before, after].map(png => png.toString("base64")) });
  return samples.map(({ pairs, ...info }) => {
    const pixels = pairs.reduce((sum, pair) => sum + pair.count, 0);
    if (pixels < 6 || !info.opaque) return { ...info, pixels, ratio: null };
    const readings = pairs.map(({ink, rgb, count}) => {
      const paper = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
      return { ink, paper, count, ratio: contrastRatio(ink, paper) };
    });
    const ratio = Math.min(...readings.map(r => r.ratio));
    return { ...info, pixels, backgrounds: new Set(pairs.map(p => p.rgb)).size, readings, ratio };
  });
}

/** Detect both a false alarm (white on black inside black on white) and
 * a genuine failure inside one mixed-color paragraph. */
export async function verifyContrastProbe(browser: Browser) {
  const page = await browser.newPage({viewport:{width:420,height:160}});
  try {
    await page.setContent(`<style>p{background:white;color:black;font:18px/2 sans-serif}
      span{background:black;color:white;padding:0 6px}#weak span{color:#555}</style>
      <p id="good">Light paper <span>Dark paper</span></p>
      <p id="weak">Light paper <span>Low contrast</span></p>`);
    const [good, weak] = await sampleContrast(page, ["#good","#weak"]);
    assert.equal(good.ratio, 21);
    assert.equal(good.backgrounds, 2);
    assert.equal(weak.ratio, contrastRatio([85,85,85], [0,0,0]));
    assert(weak.ratio < weak.required);
    await page.setContent(`<style>body{background:white} span{font:18px/2 sans-serif;
      background:black;color:white;text-shadow:0 0 12px #000; padding:0 4px;border-radius:12px}
      #low{color:#555}</style><span id="shadow">Clear</span> <span id="low">Weak</span>`);
    const [shadow, low] = await sampleContrast(page, ["#shadow","#low"]);
    assert.equal(shadow.ratio,21);
    assert.equal(low.ratio, weak.ratio);
  } finally { await page.close(); }
}
