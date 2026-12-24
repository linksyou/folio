import assert from "node:assert/strict";
import { PROTECTED_TOKEN, preservesLayout, preservesProtectedText, type ProtectedText } from "../../src/shared/protected-text.js";

interface Pair {
  id: string;
  source: string;
  markers: ProtectedText[];
  A: string;
  B: string;
}
interface Assignment { id: string; A: string; B: string }
interface Output { id: string; variant: string; text: string; error: string; preserved: boolean }

/** Check the key against the actual returned strings before revealing scores.
 * Count withheld passages against the marker total, even if no output survived. */
export function verifyPairs(pairs: Pair[], keys: Assignment[], raw: Output[]) {
  assert(pairs.length > 0);
  assert.equal(new Set(pairs.map(p => p.id)).size, pairs.length);
  const index = new Map(keys.map(key => [key.id, key]));
  const answers = new Map(raw.map(row => [row.variant + "/" + row.id, row]));
  assert.equal(index.size, keys.length);
  assert.equal(keys.length, pairs.length);
  assert.equal(answers.size, raw.length);
  assert.equal(raw.length, pairs.length * 2);

  function inspect(variant: "baseline" | "candidate") {
    const missing: string[] = [], reordered: string[] = [], damaged: string[] = [];
    let required = 0, preserved = 0, marked = 0, sameOrder = 0;
    for (const pair of pairs) {
      const key = index.get(pair.id);
      assert(key && [key.A,key.B].sort().join("/") === "baseline/candidate");
      const answer = answers.get(variant + "/" + pair.id);
      assert(answer && typeof answer.text === "string");
      assert.equal(answer.text, key.A === variant ? pair.A : pair.B, pair.id + " does not match key");
      assert.equal(answer.preserved, preservesProtectedText(pair.source, answer.text));
      const tokens = pair.source.match(PROTECTED_TOKEN) ?? [];
      assert.deepEqual(tokens, pair.markers.map(marker => marker.token));
      required += tokens.length;
      if (tokens.length) marked++;
      if (answer.error || !answer.text.trim()) {
        missing.push(pair.id);
        continue;
      }
      if (!answer.preserved) {
        damaged.push(pair.id);
        continue;
      }
      if (!tokens.length) continue;
      preserved += tokens.length;
      if (preservesLayout(pair.source,answer.text)) sameOrder++;
      else reordered.push(pair.id);
    }
    return { delivered: pairs.length - missing.length, missing, required, preserved, marked, sameOrder, reordered, damaged };
  }
  return {baseline:inspect("baseline"), candidate:inspect("candidate")};
}

/** Identical translations are a control for judge noise. A failed request
 * cannot be counted as a match even when both variants returned empty text. */
export function partitionReviews<T extends { id: string }>(
  rows: T[], pairs: Pick<Pair, "id" | "A" | "B">[], missing: Set<string>
) {
  const index = new Map(pairs.map(pair => [pair.id, pair]));
  const delivered: T[] = [], changed: T[] = [], identical: T[] = [], incomplete: T[] = [];
  for (const row of rows) {
    const pair = index.get(row.id);
    assert(pair);
    if (missing.has(row.id) || !pair.A.trim() || !pair.B.trim()) {
      incomplete.push(row);
      continue;
    }
    delivered.push(row);
    if (pair.A === pair.B) identical.push(row);
    else changed.push(row);
  }
  return { delivered, changed, identical, incomplete };
}

export type Scores = [number, number, number, number];
export interface ScoreRow { id: string; genre: string; baseline: Scores[]; candidate: Scores[] }

/** Reviewers sometimes score a blank answer as fluent. Show that disagreement
 * alongside the rubric, without changing the raw ballot or filling in a
 * review that failed to parse. */
export function applyMissingRule(rows: ScoreRow[], integrity: ReturnType<typeof verifyPairs>) {
  const missing = {
    baseline: new Set(integrity.baseline.missing), candidate: new Set(integrity.candidate.missing),
  };
  const corrections: { id: string; variant: string; order: number; original: Scores }[] = [];
  const adjusted = rows.map(row => {
    const result = { ...row };
    for (const variant of ["baseline", "candidate"] as const) {
      if (!missing[variant].has(row.id)) continue;
      result[variant] = row[variant].map((original, order): Scores => {
        if (original[3] !== 1 || original.slice(0,3).some(Boolean)) {
          corrections.push({id: row.id, variant, order, original});
        }
        return [0, 0, 0, 1];
      });
    }
    return result;
  });
  return { adjusted, corrections };
}
