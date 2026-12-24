/** Keep partial measurements, but fail the run after writing its evidence. */
export function articleProblems(row: Record<string,unknown>) {
  const problems: string[] = [];
  if (row.timeout) problems.push("timeout");
  if (row.completed !== 100 || row.full == null) problems.push("incomplete");
  if (row.first == null || row.firstScreen == null) problems.push("missing initial viewport");
  if (row.warm && row.change !== "add" && row.change !== "remove" && row.requests !== 0) problems.push("cache miss");
  if (!row.warm && row.navigation !== "still" && row.jumpText == null) problems.push("missing jump");
  return problems;
}

export function checkArticle(row: Record<string,unknown>) {
  const problems = articleProblems(row);
  if (!problems.length) return;
  console.error(row.variant, row.round, row.warm ? "cached" : "fresh", problems.join(", "));
  process.exitCode = 1;
}

/** A first character can be followed by a long pause. Distinguish a
 * growing preview from a single completed write and from a missing line. */
export function streamTiming(flow: number[][], start: number, done: number) {
  const points = flow.filter(([time]) => time >= start);
  if (!start || !points.length) return { readable: null, gap: null };
  const readable = points.find(([,length]) => length >= 16)?.[0] || done;
  const gaps = points.slice(1).map(([time], i) => time - points[i][0]);
  return { readable:readable >= start ? readable - start : null, gap:gaps.length ? Math.max(...gaps) : null };
}
