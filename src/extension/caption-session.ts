import { AppError } from "../shared/errors.js";
import { ReadingSession, VIDEO_RESUME, type ReadingPreferences } from "./reading-channel.js";
import { sameVideoPage } from "./page/player-track.js";

/** The page owns playback. Chrome can retire a quiet extension worker during
 * a pause, a long intro or a run of already-translated subtitles. Keep the
 * page state and reopen the channel only when another operation needs it. */
export class CaptionSession {
  private stream: ReadingSession;
  private closed = false;
  readonly ready: Promise<ReadingPreferences>;

  constructor(private name:string, private url:URL) {
    this.stream = new ReadingSession(name);
    this.ready = this.stream.ready;
  }

  permits(name:string) {
    return !this.closed && name === this.name && !document.hidden && sameVideoPage(this.url,location.href);
  }

  private async current() {
    if (!this.permits(this.name)) throw new AppError("CANCELLED", "字幕已停止。");
    if (this.stream.isClosed) this.stream = new ReadingSession(VIDEO_RESUME + this.name);
    const channel = this.stream;
    const settings = await channel.ready;
    const original = await this.ready;
    if (this.stream !== channel || !this.permits(this.name)) throw new AppError("CANCELLED", "字幕已停止。");
    if (settings.revision !== original.revision || settings.target !== original.target) {
      this.close();
      throw new AppError("CONFIG_REQUIRED", "翻译配置已更改，请重新打开字幕。");
    }
    return channel;
  }

  async translate(...args:Parameters<ReadingSession["translate"]>) {
    if (args[3]?.aborted) throw new AppError("CANCELLED", "字幕已停止。");
    return (await this.current()).translate(...args);
  }

  async retryVideo(seconds:number) {
    (await this.current()).retryVideo(seconds);
  }

  close() {
    this.closed = true;
    this.stream.close();
  }
}
