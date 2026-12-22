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
const layouts: Record<string, Layout> = {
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
  return Object.hasOwn(layouts, host) ? layouts[host] : undefined;
}

// Subtitle text belongs to the opt-in player, never to the page translator.
export const PLAYER_SELECTOR = "video, audio, track, .html5-video-player, .bpx-player-container, .ytp-caption-segment, .bpx-player-subtitle-panel-text, .vjs-text-track-display";
