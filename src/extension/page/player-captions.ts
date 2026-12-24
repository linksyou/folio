// Only read caption text in the selected player's own subtree. Never observe
// the page body, intercept network traffic or change site caption preferences.
const playerRoot = ".html5-video-player,.bpx-player-container,.video-js,.plyr,.dplayer";
const lines = ".ytp-caption-segment,.bpx-player-subtitle-panel-text,.bili-subtitle-x-subtitle-panel-text,.vjs-text-track-cue,.plyr__caption,.dplayer-subtitle>p";
const boxes = ".caption-window,.ytp-caption-window-container,.bpx-player-subtitle-wrap,.vjs-text-track-display,.plyr__captions,.dplayer-subtitle";
const captions = lines + "," + boxes;

export function playerSubtitle(video: HTMLVideoElement) {
  const player = video.closest(playerRoot);
  if (!player) return;
  // The Bilibili overlay doubles as a preview in the player settings.
  if (player.matches(".bpx-player-container") && (
    player.querySelector(".bpx-player-ctrl-subtitle-box")?.textContent?.includes("登录可享") ||
    player.querySelector(".bili-subtitle-x-setting")?.getClientRects().length
  )) return;
  const nodes = [...player.querySelectorAll(lines)].filter(node =>
    node.closest(playerRoot) === player && !node.closest('[aria-hidden="true"],[hidden],[data-folio-ui],.bpx-player-control-wrap,.bpx-player-ctrl-subtitle,.bpx-player-ctrl-setting,.ytp-settings-menu,.bili-subtitle-x-setting')
    && node.getClientRects().length && getComputedStyle(node).visibility === "visible"
    && (!node.checkVisibility || node.checkVisibility({ opacityProperty: true })));
  const text = nodes.map(node => node.textContent?.trim()).filter(Boolean).join(" ");
  if (text) return { text, native: true, element: nodes[0] };
}

export function watchPlayer(video: HTMLVideoElement, refresh: () => void, signal: AbortSignal) {
  const player = video.closest(playerRoot);
  if (!player) return;
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      const target = change.target instanceof Element ? change.target : change.target.parentElement;
      if (target?.closest(captions) || [...change.addedNodes, ...change.removedNodes].some(
        node => node instanceof Element && node.matches(captions))) {
        refresh();
        return;
      }
    }
  });
  observer.observe(player, { subtree: true, childList: true, characterData: true });
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
}
