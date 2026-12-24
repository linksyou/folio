import assert from "node:assert/strict";
import test from "node:test";
import { MatchIndex } from "../src/extension/files/match-index.js";

test("find a specific occurrence even across empty rows and reordered translation updates", () => {
  const counts = [0, 2, 0, 1, 4, 0];
  const matches = new MatchIndex(counts.length, i => counts[i]);
  const expected = () => counts.flatMap((count, index) => Array(count).fill(index));
  function check() {
    assert.equal(matches.total, expected().length);
    assert.equal(matches.locate(-1), undefined);
    assert.equal(matches.locate(matches.total), undefined);
    for (const [position, index] of expected().entries()) {
      assert.deepEqual(matches.locate(position), {
        index, start: expected().indexOf(index), count: counts[index],
      });
    }
  }
  check();
  const snapshot = matches.locate(4);
  counts.splice(0, 6, 3, 0, 0, 2, 4, 1);
  matches.update(new Set([5, 3, 1, 0]));
  check();
  assert.deepEqual(snapshot, { index: 4, start: 3, count: 4 });
  counts.fill(0);
  matches.update(new Set(counts.keys()));
  check();
});

test("one batch of three changed lines reads three lines in a 12,000-paragraph file", () => {
  const calls: number[] = [];
  const matches = new MatchIndex(12_000, i => { calls.push(i); return 1; });
  assert.equal(calls.length, 12_000);
  calls.length = 0;
  matches.update(new Set([11001, 100, 11001, 2]));
  assert.deepEqual(calls, [11001, 100, 2]);
  assert.deepEqual(matches.locate(11_999), { index: 11_999, start: 11_999, count: 1 });
});
