const SCREEN_WAIT_MS = 2_500;

/** Local decoders share inference time between prompt processing and active
 * text. Opening all lanes at the first token can pause the visible paragraph.
 * Every gate has a deadline, including on buffered or stalled responses. */
export class DispatchGroup {
  private readonly waiters = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private lead?: symbol;
  private next?: "lead" | "second";
  private grace = 135;
  private streamed = false;
  private stage: "initial" | "reading" | "drawing" | "open" = "open";
  private prefetchTimer?: ReturnType<typeof setTimeout>;
  private drawing?: number;
  private lastVisibleUpdate = -Infinity;
  private fewestPending = 0;

  constructor(private readonly stagger: boolean, private readonly view?: Window | null,
    private readonly staged = false) {}

  wait() { return new Promise<void>(resolve => this.waiters.add(resolve)); }
  wake() {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }

  get waitingForFirst() { return !!this.lead; }

  sawStream(visible = true) {
    this.streamed = true;
    if (visible && this.staged && this.stage === "reading") this.lastVisibleUpdate = performance.now();
  }

  get drawingScreen() { return this.stage === "drawing"; }

  /** Reserve local decoding for the visible screen. On a cold connection
   * the first token can take longer than the initial dispatch deadline.
   * A cache hit releases immediately, without waiting for a frame. */
  deferPrefetch(visible: number) {
    if (this.stage === "open" || (!this.streamed && !this.staged)) return false;
    if (!visible && (this.stage === "initial" || !this.streamed)) {
      this.resetPrefetch();
      return false;
    }
    // Only a new low count can extend the wait. Replaced paragraphs and
    // repeated wake-ups cannot keep the rest of the article waiting.
    const advancing = this.staged && this.streamed && visible > 0 && visible < this.fewestPending;
    if (this.stage === "initial" || (this.stage === "reading" && advancing)) {
      this.stage = "reading";
      this.fewestPending = visible;
      this.lastVisibleUpdate = -Infinity;
      clearTimeout(this.prefetchTimer);
      this.prefetchTimer = setTimeout(this.checkProgress, SCREEN_WAIT_MS);
    }
    if (this.stage === "reading" && !visible) {
      this.stage = "drawing";
      clearTimeout(this.prefetchTimer);
      // Let scroll events and the final visible write reach the browser
      // before submitting a screenful of speculative prompts.
      this.drawing = this.view?.requestAnimationFrame?.(this.openPrefetch);
      this.prefetchTimer = setTimeout(this.openPrefetch, 40);
    }
    return true;
  }

  // An active local stream can still be writing the last visible words.
  // Each count gets one recheck. No per-token timers, and a single
  // unending stream cannot postpone other work past two windows.
  private checkProgress = () => {
    const remaining = SCREEN_WAIT_MS - (performance.now() - this.lastVisibleUpdate);
    if (remaining > 0) this.prefetchTimer = setTimeout(this.openPrefetch, remaining);
    else this.openPrefetch();
  };

  private resetPrefetch() {
    this.fewestPending = 0;
    this.lastVisibleUpdate = -Infinity;
    clearTimeout(this.prefetchTimer);
    if (this.drawing !== undefined) this.view?.cancelAnimationFrame(this.drawing);
    this.drawing = undefined;
    this.stage = "open";
  }

  private openPrefetch = () => {
    this.resetPrefetch();
    this.wake();
  };

  finish() {
    this.resetPrefetch();
    clearTimeout(this.timer);
    this.lead = this.next = undefined;
    this.wake();
  }

  newScreen(interrupted = false) {
    if (!this.stagger) return;
    this.resetPrefetch();
    this.stage = "initial";
    clearTimeout(this.timer);
    this.lead = undefined;
    this.next = "lead";
    // After a jump the decoder may still be releasing the abandoned requests.
    // An automatic local decoder can spend longer preparing a new prompt
    // than producing its first words. A short deadline prevents a silent
    // endpoint from blocking the rest of the screen indefinitely.
    this.grace = interrupted && this.streamed ? 1_000 : this.staged ? 310 : 135;
  }

  dispatch(visible = true) {
    const phase = this.next;
    this.next = undefined;
    if (!phase || !visible && this.staged) return;
    const token = this.lead = Symbol();
    let growing = false;
    const release = () => {
      if (this.lead !== token) return;
      clearTimeout(this.timer);
      this.lead = undefined;
      if (growing) {
        this.next = "second";
        // Preparing a companion prompt while the first one is decoding
        // can take twice as long. Its first progress still releases at once.
        this.grace = 650;
      }
      this.wake();
    };
    this.timer = setTimeout(release, this.grace);
    return (length?: number) => {
      if (this.lead !== token) return;
      // On completion, or if text already arrived in bulk, do not wait.
      if (!this.staged || phase === "second" || length === undefined || length >= 12) return release();
      // Give the first few words a short head start, then release a second
      // prompt. Never move the deadline on subsequent small chunks.
      if (growing) return;
      growing = true;
      clearTimeout(this.timer);
      this.timer = setTimeout(release, 160);
    };
  }
}
