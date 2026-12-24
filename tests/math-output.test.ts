import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderToString } from "katex";
import { mathNode, mathPieces, reorderedMath } from "../src/extension/files/math-output.js";
import { markdownFile } from "../src/extension/files/markdown.js";

test("reader typesets original AST math leaves and never guesses from code, prose or model text",()=>{
  const [p, code, block] = markdownFile([
    "Read $p_0$ and `$raw$` after viewing $t$.", "```\n$code$\n```", "$$\nq=mt\n$$",
  ].join("\n\n")).passages;
  const [a,b,c] = p.protected.map(t=>t.token);
  assert.deepEqual(p.math,[a,c]);
  assert.equal(code.math,undefined);
  assert.deepEqual(mathPieces(block,block.input),[{tex:"q=mt"}]);
  const prose = "译文 $new$ ";
  assert.deepEqual(mathPieces(p,prose+c+"、"+b+"，"+a),[prose,{tex:"t"},"、","$raw$","，",{tex:"p_0"}]);
});

test("import only MathML structure and plain text, with no external content or inherited provider styling",()=>{
  const dom = new JSDOM("");
  const saved = { DOMParser:globalThis.DOMParser, document:globalThis.document };
  try {
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.document = dom.window.document;
    const result = renderToString("\\frac{1}{2}+x^2", { output:"mathml" });
    const math = mathNode(result);
    assert(math && math.querySelector("mfrac") && math.querySelector("msup"));
    assert.equal(math.ownerDocument,document);
    assert.equal(math.querySelector("annotation")?.textContent,"\\frac{1}{2}+x^2");
    const xml = (content:string)=>`<span><math xmlns="http://www.w3.org/1998/Math/MathML">${content}</math></span>`;
    assert(!mathNode("<span><math>broken"));
    assert(!mathNode("<span><math/></span>"));
    assert(!mathNode(xml("<img/>")));
    assert(!mathNode(xml('<mi xmlns="http://www.w3.org/1999/xhtml">f</mi>')));
    const formula = mathNode(xml('<mi href="https://invalid.test/" style="color:blue" id="example">x</mi>'));
    assert.deepEqual(formula?.querySelector("mi")?.getAttributeNames(),[]);
  } finally {
    Object.assign(globalThis,saved);
    dom.window.close();
  }
});

test("review spots changes by formula occurrence only in independent, complete math passages", () => {
  const [p, link] = markdownFile("Compare $x$ with $y$ and $x$.\n\nWith $x$ see [link](/x) and $y$.").passages;
  const [a, b, c] = p.protected.map(item => item.token);
  assert(!reorderedMath(p, a + b + c));
  assert(reorderedMath(p, c + b + a));
  assert(!reorderedMath(p, b + a));
  assert(!reorderedMath(link, link.protected.map(item => item.token).reverse().join("")));
});
