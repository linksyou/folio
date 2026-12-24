/** Cached results can settle hundreds of promises before the browser can paint.
 * Share a single break across the workers on this page. A response arriving
 * after a network wait gets a fresh slice instead of another timer. */
export class RenderBudget {
  private start = 0;
  private previous = -Infinity;
  private pending?: Promise<void>;

  constructor(started?: number, now = performance.now()) {
    if (started !== undefined) {
      this.start = started;
      this.previous = now;
    }
  }

  checkpoint(now = performance.now()): Promise<void> | undefined {
    if (this.pending) return this.pending;
    if (now - this.previous > 8) this.start = now;
    this.previous = now;
    if (now - this.start < 8) return;
    return this.pending = yieldToBrowser().then(() => {
      this.pending = undefined;
      this.previous = -Infinity;
    });
  }
}

export function yieldToBrowser(): Promise<void> {
  return globalThis.scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0));
}
