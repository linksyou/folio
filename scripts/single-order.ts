/** Successive calls can share a prompt prefix with the previous pair. Check
 * the actual send order before comparing either slot or a sentence's median. */
import assert from "node:assert/strict";

type Time = { total: number; first: number | null };
interface Result extends Time {
  id: string; round: number; variant: "candidate" | "baseline"; paired: boolean; error: string;
}
interface Series { rounds: number; reverse?: boolean; continuous?: boolean }
interface Pair { baseline: Result; candidate: Result; first: Result["variant"] }

export function singlePairs(rows: Result[], { rounds, reverse, continuous }: Series) {
  assert(Number.isSafeInteger(rounds) && rounds > 0);
  const count = rows.length / (2 * rounds);
  assert(Number.isInteger(count) && count > 0);
  const pairs: Pair[] = [];
  for (let i = 0; i < rounds * count; i++) {
    const round = Math.floor(i / count) + 1;
    const index = i % count;
    const offset = continuous ? index : index * 2;
    const start = (round - 1) * 2 * count + offset;
    const left = rows[start], right = rows[start + (continuous ? count : 1)];
    const change = (continuous ? 0 : index) + round + Number(!!reverse);
    const initial = change % 2 ? "baseline" : "candidate";
    assert.equal(left.variant, initial, "Wrong order or reversed series");
    assert.equal(right.variant, initial === "candidate" ? "baseline" : "candidate");
    for (const r of [left, right]) {
      assert.equal(r.id, String(index + 1));
      assert.equal(r.round, round);
      assert.equal(r.paired, rows[offset].paired);
      assert(Number.isFinite(r.total) && r.total >= 0);
      assert(r.first === null || (Number.isFinite(r.first) && r.first >= 0 && r.first <= r.total));
    }
    if (left.paired) pairs.push(initial === "baseline"
      ? { baseline: left, candidate: right, first: initial }
      : { candidate: left, baseline: right, first: initial });
  }
  assert(pairs.length > 0);
  return pairs;
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  return n ? (sorted[(n-1) >> 1] + sorted[n >> 1]) / 2 : null;
}

function compare(pairs: Pair[], key: keyof Time) {
  const times = pairs.flatMap(({ baseline: a, candidate: b }) => {
    const old = a[key], current = b[key];
    if (a.error || b.error || old == null || current == null) return [];
    return [{ old, current, difference: current - old }];
  });
  return {
    paired: times.length, missing: pairs.length - times.length,
    baseline: median(times.map(r => r.old)), candidate: median(times.map(r => r.current)),
    delta: median(times.map(r => r.difference)),
    faster: times.filter(r => r.difference < 0).length, equal: times.filter(r => !r.difference).length,
  };
}

export function summarizeOrder(pairs: Pair[]) {
  const summary = (rows: Pair[]) => ({ first: compare(rows, "first"), total: compare(rows, "total") });
  const oldFirst = pairs.filter(p => p.first === "baseline");
  const newFirst = pairs.filter(p => p.first === "candidate");
  const bySentence = Object.fromEntries([...new Set(pairs.map(p => p.baseline.id))].map(id => {
    const samples = pairs.filter(p => p.baseline.id === id);
    return [id, { baselineFirst: samples.filter(p => p.first === "baseline").length, n: samples.length, ...summary(samples) }];
  }));
  return { all: summary(pairs), baselineFirst: summary(oldFirst), candidateFirst: summary(newFirst), bySentence };
}
