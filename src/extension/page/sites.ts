/** Only opt into a layout when both the host and its reading landmarks match. */
interface Layout {
  roots: string;
  omit?: string;
  titles?: string;
}

const discussion: Layout = {
  roots: "#question-header h1, .question .s-prose, .answer .s-prose, .comment-copy, .s-post-summary--content-title, .s-post-summary--content-excerpt",
  omit: ".post-signature, .post-menu, .comment-user, .comment-date, .js-voting-container",
  titles: ".s-post-summary--content-title",
};
const feed: Layout = {
  roots: '[data-testid="tweetText"], [data-testid="twitter-article-title"], [data-testid="twitter-article-body"], [data-testid="UserDescription"]',
  omit: '[data-testid="User-Name"], [data-testid="videoPlayer"], [data-testid="tweetTextarea_0"]',
};
const encyclopedia: Layout = {
  roots: "#firstHeading, .mw-parser-output, #mw-content-text",
  omit: ".mw-editsection, .mw-jump-link, .mw-cite-backlink, .reference, .reflist, .navbox, .noprint, .toc, .sistersitebox",
};
const papers: Layout = {
  roots: "article.ltx_document, .ltx_page_content, .leftcolumn .abstract, .leftcolumn .title",
  omit: ".ltx_authors, .ltx_page_header, .ltx_page_footer, .ltx_TOC, .ltx_bibliography, .ltx_tag_equation, .ltx_dates",
};
const publishing: Layout = {
  roots: "article, .available-content, .body.markup",
  omit: ".post-footer, .subscribe-widget, .paywall, .paywall-modal, .post-header .byline, .post-actions, .post-ufi",
};
const layouts: Record<string, Layout> = {
  "arxiv.org": papers,
  "ar5iv.labs.arxiv.org": papers,
  "wikipedia.org": encyclopedia,
  "substack.com": publishing,
  "medium.com": publishing,
  "youtube.com": {
    roots: "ytd-watch-metadata h1, ytd-watch-metadata #description-inline-expander, ytd-comments #content-text, ytd-comment-thread-renderer #content-text",
    omit: "ytd-watch-metadata #expand, ytd-watch-metadata #collapse, ytd-watch-metadata #info, #author-text, #vote-count-middle",
  },
  "meta.discourse.org": {
    roots: "#topic-title h1, .topic-body .cooked, .topic-post .post, .crawler-post .post, article .post",
    omit: ".topic-meta-data, .post-controls, .quote .title, .badge-category, .topic-map",
  },
  "gutenberg.org": {
    roots: "body:has(#pg-header), .chapter",
    omit: "#pg-header, #pg-footer, .pg-boilerplate, .pagenum, .toc, table:has(.pginternal)",
  },
  "sqlite.org": { roots: ".content, .fancy", omit: ".fancy-toc, .fancy-toc1, .fancy-toc2, .fancy-toc3, .nosearch" },
  "docs.python.org": { roots: "div.body, [role=main]", omit: ".headerlink, .sphinxsidebar, .related, .toctree-wrapper" },
  "nodejs.org": { roots: "#apicontent", omit: "#toc, .mark, .srclink, .api_metadata, .signature, .api_stability" },
  "doc.rust-lang.org": { roots: "#mdbook-content main, #content main", omit: ".buttons, .play-button, .result, .chapter-number" },
  "developers.cloudflare.com": { roots: "main .sl-markdown-content, main article", omit: ".sl-heading-wrapper .sl-anchor-link, .expressive-code, starlight-toc" },
  "developer.chrome.com": { roots: ".devsite-article-body, .devsite-page-title", omit: "devsite-code, devsite-toc, .devsite-article-meta, .devsite-page-nav" },
  "w3.org": { roots: "main, body:has(#abstract):has(#sotd)", omit: "#toc, .head details, .issueLabel, .self-link, .dfn-panel, .mdn-anno" },
  "science.nasa.gov": { roots: "main article, main .article-body, main h1, main .entry-content", omit: ".share-links, .author-card, .related-content, .wp-block-social-links" },
  "github.com": {
    roots: 'article.markdown-body, .comment-body, .js-comment-body, .js-issue-title, [data-testid="issue-title"], [data-testid="issue-body"], [data-testid="issue-link"], .discussion-title, .release-entry .markdown-body',
    titles: '[data-testid="issue-link"], .js-issue-title, .discussion-title',
    omit: ".blob-code, .highlight, .js-suggested-changes-blob, .comment-form-textarea, .js-comment-edit, .task-list-item-checkbox, .anchor",
  },
  "news.ycombinator.com": {
    roots: ".titleline, .commtext, .toptext",
    titles: ".titleline",
    omit: ".sitebit, .reply, .comhead, .subtext, .votelinks",
  },
  "stackoverflow.com": discussion,
  "superuser.com": discussion,
  "serverfault.com": discussion,
  "x.com": feed,
  "twitter.com": feed,
  "reddit.com": {
    roots: 'shreddit-post [slot="title"], shreddit-post [slot="text-body"], shreddit-comment [slot="comment"], .thing .usertext-body, .thing a.title',
    titles: 'shreddit-post [slot="title"], .thing a.title',
  },
  "developer.mozilla.org": {
    roots: "main.layout__content:has(.reference-layout__body), main article, main .main-page-content, main .reference-layout__content",
    omit: ".baseline-indicator, .reference-layout__toc, .code-example .example-header, .interactive-example, .document-toc, .notecard .icon, .visually-hidden",
  },
};

export function siteLayout(document: Document): Layout | undefined {
  const host = document.location?.hostname.replace(/^www\./, "") ?? "";
  if (Object.hasOwn(layouts, host)) return layouts[host];
  if (host.endsWith(".wikipedia.org")) return encyclopedia;
  if (host.endsWith(".substack.com") || host.endsWith(".medium.com")) return publishing;
  if (host === "m.youtube.com") return layouts["youtube.com"];
}

// Subtitle text belongs to the opt-in player, never to the page translator.
export const PLAYER_SELECTOR = [
  "video", "audio", "track", ".html5-video-player", ".bpx-player-container", ".ytp-caption-segment",
  ".bpx-player-subtitle-panel-text", ".bili-subtitle-x-subtitle-panel-text", ".vjs-text-track-display",
  ".plyr__captions", ".dplayer-subtitle", "transcript-segment-view-model", "ytd-transcript-segment-renderer",
].join(", ");
