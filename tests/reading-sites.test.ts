import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { collectRanges, rangeStillMatches } from "../src/extension/page/extract.js";

const pages: [string, string, string[]][] = [
  ["developer.mozilla.org", '<article><h1>SomeObject</h1><p>Use the <code>SomeObject</code> type.</p><h2>Details</h2></article>', ["Use the SomeObject type.", "Details"]],
  ["en.wikipedia.org", '<h1 id="firstHeading">Geometry</h1><div class="mw-parser-output"><p>A circle is round.</p><div class="navbox">More pages</div><p class="reference">An author</p></div>', ["Geometry", "A circle is round."]],
  ["arxiv.org", '<div class="ltx_page_content"><div class="ltx_authors">Somebody</div><p>The limit exists.</p><div class="ltx_bibliography"><p>Paper one.</p></div></div>', ["The limit exists."]],
  ["on.substack.com", '<article><p>First edition.</p><p class="paywall">Buy now.</p></article>', ["First edition."]],
  ["medium.com", '<article><p>Text to read.</p><p class="post-actions">Share here.</p></article>', ["Text to read."]],
  ["meta.discourse.org", '<div class="topic-body"><div class="cooked"><p>Hello there!</p><p class="post-controls">Like</p></div></div>', ["Hello there!"]],
  ["youtube.com", '<ytd-comments><span id="author-text">Name</span><div id="content-text">Great lecture!</div><transcript-segment-view-model><p>Do not send this.</p></transcript-segment-view-model></ytd-comments>', ["Great lecture!"]],
  ["gutenberg.org", '<div class="chapter"><p>When we arrived.</p><p class="pagenum">Twenty-one</p></div>', ["When we arrived."]],
  ["doc.rust-lang.org", '<div id="mdbook-content"><main><p>Ownership rules.</p><p class="buttons">Copy this block</p></main></div>', ["Ownership rules."]],
  ["docs.python.org", '<div class="body"><h2>Introduction<a class="headerlink">Copy link</a></h2><p>First create a file.</p></div>', ["Introduction", "First create a file."]],
  ["nodejs.org", '<div id="apicontent"><p>Streams provide data.</p><p class="srclink">Source</p></div>', ["Streams provide data."]],
  ["developers.cloudflare.com", '<div class="sl-markdown-content"><p>Use a worker.</p><p class="expressive-code">Runnable code</p></div>', ["Use a worker."]],
  ["github.com", '<h1 class="js-issue-title">Slow builds</h1><div class="comment-body"><p>Retry after a minute.</p><pre>private()</pre><p class="blob-code">secret</p></div>', ["Slow builds", "Retry after a minute."]],
  ["github.com", '<article class="markdown-body"><h2>Usage</h2><p>Run <code>test</code> first.</p><input value="secret"></article>', ["Usage", "Run test first."]],
  ["news.ycombinator.com", '<span class="titleline"><a href="#">A better map</a><span class="sitebit"><a>link.test</a></span></span><div class="commtext">Nice idea.<p>When can we try it?</p><div class="reply">reply</div></div>', ["A better map", "Nice idea.", "When can we try it?"]],
  ["stackoverflow.com", '<div id="question-header"><h1><a href="#">How do I retry?</a></h1></div><div class="answer"><div class="s-prose"><p>Try this instead.</p></div><div class="post-menu">Share</div></div><span class="comment-copy">Thanks!</span>', ["How do I retry?", "Try this instead.", "Thanks!"]],
  ["superuser.com", '<h3 class="s-post-summary--content-title"><a href="/">Power outage</a></h3>', ["Power outage"]],
  ["serverfault.com", '<div class="question"><div class="s-prose"><p>Which disk should I use?</p></div></div>', ["Which disk should I use?"]],
  ["x.com", '<article><div data-testid="User-Name">private</div><div data-testid="tweetText"><span>Well said!</span></div><div data-testid="tweetTextarea_0">my draft</div></article>', ["Well said!"]],
  ["twitter.com", '<div data-testid="twitter-article-body"><p>The train was late.</p><div data-testid="videoPlayer">playing</div></div>', ["The train was late."]],
  ["www.reddit.com", '<shreddit-post><a slot="title">Good news!</a><div slot="text-body"><p>A new release.</p></div></shreddit-post><shreddit-comment><div slot="comment">When?</div></shreddit-comment>', ["Good news!", "A new release.", "When?"]],
  ["developer.mozilla.org", '<article><h1>Promise</h1><section class="document-toc"><p>Jump to section</p></section><p>Read the example below.</p><div class="interactive-example"><p>Secret</p></div></article>', ["Promise", "Read the example below."]],
];
for (const [host, markup, expected] of pages) {
  test(`${host} · ${expected[0]} includes reader text, excludes post controls`, () => {
    const dom = new JSDOM(`<main><p>Unrelated side panels should be ignored in this layout.</p>${markup}</main>`, { url: `https://${host}/` });
    try {
      const ranges = collectRanges(dom.window.document);
      assert.deepEqual(ranges.map(r => r.source), expected);
      for (const r of ranges) assert(rangeStillMatches(r));
    } finally { dom.window.close(); }
  });
}

test("MDN reference pages keep heading and body but skip compatibility controls", () => {
  const dom = new JSDOM('<main class="layout__content"><div class="reference-layout__header"><h1>Promise</h1><details class="baseline-indicator"><p>Hidden baseline</p></details></div><aside>TOC</aside><div class="reference-layout__body"><section><p>Promise represents a pending result.</p><pre>code()</pre></section></div></main>', { url: "https://developer.mozilla.org/en-US/" });
  try { assert.deepEqual(collectRanges(dom.window.document).map(r => r.source), ["Promise", "Promise represents a pending result."]); }
  finally { dom.window.close(); }
});

test("unrecognized or hidden landmarks fall back to the generic reader", () => {
  for (const host of ["github.com", "github.com.example.org", "developer.mozilla.org"]) {
    const dom = new JSDOM('<main><article class="markdown-body" hidden>Not here.</article><p>Content after a layout change.</p><div class="html5-video-player"><p>Captions belong to the player only.</p></div><figcaption>At dawn</figcaption></main>', { url: `https://${host}/` });
    try { assert.deepEqual(collectRanges(dom.window.document).map(r => r.source), ["Content after a layout change.", "At dawn"]); }
    finally { dom.window.close(); }
  }
});

test("a reader range stops matching if it becomes a player caption", () => {
  const dom = new JSDOM('<main><div><p>Words in the article</p></div></main>', { url: "https://example.org/" });
  try {
    const doc = dom.window.document;
    const [range] = collectRanges(doc);
    doc.querySelector("div")!.className = "bpx-player-container";
    assert(!rangeStillMatches(range));
    assert.equal(collectRanges(doc).length, 0);
  } finally { dom.window.close(); }
});
