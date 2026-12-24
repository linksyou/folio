export interface MatchRow {
  index: number;
  start: number;
  count: number;
}

/** offsets[i] is the number of occurrences before paragraph i. A batch of
 * new translations reads only the changed text, then updates integer offsets. */
export class MatchIndex {
  private readonly offsets: Uint32Array;

  constructor(length: number, private count: (index: number) => number) {
    this.offsets = new Uint32Array(length + 1);
    for (let i = 0; i < length; i++) this.offsets[i + 1] = this.offsets[i] + count(i);
  }

  get total() { return this.offsets[this.offsets.length - 1]; }

  row(index: number): MatchRow | undefined {
    const start = this.offsets[index];
    const count = this.offsets[index + 1] - start;
    return count ? { index, start, count } : undefined;
  }

  locate(position: number): MatchRow | undefined {
    if (position < 0 || position >= this.total) return;
    let lo = 0, hi = this.offsets.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (position < this.offsets[mid]) hi = mid;
      else lo = mid;
    }
    return this.row(lo);
  }

  update(changed: ReadonlySet<number>) {
    // Compute the deltas before touching the previous counts.
    const deltas = new Map<number, number>();
    let first = this.offsets.length;
    for (const i of changed) {
      if (i < 0 || i + 1 >= this.offsets.length) continue;
      const diff = this.count(i) - (this.offsets[i + 1] - this.offsets[i]);
      if (!diff) continue;
      deltas.set(i, diff);
      first = Math.min(first, i);
    }
    let delta = 0;
    for (let i = first; i < this.offsets.length - 1; i++) {
      delta += deltas.get(i) ?? 0;
      this.offsets[i + 1] += delta;
    }
  }
}
