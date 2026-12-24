import { AppError } from "../shared/errors.js";
import type { TranslationKind, TranslationPriority } from "../shared/protocol.js";
import { validParallelism } from "../shared/capacity.js";

/** Only an explicit throttling response received before streaming is retryable.
 * Billing limits, cancelled work and incomplete generations are never replayed. */
export class Throttled extends AppError {
  constructor(readonly retryAfterMs?: number) {
    super("LIMIT_REACHED", "请求过于频繁，请稍后继续。");
  }
}

export function retryDelay(value: string | null, now = Date.now()) {
  if (!value?.trim()) return;
  const n = /^\d+(?:\.\d+)?$/.test(value.trim()) ? 1000 * Number(value) : Date.parse(value) - now;
  if (Number.isFinite(n)) return Math.max(0, n);
}

interface Waiting {
  priority: number;
  start(): void;
}

// Seeing two open sockets or two quick completions does not prove that the
// decoder can run in parallel. Wait for A → B → A while every slot is streaming.
class StreamWindow {
  private readonly live = new Set<symbol>();
  private last?: symbol;

  track(width: number) {
    const id = Symbol();
    let overlaps = false;
    return {
      report: () => {
        if (this.last && this.last !== id && this.live.has(this.last) && this.live.has(id)
          && this.live.size === width) overlaps = true;
        this.live.add(id);
        this.last = id;
      },
      close: () => this.live.delete(id),
      confirmed: () => overlaps,
    };
  }
}

const noProgress = () => {};

/** One governor per native connection. Visible cues and on-screen work
 * overtake pending background batches without restarting active streams. */
export class RequestQueue {
  private active = 0;
  private waiting: Waiting[] = [];
  private overtakes = 0;
  private initial = 2;
  private ceiling = 2;
  private maximum = 2;
  private probes = new StreamWindow();
  private width = 2;
  private successes = 0;
  private readyAt = 0;
  // Congestion can change several times on the same connection. Only a
  // configuration change invalidates the endpoint behind Retry-After.
  private configuration = 0;
  private epoch = 0;
  private wake?: ReturnType<typeof setTimeout>;

  constructor(maximum = 2) { this.configure(maximum); }

  get limit() { return this.width; }

  configure(initial: number, reset = false, ceiling = initial) {
    if (!validParallelism(initial) || !validParallelism(ceiling) || initial > ceiling) {
      throw new RangeError("Invalid provider parallelism");
    }
    if (!reset && initial === this.initial && ceiling === this.ceiling) return;
    this.configuration++;
    this.ceiling = ceiling;
    this.probes = new StreamWindow();
    this.initial = this.maximum = this.width = initial;
    this.epoch++;
    this.successes = this.readyAt = 0;
    this.pump();
  }

  private pump() {
    clearTimeout(this.wake);
    if (!this.waiting.length) return;
    const wait = this.readyAt - Date.now();
    if (wait > 0) {
      this.wake = setTimeout(() => this.pump(), Math.min(wait, 2_147_483_647));
      return;
    }
    while (this.waiting.length && this.active < this.width) {
      // At most eight overtakes before serving the oldest waiting request.
      const best = this.waiting.reduce((p, entry, i, list) => entry.priority < list[p].priority ? i : p, 0);
      const i = this.overtakes >= 8 ? 0 : best;
      this.overtakes = i === 0 ? 0 : this.overtakes + 1;
      this.waiting.splice(i, 1)[0].start();
    }
  }

  private enter(signal: AbortSignal, priority: number) {
    return new Promise<void>((resolve, reject) => {
      const cancel = () => {
        const index = this.waiting.indexOf(entry);
        if (index >= 0) this.waiting.splice(index, 1);
        if (!this.waiting.length) clearTimeout(this.wake);
        reject(new AppError("CANCELLED", "翻译已停止。"));
      };
      const entry = { priority, start: () => {
        signal.removeEventListener("abort", cancel);
        this.active++;
        resolve();
      } };
      if (signal.aborted) return cancel();
      this.waiting.push(entry);
      signal.addEventListener("abort", cancel, { once: true });
      this.pump();
    });
  }

  async run<T>(signal: AbortSignal, operation: (report: () => void) => Promise<T>,
    priority: TranslationPriority = "prefetch", kind?: TranslationKind): Promise<T> {
    const rank = priority === "visible" ? (kind === "subtitle" ? 0 : 1) : priority === "prefetch" ? 2 : 3;
    const configuration = this.configuration;
    let retry: Throttled | undefined;
    for (let attempt = 0; ; attempt++) {
      await this.enter(signal, rank);
      const epoch = this.epoch;
      const probes = this.probes;
      const probe = this.width === this.maximum && this.maximum < this.ceiling
        ? probes.track(this.width) : undefined;
      try {
        signal.throwIfAborted();
        if (retry && configuration !== this.configuration) throw retry;
        const value = await operation(probe?.report ?? noProgress);
        if (epoch !== this.epoch || signal.aborted) return value;
        if (probes === this.probes && probe?.confirmed()) {
          this.width = this.maximum = Math.min(this.maximum * 2, this.ceiling);
          this.probes = new StreamWindow();
        } else if (this.width < this.maximum && ++this.successes >= this.width * 2) {
          this.width++;
          this.successes = 0;
        }
        return value;
      } catch (error) {
        if (!(error instanceof Throttled) || signal.aborted || configuration !== this.configuration) throw error;
        if (epoch === this.epoch) {
          // Several concurrent 429s belong to one congestion event.
          this.epoch++;
          this.probes = new StreamWindow();
          this.width = Math.max(1, Math.floor(this.width / 2));
          this.successes = 0;
        }
        const delay = Math.max(50, error.retryAfterMs ?? 750 * 2 ** attempt);
        this.readyAt = Math.max(this.readyAt, Date.now() + delay);
        // Never retry past an explicit long pause or keep a video cue waiting.
        if (attempt >= 1 || delay > 8_000 || kind === "subtitle") throw error;
        retry = error;
      } finally {
        probe?.close();
        this.active--;
        this.pump();
      }
    }
  }
}
