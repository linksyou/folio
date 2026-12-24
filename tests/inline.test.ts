import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { collectRanges, rangeStillMatches } from "../src/extension/page/extract.js";
import { PageTranslator } from "../src/extension/page/PageTranslator.js";
import { inlineLayout, renderInline } from "../src/extension/page/inline.js";

function setup(html: string, reply: (text: string) => string = text => text) {
  const dom = new JSDOM("<main>" + html + "</main>", { url: "https://example.org/guide/", pretendToBeVisual: true });
  const document = dom.window.document;
  // jsdom 26 has no MathMLElement CSS declarations. Real math layout is
  // exercised in the browser suite. Supply inline CSS for this DOM-only test.
  const style = dom.window.getComputedStyle.bind(dom.window);
  const probe = document.createElement("span");
  dom.window.getComputedStyle = el => style(el.namespaceURI?.includes("MathML") ? probe : el);
  const sent: string[] = [];
  const engine = new PageTranslator(document, {
    async translate(_job, _revision, input, opts) {
      const result = input.map(({id,text}) => {
        sent.push(text);
        return { id, text: reply(text) };
      });
      opts?.onProgress?.(result);
      return { ok: true, result };
    },
    async cancel() {},
  });
  return { document, engine, sent, close() { engine.dispose(); dom.window.close(); } };
}

test("live safe links, nested emphasis, code and math survive translated-only, restore and reuse", async () => {
  const html = `<p>See <a target="_blank" href="../paper?from=example"><strong>the <em>paper</em></strong></a>
    then run <code>npm run build</code> if <math><msup><mi>x</mi><mn>2</mn></msup></math> is positive.</p>`;
  const f = setup(html, text=>text.replace("See","参阅").replace("the ","这篇").replace("paper","论文")
    .replace("then run","然后执行").replace("if","当").replace(" is positive."," 为正数。"));
  try {
    const original = f.document.querySelector("p")!;
    const copy = original.innerHTML;
    const link = original.querySelector("a")!;
    let clicked = 0;
    link.addEventListener("click", e => { e.preventDefault(); ++clicked; });
    f.engine.setDisplayMode("translation-only");
    for (let round = 0; round < 2; round++) {
      f.engine.handle("start", String(round), "s");
      await f.engine.whenIdle();
      const out = original.querySelector(".folio-translation")!;
      assert.equal(out.querySelector("a strong em")?.textContent, "论文");
      assert.equal(out.querySelector("a")?.href, "https://example.org/paper?from=example");
      assert.match(out.querySelector("a")!.rel, /noopener/);
      assert.equal(out.querySelector("code")?.textContent, "npm run build");
      assert.equal(out.querySelector("math msup")?.textContent, "x2");
      assert(link.hasAttribute("data-folio-source-hidden"));
      assert.doesNotMatch(out.textContent!, /FOLIO/);
      f.engine.setDisplayMode("bilingual");
      assert(!link.hasAttribute("data-folio-source-hidden"));
      f.engine.setDisplayMode("translation-only");
      f.engine.handle("restore");
      await f.engine.whenIdle();
      assert.equal(original.innerHTML, copy);
      assert.equal(original.querySelector("a"), link);
      link.click();
    }
    assert.equal(clicked, 2);
    assert.equal(f.sent.length, 1);
    assert.doesNotMatch(f.sent[0], /example|href|<em>|npm run|x2/);
  } finally { f.close(); }
});

test("a title wholly wrapped in a link takes no marker tokens, and href edits invalidate the live range", async () => {
  const f = setup('<h2><a href="/first">An entire linked title</a></h2>', () => "整行链接标题");
  try {
    const range = collectRanges(f.document)[0];
    f.engine.handle("start","a","s");
    await f.engine.whenIdle();
    assert.deepEqual(f.sent, ["An entire linked title"]);
    f.document.querySelector("h2 > a")!.setAttribute("href","/second");
    assert.equal(rangeStillMatches(range), false);
    await f.engine.whenIdle();
    assert.equal(f.document.querySelector(".folio-translation a")?.getAttribute("href"), "https://example.org/second");
  } finally { f.close(); }
});

test("Unsafe or non-navigational link sources never become new links; provider HTML stays literal", async () => {
  for (const attrs of ['href="javascript:void(0)"', 'href="data:text/html,abc"', 'href="#"',
    'href="https://a:b@invalid.example/a"', 'href="/ok" onclick="click()"', 'href="/ok" download']) {
    const f = setup(`<p>A <a ${attrs}>reference</a> in a tutorial.</p>`, () => '<a href="https://other.test">链接</a>');
    try {
      f.engine.setDisplayMode("translation-only");
      f.engine.handle("start", "a", "s");
      await f.engine.whenIdle();
      const out = f.document.querySelector(".folio-translation")!;
      assert.equal(out.children.length, 0);
      assert.match(out.textContent!, /<a href/);
      assert(!f.document.querySelector("[data-folio-source-hidden]"));
    } finally { f.close(); }
  }
});

test("bad marker order, absent and empty link destinations cannot relabel a URL", () => {
  const f = setup('<p>Open the <a href="/help">guide</a> to get help.</p>');
  try {
    const plan = collectRanges(f.document)[0].inline!;
    for (const text of ["⟪FOLIO:1⟫指南⟪FOLIO:0⟫","⟪FOLIO:0⟫指南", "⟪FOLIO:0⟫ ⟪FOLIO:1⟫"]) {
      assert.equal(renderInline(f.document, plan, text), undefined);
    }
  } finally { f.close(); }
});

test("complete clauses may change order without swapping link destinations", () => {
  const f = setup('<p>Get the <a href="/manual">manual</a> for the <a href="/camera"><em>camera</em></a>.</p>');
  try {
    const plan = collectRanges(f.document)[0].inline!;
    const output = renderInline(f.document,plan,
      "获取⟪FOLIO:2⟫⟪FOLIO:3⟫相机⟪FOLIO:4⟫⟪FOLIO:5⟫的⟪FOLIO:0⟫手册⟪FOLIO:1⟫。")!;
    assert.equal(output.querySelector('a[href$="/camera"] em')?.textContent, "相机");
    assert.equal(output.querySelector('a[href$="/manual"]')?.textContent, "手册");
    for (const text of [
      "⟪FOLIO:0⟫手册⟪FOLIO:5⟫⟪FOLIO:2⟫⟪FOLIO:3⟫相机⟪FOLIO:4⟫⟪FOLIO:1⟫",
      "⟪FOLIO:0⟫手册⟪FOLIO:2⟫⟪FOLIO:3⟫相机⟪FOLIO:4⟫⟪FOLIO:5⟫⟪FOLIO:1⟫",
    ]) assert.equal(renderInline(f.document,plan,text),undefined);
  } finally { f.close(); }
});

test("numeric citation groups retain individual source links with one protected marker", () => {
  const f = setup(`<p>Consider the first two examples
    <cite>[<a href="#a" title="note">7</a>, <a href="#b" target="_blank">13</a>]</cite>
    and the last one<sup><a href="#c">[21]</a></sup>.</p>`);
  try {
    const range = collectRanges(f.document)[0];
    assert.deepEqual(range.protectedText!.map(p => p.text), ["[7, 13]", "[21]"]);
    assert.doesNotMatch(range.translationSource!, /7|13|21|#a|#b|#c/);
    const translated = renderInline(f.document, range.inline!, "前两例⟪FOLIO:0⟫和最后一例⟪FOLIO:1⟫。")!;
    assert.equal(translated.textContent, "前两例[7, 13]和最后一例[21]。");
    assert.deepEqual([...translated.querySelectorAll("a")].map(a => a.hash), ["#a", "#b", "#c"]);
    assert.equal(translated.querySelector("sup a")?.textContent, "[21]");
    assert.equal(translated.querySelector('a[target]')?.getAttribute("rel"), "noopener noreferrer");
    assert(!translated.querySelector("[title]"));
    f.document.querySelector("cite a")!.setAttribute("href", "#new");
    assert.equal(rangeStillMatches(range), false);
  } finally { f.close(); }
});

test("citations with names keep their translatable content and unsafe links remain inert", () => {
  const f = setup(`<p>See also <cite><a href="#alice">Alice and Bob</a></cite>
    and <cite>[<a href="javascript:void(0)">1</a>]</cite> for background.</p>`);
  try {
    const range = collectRanges(f.document)[0];
    assert.match(range.translationSource!, /Alice and Bob/);
    const translated = renderInline(f.document, range.inline!, range.translationSource!.replace("Alice and Bob", "二人"))!;
    assert.equal(translated.querySelectorAll("a").length, 1);
    assert.equal(translated.querySelector("a")?.textContent, "二人");
  } finally { f.close(); }
});

test("whole API identifiers in prose can move, expressions and mixed literals cannot", () => {
  for (const [html, allow] of [
    ["Pass <code>Buffer</code> through a <code>stream.Transform</code>.", true],
    ["Compare <code>x</code> &lt; <code>y</code> before sorting.", false],
    ["Type <kbd>Alt</kbd> before <kbd>Enter</kbd>.", false],
    ["Read <code>x + y</code> and return <code>z</code>.", false],
    ["Use <code>clock</code> and the value <math><mi>a</mi></math>.", false],
    ["Call <code>update</code> after <cite>[1]</cite>.", false],
  ] as const) {
    const f = setup(`<p>${html}</p>`);
    try {
      const range = collectRanges(f.document)[0];
      assert.equal(inlineLayout(range.translationSource!,range.inline),allow ? "cc" : undefined,html);
      const out = renderInline(f.document,range.inline!,"先用⟪FOLIO:1⟫处理⟪FOLIO:0⟫。");
      assert.equal(!!out, allow, html);
      if (out) assert.deepEqual([...out.querySelectorAll("code")].map(el=>el.textContent), ["stream.Transform","Buffer"]);
      assert.equal(renderInline(f.document,range.inline!,"重复⟪FOLIO:1⟫⟪FOLIO:1⟫。"),undefined);
    } finally { f.close(); }
  }
});

test("linked author–year citations stay as one leaf with original accessible links", () => {
  const f = setup(`<p>Results <cite>(<a href="#bib-one">Diaz et al., 2012</a>; <a href="#bib-two">Chen, 2008</a>)</cite>
    and <a role="doc-biblioref" href="#bib-three">Zeng, 2021</a> still hold.</p>`);
  try {
    const range = collectRanges(f.document)[0];
    const source = range.translationSource!;
    assert.equal(source, "Results ⟪FOLIO:0⟫ and ⟪FOLIO:1⟫ still hold.");
    const translated = renderInline(f.document, range.inline!, "结果 ⟪FOLIO:0⟫ 与 ⟪FOLIO:1⟫ 仍成立。")!;
    const links = [...translated.querySelectorAll("a")];
    assert.equal(translated.querySelector("cite")?.textContent,"(Diaz et al., 2012; Chen, 2008)");
    assert.deepEqual(links.map(a=>a.hash),["#bib-one","#bib-two","#bib-three"]);
    assert.equal(links[2].textContent, "Zeng, 2021");
  } finally { f.close(); }
});

test("author (year), exponents and indices stay literal even with purely stylistic spans", () => {
  const f = setup(`<p>By <cite><a href="#bib">Morel and Kao (2021)</a></cite>, the H<sub>2</sub>O value is per metre<sup><span class="italic" id="power">−2</span></sup>.</p>`);
  try {
    const [range] = collectRanges(f.document);
    assert.equal(range.translationSource,"By ⟪FOLIO:0⟫, the H⟪FOLIO:1⟫O value is per metre⟪FOLIO:2⟫.");
    const composed = renderInline(f.document,range.inline!,"根据⟪FOLIO:0⟫，H⟪FOLIO:1⟫O 的值以米⟪FOLIO:2⟫为单位。")!;
    assert.equal(composed.querySelector("cite a")?.textContent,"Morel and Kao (2021)");
    assert.equal(composed.querySelector("cite a")?.getAttribute("href")?.endsWith("#bib"),true);
    assert.equal(composed.querySelector("sup")?.textContent,"−2");
    assert.equal(composed.querySelector("sub")?.textContent,"2");
    assert(!composed.querySelector("#power"));
  } finally { f.close(); }
  const g = setup(`<p>See <cite><a href="#n">A note about data (2021)</a></cite> or <sup><a href="#x">2</a></sup>.</p>`);
  try {
    const [range] = collectRanges(g.document);
    assert(range.translationSource?.includes("A note about data (2021)"));
    assert.equal(renderInline(g.document,range.inline!,range.translationSource!)?.querySelectorAll("a").length,2);
  } finally { g.close(); }
});
