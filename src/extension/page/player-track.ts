import { CaptionTimeline, jsonTimeline, trackLimit } from "./caption-timeline.js";
import { hasTranscriptAction, TranscriptOpener, panelFor, segments, transcriptTimeline } from "./transcript.js";

type Site = "youtube" | "bilibili";
export function playerSite(url: URL): Site | undefined {
  if (url.protocol !== "https:" || url.port) return;
  if (["www.youtube.com","youtube.com","m.youtube.com"].includes(url.hostname) && url.pathname === "/watch") return "youtube";
  if (["www.bilibili.com","bilibili.com"].includes(url.hostname) && /^\/video\/(?:av|BV)/iu.test(url.pathname)) return "bilibili";
}

/** A time link or playlist parameter can change during playback. Keep the
 * grant limited to this exact watch ID or Bilibili part, never the next video. */
export function sameVideoPage(start: URL, href: string) {
  if (start.href === href) return true;
  const next = new URL(href);
  if (next.origin !== start.origin || next.pathname !== start.pathname) return false;
  switch (playerSite(start)) {
    case "youtube": return !!start.searchParams.get("v") && start.searchParams.get("v") === next.searchParams.get("v");
    case "bilibili": return (start.searchParams.get("p") || "1") === (next.searchParams.get("p") || "1")
      && start.searchParams.get("cid") === next.searchParams.get("cid");
    default: return false;
  }
}

/** Accept only the actual subtitle asset that this player has already loaded.
 * No generated URLs, credentials, redirects or changes to query parameters. */
export function trackAsset(url: URL, page: URL) {
  const site = playerSite(page);
  if (!site || url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return;
  if (site === "youtube") {
    const id = page.searchParams.get("v");
    if (url.origin !== page.origin || url.pathname !== "/api/timedtext" || !id ||
        url.searchParams.get("v") !== id || url.searchParams.get("fmt") !== "json3") return;
    return { site, automatic: url.searchParams.get("kind") === "asr",
      language: url.searchParams.get("tlang") || url.searchParams.get("lang") || undefined };
  }
  if (!["subtitle.bilibili.com","aisubtitle.hdslb.com","i0.hdslb.com","i1.hdslb.com","i2.hdslb.com"].includes(url.hostname)) return;
  if (!/^\/bfs\/(?:subtitle|ai_subtitle)\/[\w/-]+\.json$/iu.test(url.pathname)) return;
  return { site, automatic: url.hostname === "aisubtitle.hdslb.com" };
}

async function read(response: Response) {
  if (!response.ok || Number(response.headers.get("content-length")) > trackLimit || !response.body) return;
  const decoder = new TextDecoder();
  const stream = response.body.getReader();
  let total = 0, result = "";
  try {
    while (true) {
      const {done,value} = await stream.read();
      if (done) return result + decoder.decode();
      if ((total += value.length) > trackLimit) return;
      result += decoder.decode(value, {stream:true});
    }
  } finally { await stream.cancel().catch(() => {}); }
}

/** Scoped to one foreground video. Resource names never leave this module.
 * When the platform exposes no captions, use only the public transcript control
 * or visible player lines. Do not probe a player API or change CC settings. */
export class PlayerTrack {
  private readonly url = new URL(location.href);
  private readonly site = playerSite(this.url);
  private readonly readThrough = new Map<string, number>();
  private selectedAsset?: string;
  private reads = 0;
  private track?: CaptionTimeline;
  private loading?: AbortController;
  private unavailableLanguage?: string;
  private liveWords = false;
  private loadedPanel?: Element;
  private panelObserver?: MutationObserver;
  private nextCheck = 0;
  private canOpen = false;
  private newest = -1;
  private opener = new TranscriptOpener();
  private readonly created = performance.now();

  constructor(private video: HTMLVideoElement, private signal: AbortSignal, private refresh: () => void) {
    if (!this.site || typeof PerformanceObserver === "undefined") return;
    const observer = new PerformanceObserver(list => {
      for (const item of list.getEntries()) this.observe(item);
    });
    // A YouTube asset carries the watch id. Bilibili assets may belong
    // to an earlier episode, so never consume its buffered resource names.
    observer.observe({type:"resource", buffered:this.site === "youtube"});
    signal.addEventListener("abort", () => {
      observer.disconnect();
      this.panelObserver?.disconnect();
      this.loading?.abort();
      this.readThrough.clear();
      this.selectedAsset = undefined;
      this.track = undefined;
    }, {once:true});
  }
  get opening() { return !this.track && this.opener.pending; }
  get canOpenTranscript() { return this.canOpen && !this.track && !this.opening; }
  get current() { return this.track; }
  // A gap after a real line is normal. A new selection must establish its
  // own source before we can treat silence as a gap in that language.
  noteLiveWords() { this.liveWords = true; }
  get waitingForCC() { return !this.liveWords && !this.track && !!this.ccEnabled; }
  get unavailableCC() {
    return !this.track && this.ccEnabled ? this.unavailableLanguage : undefined;
  }
  get missingForeignTrack() {
    return this.track?.source === "transcript" && !!this.ccEnabled && !!this.unavailableLanguage &&
      !/^zh(?:-|$)/iu.test(this.unavailableLanguage);
  }
  get ccEnabled() {
    if (this.site !== "youtube") return;
    const state = this.video.closest(".html5-video-player")?.querySelector(".ytp-subtitles-button")?.ariaPressed;
    if (state === "true" || state === "false") return state === "true";
  }
  get failed() {
    if (this.video.error) return true;
    const player = this.video.closest(".html5-video-player");
    return !!player?.querySelector(".ytp-error")?.getClientRects().length;
  }
  get active() {
    return !this.failed && !this.video.closest(".ad-showing, .ad-interrupting");
  }
  get loginRequired() {
    return this.site === "bilibili" && this.video.closest(".bpx-player-container")
      ?.querySelector(".bpx-player-ctrl-subtitle-box")?.textContent?.includes("登录可享");
  }
  open(manual = true) {
    if (!this.canOpenTranscript || !this.live() || !this.active) return false;
    if (!manual && (this.video.seeking || this.video.ended || !Number.isFinite(this.video.duration) ||
        this.ccEnabled && performance.now() - this.created < 2500)) return false;
    if (!this.opener.open(this.video, manual)) return false;
    this.nextCheck = 0;
    return true;
  }
  private live() {
    return !this.signal.aborted && this.video.isConnected && !document.hidden && sameVideoPage(this.url, location.href);
  }

  private observe(entry: PerformanceEntry) {
    if (!this.live() || entry.startTime < this.newest || this.track?.source === "file" ||
        entry.name.length > 8192 || !/^https:\/\//u.test(entry.name)) return;
    if (!URL.canParse(entry.name) || !this.active || this.loginRequired) return;
    const asset = trackAsset(new URL(entry.name), this.url);
    if (!asset || this.reads >= 24 || (asset.site === "youtube" && !this.ccEnabled)) return;
    // YouTube may reuse the exact URL when the viewer switches back. Ignore
    // our own fetch and repeated entries for the current selection. A new
    // player request after the prior read finished can select that URL again.
    const through = this.readThrough.get(entry.name);
    if (through !== undefined && (asset.site !== "youtube" || this.selectedAsset === entry.name ||
        entry.startTime <= through)) return;
    this.readThrough.set(entry.name, Infinity);
    this.selectedAsset = entry.name;
    this.liveWords = false;
    this.reads++;
    this.newest = entry.startTime;
    this.unavailableLanguage = undefined;
    this.loading?.abort();
    if (this.track?.source === "youtube" && this.track.language !== asset.language) {
      // A newly selected language must not use predictions from the old
      // track while its response is pending or if it is unavailable.
      this.track = undefined;
      this.refresh();
    }
    const request = this.loading = new AbortController();
    const signal = AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
    void fetch(entry.name, {cache:"force-cache", credentials:"omit", referrerPolicy:"no-referrer", redirect:"error", signal})
      .then(read).then(raw => {
        if (!raw || !this.live() || !this.active || this.loginRequired || signal.aborted) return;
        const timeline = jsonTimeline(raw,asset.site,asset.automatic,asset.language);
        if (!timeline) return;
        this.track = timeline;
        this.refresh();
      }).catch(() => { /* Continue with the player's visible words. */ })
      .finally(() => {
        if (this.signal.aborted) return;
        this.readThrough.set(entry.name, performance.now());
        if (request.signal.aborted || asset.site !== "youtube" || !this.live() || !this.active ||
            !this.ccEnabled || this.track?.source === "youtube") return;
        this.unavailableLanguage = asset.language;
        this.refresh();
      });
  }

  select(file?: CaptionTimeline) {
    this.loading?.abort();
    this.opener.cancel();
    this.track = file;
    this.selectedAsset = undefined;
    this.unavailableLanguage = undefined;
    this.panelObserver?.disconnect();
    this.loadedPanel = undefined;
    this.nextCheck = 0;
    this.refresh();
  }
  inspect(time = performance.now()) {
    if (this.track?.source === "file" || !this.live()) return;
    if (this.loginRequired) this.track = undefined;
    if (this.site !== "youtube") return;
    if (this.ccEnabled === false) {
      if (this.selectedAsset) this.loading?.abort();
      this.liveWords = false;
      this.selectedAsset = undefined;
      this.unavailableLanguage = undefined;
    }
    if (this.track?.source === "youtube") {
      // A player rebuild can briefly remove the button. Only an explicit
      // off state retires this selected track.
      if (this.ccEnabled !== false) return;
      this.track = undefined;
    }
    if (this.track && this.loadedPanel?.isConnected) return;
    if (this.nextCheck > time || !this.active) return;
    this.nextCheck = time + (this.opening ? 200 : 900);
    const panel = panelFor(this.video);
    if (!panel) {
      this.opener.advance(this.video);
      this.panelObserver?.disconnect();
      this.loadedPanel = undefined;
      this.canOpen = hasTranscriptAction(this.video);
      return;
    }
    this.opener.cancel();
    this.canOpen = false;
    const lines = segments(panel);
    if (lines.length && Number.isFinite(this.video.duration)) {
      const updated = transcriptTimeline(lines, this.video.duration);
      if (!updated) return;
      const current = this.track;
      if (!current || current.cues.length !== updated.cues.length || updated.cues.some((cue, i) => {
        const prev = current.cues[i];
        return cue.start !== prev.start || cue.end !== prev.end || cue.text !== prev.text;
      })) this.track = updated;
      // Some watch pages append rows in batches. Ignore active-line styling
      // and debounce text changes through the existing inspection interval.
      this.loadedPanel = panel;
      this.panelObserver?.disconnect();
      this.panelObserver = new MutationObserver(() => { this.loadedPanel = undefined; });
      this.panelObserver.observe(panel, { childList:true, characterData:true, subtree:true });
    }
  }
}
