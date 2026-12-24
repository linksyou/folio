/** Public URLs only. No authenticated feeds, forms or redirects to other
 * origins. Keep unavailable pages in the report alongside working ones. */
export const samples = [
  ["github", "https://github.com/microsoft/TypeScript", "article.markdown-body"],
  ["hackernews", "https://news.ycombinator.com/", ".titleline"],
  ["mdn", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise", "main article, main.layout__content, main .reference-layout__content, main .main-page-content"],
  ["wikipedia", "https://en.wikipedia.org/wiki/Quadratic_formula", "#mw-content-text, .mw-parser-output"],
  ["arxiv", "https://arxiv.org/html/2503.13150v2", "article.ltx_document, .ltx_page_content, .ltx_para"],
  ["sqlite", "https://www.sqlite.org/atomiccommit.html", "div.content, div.fancy"],
  ["python", "https://docs.python.org/3/tutorial/controlflow.html", "div.body, [role=main]"],
  ["node", "https://nodejs.org/api/stream.html", "#apicontent, #content, main"],
  ["rust", "https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html", "#mdbook-content main, #content main, main"],
  ["cloudflare", "https://developers.cloudflare.com/workers/runtime-apis/streams/", "main .sl-markdown-content, main article, main h1"],
  ["chrome", "https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts", "article, .devsite-article-body"],
  ["w3c", "https://www.w3.org/TR/epub-33/", "main, section, .head h1"],
  ["nasa", "https://science.nasa.gov/missions/webb/3-years-of-science-10-cosmic-surprises-from-nasas-webb-telescope/", "main, article, .article-body"],
  ["gutenberg", "https://www.gutenberg.org/cache/epub/1342/pg1342-images.html", "body > p, .chapter"],
  ["substack", "https://on.substack.com/p/introducing-notes", ".available-content, .body.markup, article"],
  ["medium", "https://medium.com/blog/welcome-to-medium-d21d08e49eea", "article, main section"],
  ["stackoverflow", "https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array", ".s-prose, #question-header"],
  ["reddit", "https://www.reddit.com/r/programming/", "shreddit-post, .thing"],
  ["twitter", "https://x.com/NASA", "[data-testid=tweetText]"],
  ["youtube", "https://www.youtube.com/watch?v=iG9CE55wbtY", "ytd-comments #content-text, ytd-comment-thread-renderer #content-text"],
  ["discourse", "https://meta.discourse.org/t/understanding-discourse-for-new-users/96331", ".cooked, .post, .topic-title"],
] as const;
export type SiteSample = (typeof samples)[number];
