import { pageError } from "../shared/page-feedback.js";
import { publicError } from "../shared/errors.js";
import type { VideoStatus } from "../shared/protocol.js";
import { ReadingSession } from "./reading-channel.js";
import { VideoTranslator } from "./page/VideoTranslator.js";

const scope = globalThis as typeof globalThis & { __folioCaptions?: boolean };
if (!scope.__folioCaptions) {
  scope.__folioCaptions = true;
  let player: VideoTranslator | undefined;
  let connecting: ReadingSession | undefined;
  let last: VideoStatus = { state: "off" };
  const stop = () => {
    connecting?.close();
    connecting = undefined;
    player?.stop();
    player = undefined;
    last = { state: "off" };
  };
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "video.command") return false;
    if (message.action === "stop") stop();
    if (message.action === "start" && message.url === location.href && typeof message.name === "string") {
      stop();
      last = { state: "waiting", message: "正在连接字幕翻译…" };
      const session = connecting = new ReadingSession(message.name, error => {
        if (session === connecting) last = { state: "error", message: pageError(error).message };
        else if (player === owner) player?.stop(pageError(error).message);
      });
      let owner: VideoTranslator | undefined;
      void session.ready.then(() => {
        if (session !== connecting || message.url !== location.href) { session.close(); return; }
        connecting = undefined;
        owner = player = new VideoTranslator(session);
        player.start();
      }).catch(error => {
        if (session === connecting) {
          connecting = undefined;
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
