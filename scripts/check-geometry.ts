/** Executed inside the page. Measure live control boxes and their hit targets,
 * including endpoints that are invisible inputs over a custom switch. */
export function checkGeometry() {
  const root = document.documentElement;
  const issues: string[] = [];
  const name = (el: Element) => el.id || el.getAttribute("aria-label") || el.className || el.tagName;
  const control = "button, input, textarea, select, summary, a[href]";
  const overlay = document.querySelector<HTMLElement>("dialog[open]");
  const scope = overlay ?? document.body;
  const rendered = (el: Element) => {
    // Chromium may retain intrinsic sizes in a closed <details> subtree.
    if (el.closest("details:not([open]) > :not(summary)")) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.visibility !== "hidden"
      && !el.closest('[hidden], .sr-only, [inert]');
  };
  if (root.scrollWidth > root.clientWidth+1) issues.push("document overflow " + (root.scrollWidth-root.clientWidth));
  let targets = 0, touch = 0, labels = 0, pairs = 0, maxDelta = 0;
  const weights = new Set<string>();
  for (const el of scope.querySelectorAll<HTMLElement>("*")) {
    if (!(el instanceof HTMLElement) || !rendered(el)) continue;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const t = name(el);
    weights.add(style.fontWeight);
    if (style.transitionProperty.split(/,\s*/).includes("all")
      && style.transitionDuration.split(",").some(x=>parseFloat(x)>0)) issues.push(`${t} transition all`);
    if (!el.matches(control)) continue;
    if (r.left < -1 || r.right > root.clientWidth+1) issues.push(`${t} outside x ${r.left}–${r.right}`);
    // Ellipses are deliberate for filenames, domains and model ids. Fixed
    // action labels must fit, including their icon and native hit target.
    if (el.matches("button,a,summary")) {
      labels++;
      if (style.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1) {
        // Expanded ::before/after hit areas count towards scrollWidth. Only flag
        // real content protruding beyond the button.
        const range = document.createRange();
        range.selectNodeContents(el);
        const clipped = [...range.getClientRects()].some(box => box.width > 1
          && (box.left < r.left - 1 || box.right > r.right + 1));
        if (clipped) issues.push(`${t} clipped +${el.scrollWidth-el.clientWidth}`);
      }
    }
    if (el.matches(":disabled") || style.pointerEvents==="none") continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (y < 0 || y >= innerHeight || x < 0 || x >= innerWidth) continue;
    const hit = document.elementFromPoint(x,y);
    const label = el.closest("label");
    if (!hit || !(el.contains(hit) || label && label.contains(hit))) {
      issues.push(`${t} covered by ${hit && name(hit)}`);
    }
    // Test the transparent edges too. A visible 34px control may own a 44px
    // hit area, but should never borrow that area from its neighbour.
    if (root.clientWidth <= 710 && el.matches(
      "#find-bar button, #file-menu summary, #file-actions button, #reader-options"
    )) {
      touch++;
      const edge = [-21.5, 0, 21.5];
      for (const dx of edge) for (const dy of edge) {
        const at = document.elementFromPoint(x+dx, y+dy);
        if (!el.contains(at)) issues.push(`${t} area (${r.width} x ${r.height}) at ${x},${y} + ${dx},${dy} hit ${at && name(at)}`);
      }
      if (el.matches("#file-actions button, #find-bar button") && r.height > 34)
        issues.push(`${t} visual height ${r.height}`);
    }
    targets++;
  }
  for (const weight of weights) if (!["400","500","600","700"].includes(weight)) issues.push("weight " + weight);
  const rows = ".popup-header, .format-row, .popup-tools, .main-action, .button-row, .footer-actions, .settings-nav, .settings-header, " +
    ".provider-tabs, .reader-row, #find-bar, #file-actions, .stepper, .term-tools, .connection-test, .local-heading, .book-list > div";
  for (const row of scope.querySelectorAll(rows)) {
    const children = [...row.children].filter(el=>{
      if (!rendered(el) || el.matches("svg, .meter")) return false;
      return ["static","relative"].includes(getComputedStyle(el).position);
    });
    for (let i=0; i<children.length; ++i) for (let j=i+1; j<children.length; ++j) {
      const a = children[i].getBoundingClientRect(), b = children[j].getBoundingClientRect();
      if (Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) <= 1) continue; // wrapped row
      const delta = Math.abs(a.top+a.height/2-b.top-b.height/2);
      const overlap = Math.min(a.right,b.right)-Math.max(a.left,b.left);
      maxDelta=Math.max(maxDelta,delta);
      pairs++;
      const tag = `${name(row)} / ${name(children[i])}+${name(children[j])}`;
      if (delta > 1) issues.push(tag + " centre delta " + delta);
      if (overlap > 1) issues.push(tag + " overlap " + overlap);
    }
  }
  const header = document.querySelector(".reader-tools")?.getBoundingClientRect();
  if (header && (header.height>56 || header.top<-.5)) issues.push("reader header " + header.top + "/" + header.height);
  return { viewport:root.clientWidth, content:root.scrollWidth, targets, touch, labels, pairs, maxDelta,
    weights:[...weights].sort(), header:header?.height, issues:[...new Set(issues)] };
}
