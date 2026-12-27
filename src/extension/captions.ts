import { SITE_PREFS, sitePreference } from "./site-preferences.js";
import { pageError } from "../shared/page-feedback.js";
import { publicError } from "../shared/errors.js";
import type { VideoStatus } from "../shared/protocol.js";
import { CaptionSession } from "./caption-session.js";
import { DISPLAY_STORAGE_KEY, readDisplayMode } from "./display-settings.js";
import { localTimeline } from "./page/caption-timeline.js";
import { sameVideoPage } from "./page/player-track.js";
import { VideoTranslator } from "./page/VideoTranslator.js";

const scope = globalThis as typeof globalThis & { __folioCaptions?: boolean };
if (!scope.__folioCaptions) {
  scope.__folioCaptions = true;
  let player: VideoTranslator | undefined;
  let channel: CaptionSession | undefined;
  let last: VideoStatus = { state: "off" };
  const stop = () => {
    channel?.close();
    channel = undefined;
    player?.stop();
    player = undefined;
    last = { state: "off" };
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SITE_PREFS] && sitePreference(changes[SITE_PREFS].newValue, location.origin).blocked) stop();
    if (changes[DISPLAY_STORAGE_KEY]) {
      player?.setBilingual(changes[DISPLAY_STORAGE_KEY].newValue !== "translation-only");
    }
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "video.command") return false;
    if (message.action === "resume") {
      // The worker challenges the same isolated document, never the web page.
      respond(!sender.tab && !!player && channel?.permits(message.name) === true);
      return false;
    }
    if (message.action === "stop") stop();
    if (player && message.url === location.href) {
      if (message.action === "transcript") player.useTranscript();
      if (message.action === "source") player.chooseSource();
      if (message.action === "detach") player.setTrack();
      if (message.action === "attach") {
        try { player.setTrack(localTimeline(message.text,message.format)); }
        catch { respond({...player.status(), message:"请检查字幕格式"}); return false; }
      }
    }
    if (message.action === "start" && message.url === location.href && typeof message.name === "string") {
      stop();
      last = { state: "waiting", message: "正在连接字幕翻译…" };
      const session = channel = new CaptionSession(message.name, new URL(message.url));
      void Promise.all([session.ready, readDisplayMode().catch(() => undefined)]).then(([prefs, mode]) => {
        if (session !== channel) { session.close(); return; }
        if (!sameVideoPage(new URL(message.url), location.href)) {
          channel = undefined;
          session.close();
          last = { state:"off" };
          return;
        }
        player = new VideoTranslator(session, prefs.target, mode !== "translation-only");
        player.start();
      }).catch(error => {
        if (session === channel) {
          channel = undefined;
          session.close();
          last = { state: "error", message: pageError(publicError(error)).message };
        }
      }).finally(() => respond(player?.status() ?? last));
      return true;
    }
    respond(player?.status() ?? last);
    return false;
  });
  window.addEventListener("pagehide", stop);
}
