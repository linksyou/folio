import { summarizePerformance, type PerformanceTrace, type Metric } from "../shared/performance-report.js";
import { renderShortcuts } from "./shortcuts.js";
import { required, send, announce } from "./ui.js";
import { pageError } from "../shared/page-feedback.js";

function duration(value: Metric) {
  if (value.ms === null) return value.status === "censored" ? "已中断" : "未记录";
  return value.ms < 1000 ? `${Math.round(value.ms)} ms` : `${(value.ms / 1000).toFixed(2)} s`;
}

export function diagnosticsPanel(notify: (message:string) => void) {
  const more = required<HTMLDetailsElement>("more");
  const metrics = required<HTMLParagraphElement>("metrics");
  let metricsRevision = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;

  function refresh(running = false) {
    if (pending && running) return;
    clearTimeout(pending);
    pending = undefined;
    if (!more.open) { metricsRevision++; return; }
    if (running) {
      pending = setTimeout(() => {
        pending = undefined;
        void showMetrics();
      }, 450);
    } else void showMetrics();
  }

  async function showMetrics() {
    if (!more.open) return;
    const revision = ++metricsRevision;
    try {
      const reply = await send<PerformanceTrace>({ type: "diagnostics.get" });
      if (revision !== metricsRevision || !more.open) return;
      const jobId = reply.ok && reply.result.page?.findLast(e => e.stage === "session.start")?.jobId;
      if (!reply.ok || !jobId) { metrics.hidden = true; return; }
      const report = summarizePerformance(reply.result, { jobId });
      const { clickToFirstVisible, clickToFirstScreen, firstScreen } = report.metrics;
      const initial = report.reading.find(cohort => !cohort.fromScroll);
      const first = clickToFirstVisible.ms !== null
        ? `点击到首段 ${duration(clickToFirstVisible)} · 到首屏 ${duration(clickToFirstScreen)}`
        : `首段 ${initial ? duration(initial.firstVisible) : "未记录"} · 首屏完成 ${duration(firstScreen)}`;
      const count = report.coverage.totalRequests;
      announce(metrics, first + (count === null ? "" : ` · ${count} 次请求`));
      metrics.hidden = false;
    } catch { if (revision === metricsRevision) metrics.hidden = true; }
  }
  more.ontoggle = () => {
    refresh();
    if (more.open) void renderShortcuts();
    if (more.open) requestAnimationFrame(() => more.scrollIntoView({ block: "nearest" }));
  };

  required<HTMLButtonElement>("export-diagnostics").addEventListener("click", () => {
    void send<unknown>({ type: "diagnostics.get" }).then((response) => {
      if (!response.ok) { notify(pageError(response.error).message); return; }
      const url = URL.createObjectURL(new Blob([JSON.stringify(response.result, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "folio-performance.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  });

  return { refresh };
}
