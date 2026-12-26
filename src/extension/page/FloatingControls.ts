import { floatingView } from "./floating-view.js";
import type { PageAction, PageState, Result } from "../../shared/protocol.js";
import { pageError, pageFeedback } from "../../shared/page-feedback.js";

export interface FloatingPosition { edge: "left" | "right"; ratio: number }
export interface FloatingControlsCallbacks {
  action(action: PageAction): Promise<Result<PageState> | void>;
  openSettings?(): Promise<unknown>;
  savePosition?(position: FloatingPosition): Promise<unknown>;
}

const BUTTON_SIZE = 40;
const MARGIN = 14;

/** Fixed, non-modal controls; never insert feedback into the article's layout. */
export class FloatingControls {
  private readonly host: HTMLDivElement;
  private readonly trigger: HTMLButtonElement;
  private readonly announcement: HTMLSpanElement;
  private readonly badge: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly more: HTMLDetailsElement;
  private readonly message: HTMLElement;
  private readonly progress: HTMLElement;
  private readonly primary: HTMLButtonElement;
  private panelOpen = false;
  private failureKey = "";
  private readonly view: Window;
  private state: PageState = { status: "idle", total: 0, completed: 0, failed: 0, message: "" };
  private stateRevision = 0;
  private position: FloatingPosition = { edge: "right", ratio: .55 };
  private pending = false;
  private disposed = false;
  private enabled = true;
  private top = 0;
  private suppressClick = false;
  private suppressTimer: number | undefined;
  private drag: { id: number; x: number; y: number; top: number; moved: boolean } | undefined;
  private readonly cleanup: Array<() => void> = [];

  constructor(document: Document, private readonly callbacks: FloatingControlsCallbacks) {
    if (!document.defaultView) throw new Error("Floating controls require a document window");
    this.view = document.defaultView;
    this.host = document.createElement("div");
    this.host.dataset.folioUi = "floating";
    const root = this.host.attachShadow({ mode: "open" });
    floatingView(root);
    this.more = root.querySelector("details")!;
    this.trigger = root.querySelector(".trigger")!;
    this.badge = root.querySelector(".badge")!;
    this.panel = root.querySelector(".panel")!;
    this.message = root.querySelector(".message")!;
    this.progress = root.querySelector(".progress")!;
    this.primary = root.querySelector(".primary")!;
    this.announcement = root.querySelector(".announcement")!;
    this.listen(this.trigger, "click", (event) => {
      if (this.suppressClick && (event as MouseEvent).detail !== 0) return;
      if (this.state.status === "idle" && !this.pending) void this.perform("start");
      else this.setPanelOpen(!this.panelOpen);
    });
    this.listen(this.badge, "click", () => this.setPanelOpen(!this.panelOpen));
    this.listen(root.querySelector(".close")!, "click", () => this.setPanelOpen(false));
    this.listen(this.primary, "click", () => void this.perform(pageFeedback(this.state).primary));
    const dismissOutside = (event: Event) => {
      if (this.panelOpen && !event.composedPath().includes(this.host)) this.setPanelOpen(false, false);
    };
    this.listen(document, "pointerdown", dismissOutside, true);
    this.listen(document, "focusin", dismissOutside, true);
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-action]")) {
      this.listen(button, "click", () => void this.perform(button.dataset.action as PageAction));
    }
    this.listen(this.host, "keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape" && this.panelOpen) {
        event.stopPropagation();
        if (this.more.open) {
          this.more.open = false;
          this.more.querySelector("summary")!.focus({ preventScroll: true });
        } else this.setPanelOpen(false);
      }
    });
    this.listen(this.trigger, "pointerdown", (event) => this.startDrag(event as PointerEvent));
    this.listen(this.view, "pointermove", (event) => this.moveDrag(event as PointerEvent));
    this.listen(this.view, "pointerup", (event) => this.finishDrag(event as PointerEvent));
    this.listen(this.view, "pointercancel", (event) => this.finishDrag(event as PointerEvent, true));
    this.listen(this.view, "resize", () => this.layout());
    document.documentElement.append(this.host);
    this.layout();
    this.render();
  }

  update(state: PageState): void {
    if (this.disposed) return;
    this.stateRevision += 1;
    this.state = { ...state };
    const feedback = pageFeedback(state);
    // Keep partial results readable. Only a blocked session needs attention
    // without an explicit click, and stopping must never open the panel.
    const blocked = state.status === "paused" || state.status === "error" || state.status === "failed";
    const key = blocked ? `${state.status}:${state.error?.code}` : "";
    if (key && key !== this.failureKey && !feedback.working) this.panelOpen = true;
    if (!feedback.working) this.failureKey = key;
    if (state.status === "idle") { this.panelOpen = false; this.failureKey = ""; }
    this.render();
  }

  setQuickOpen(open: boolean) {
    if (open && this.panelOpen) this.setPanelOpen(false, false);
    this.host.toggleAttribute("data-quick-open", open);
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    if (!enabled && this.panelOpen) this.setPanelOpen(false, false);
    this.host.hidden = !enabled;
  }

  setPosition(position: FloatingPosition): void {
    if (this.disposed) return;
    this.position = {
      edge: position.edge === "left" ? "left" : "right",
      ratio: Number.isFinite(position.ratio) ? Math.max(0, Math.min(1, position.ratio)) : .55,
    };
    this.layout();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cleanup of this.cleanup) cleanup();
    if (this.suppressTimer !== undefined) this.view.clearTimeout(this.suppressTimer);
    this.host.remove();
  }

  private listen(target: EventTarget, type: string, listener: EventListener, capture = false): void {
    target.addEventListener(type, listener, capture);
    this.cleanup.push(() => target.removeEventListener(type, listener, capture));
  }

  private setPanelOpen(open: boolean, restoreFocus = true): void {
    const ownedFocus = this.panel.contains(this.host.shadowRoot!.activeElement);
    this.panelOpen = open;
    this.render();
    if (open) this.primary.focus({ preventScroll: true });
    else if (restoreFocus && ownedFocus) this.trigger.focus({ preventScroll: true });
  }

  private render(): void {
    const feedback = pageFeedback(this.state);
    const label = this.state.status === "idle" ? "翻译此页" : "查看翻译状态";
    this.trigger.dataset.status = this.state.status;
    this.trigger.setAttribute("aria-label", label);
    this.trigger.setAttribute("aria-expanded", String(this.panelOpen));
    this.trigger.setAttribute("aria-busy", String(this.pending));
    const { total, completed, failed, skipped = 0 } = this.state;
    const count = total > skipped ? `${completed} / ${total-skipped}` : "";
    this.trigger.style.setProperty("--progress", total ? (completed + skipped) / total * 100 + "%" : "0%");
    // Native titles restart their hover timer on every progress tick. Keep
    // status in the live region and reserve the final counter width instead.
    if (feedback.working) {
      const digits = String(Math.max(1, total - skipped)).length;
      this.badge.style.setProperty("--digits", String(digits));
    }
    this.badge.hidden = this.panelOpen || !feedback.problem && !feedback.working;
    const badge = feedback.working ? count : failed ? `${failed} 段失败` : "翻译受阻";
    if (this.badge.textContent !== badge) this.badge.textContent = badge;
    this.badge.dataset.problem = String(feedback.problem);
    this.badge.setAttribute("aria-expanded", String(this.panelOpen));
    this.panel.hidden = !this.panelOpen;
    if (!this.panelOpen || feedback.working) this.more.open = false;
    const announcement = feedback.working ? feedback.progress : feedback.message;
    if (this.announcement.textContent !== announcement) this.announcement.textContent = announcement;
    if (!this.panelOpen) return;
    this.message.hidden = !feedback.problem && (feedback.working || !!completed);
    this.message.textContent = this.state.error ? pageError(this.state.error).message : feedback.message;
    this.progress.textContent = count;
    this.progress.hidden = !total;
    this.primary.textContent = feedback.label;
    this.primary.disabled = this.pending;
    // When every paragraph has failed, the original is still on screen.
    // Retain the reset action, but make space for the actionable error.
    const reset = this.panel.querySelector<HTMLButtonElement>('[data-action="restore"]')!;
    const secondary = this.panel.querySelector<HTMLElement>(".actions")!;
    const slot = feedback.problem && !feedback.working && !completed ? this.more : secondary;
    if (reset.parentElement !== slot) slot.append(reset);
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>("[data-action]")) {
      const action = button.dataset.action;
      button.disabled = this.pending;
      button.hidden = action === feedback.primary;
      if (action === "retry") {
        button.hidden = !feedback.settings || feedback.working;
        button.textContent = feedback.retryLabel;
      }
      if (action === "restore") button.hidden ||= this.state.total === 0;
      if (action === "stop") button.hidden ||= !feedback.stoppable;
      if (action === "retranslate") button.disabled ||= feedback.working;
    }
    this.more.hidden = this.state.total === 0 || feedback.working;
    this.layout();
  }

  private async perform(action: PageAction | "settings"): Promise<void> {
    if (this.pending || this.disposed || !this.enabled) return;
    const revision = this.stateRevision;
    this.pending = true;
    this.announcement.textContent = "";
    this.render();
    try {
      if (action === "settings") {
        await this.callbacks.openSettings?.();
        return;
      }
      const result = await this.callbacks.action(action);
      if (this.disposed) return;
      if (result?.ok && revision === this.stateRevision) this.update(result.result);
      else if (result && !result.ok && revision === this.stateRevision) this.showError(result.error.code);
    } catch {
      if (!this.disposed && revision === this.stateRevision) this.showError("EXTENSION_ERROR");
    } finally {
      this.pending = false;
      if (!this.disposed) this.render();
    }
  }

  private showError(code: string): void {
    this.update({ ...this.state, status: "paused", continuing: false, error: pageError({ code }) });
  }

  private layout(): void {
    const span = Math.max(0, this.view.innerHeight - BUTTON_SIZE - MARGIN * 2);
    this.top = MARGIN + this.position.ratio * span;
    this.host.dataset.edge = this.position.edge;
    this.host.style.setProperty("top", `${this.top}px`, "important");
    this.host.style.setProperty("left", this.position.edge === "left" ? `${MARGIN}px` : "auto", "important");
    this.host.style.setProperty("right", this.position.edge === "right" ? `${MARGIN}px` : "auto", "important");
    if (!this.panelOpen) return;
    this.panel.style.setProperty("--anchor", `${this.top + BUTTON_SIZE / 2}px`);
  }

  private startDrag(event: PointerEvent): void {
    if (event.button !== 0 || this.disposed || !this.enabled) return;
    this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, top: this.top, moved: false };
    this.trigger.setPointerCapture?.(event.pointerId);
  }

  private moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.moved = true;
    event.preventDefault();
    this.host.dataset.dragging = "";
    this.top = Math.max(MARGIN, Math.min(this.view.innerHeight - BUTTON_SIZE - MARGIN, drag.top + event.clientY - drag.y));
    const left = Math.max(MARGIN, Math.min(this.view.innerWidth - BUTTON_SIZE - MARGIN, event.clientX - BUTTON_SIZE / 2));
    this.host.style.setProperty("top", `${this.top}px`, "important");
    this.host.style.setProperty("left", `${left}px`, "important");
    this.host.style.setProperty("right", "auto", "important");
  }

  private finishDrag(event: PointerEvent, cancelled = false): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.id) return;
    this.drag = undefined;
    delete this.host.dataset.dragging;
    if (this.trigger.hasPointerCapture?.(event.pointerId)) this.trigger.releasePointerCapture(event.pointerId);
    if (cancelled || !drag.moved) { this.layout(); return; }
    this.suppressClick = true;
    this.suppressTimer = this.view.setTimeout(() => { this.suppressClick = false; }, 0);
    const span = Math.max(1, this.view.innerHeight - BUTTON_SIZE - MARGIN * 2);
    this.setPosition({ edge: event.clientX < this.view.innerWidth / 2 ? "left" : "right", ratio: (this.top - MARGIN) / span });
    void this.callbacks.savePosition?.({ ...this.position }).catch(() => {});
  }
}
