import type { HostStatus } from "../shared/protocol.js";
import type { Settings } from "./settings.js";

type Snapshot = { settings: Settings; status: HostStatus };

/** One private snapshot per Host. Concurrent callers share the read, never
 * another caller's cancellation. Stamp-less stores always read fresh. */
export class StatusSnapshot {
  private value?: { stamp: string; snapshot: Snapshot };
  private reading?: Promise<Snapshot>;
  private version = 0;

  constructor(private readonly stamp?: () => string) {}

  invalidate() {
    this.version++;
    this.value = undefined;
  }

  async read(load: () => Promise<Snapshot>) {
    if (!this.stamp) return load();
    for (;;) {
      const stamp = this.stamp();
      if (this.value?.stamp === stamp) return this.value.snapshot;
      if (this.reading) {
        await this.reading;
        continue;
      }
      const version = this.version;
      const read = this.reading = load();
      try {
        const snapshot = await read;
        if (version !== this.version || this.stamp() !== stamp) continue;
        this.value = { stamp, snapshot };
        return snapshot;
      } finally {
        if (this.reading === read) this.reading = undefined;
      }
    }
  }
}
