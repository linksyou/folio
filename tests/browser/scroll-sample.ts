/** Called inside the page. Preserve the browser's frame pacing and raw samples. */
export async function sampleScroll() {
  if (document.visibilityState !== "visible") throw Error("Scroll test is in a background tab");
  if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) throw Error("Long tasks unavailable");
  await document.fonts.ready;
  window.scrollTo(0, 0);
  for (let n = 0; n < 3; ++n) await new Promise(requestAnimationFrame);
  const tasks: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(entries => tasks.push(...entries.getEntries()));
  observer.observe({ type: "longtask" });
  try {
    const times = [performance.now()];
    const positions: number[] = [];
    // Read a few screens, jump, then read back up. One update per real frame.
    for (let step = 1; step <= 144; ++step) {
      const target = step <= 72 ? step * 48 : 36_000 - (step - 73) * 48;
      window.scrollTo(0, target);
      await new Promise(requestAnimationFrame);
      times.push(performance.now());
      positions.push(window.scrollY);
    }
    for (let n = 0; n < 2; ++n) await new Promise(requestAnimationFrame);
    tasks.push(...observer.takeRecords());
    if (Math.max(...positions) < 35_000) throw Error("The sample did not reach the second viewport");
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    return {
      scale: devicePixelRatio, width: innerWidth, height: innerHeight, positions, gaps,
      fps: gaps.length * 1000 / (times.at(-1)! - times[0]),
      longTasks: tasks.filter(t => t.startTime >= times[0] && t.startTime < times.at(-1)!).map(t => t.duration),
    };
  } finally {
    observer.disconnect();
    window.scrollTo(0, 0);
  }
}
