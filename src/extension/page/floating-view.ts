import { readingTheme } from "../theme.js";

// Keep every style within the shadow root. Dock beside the handle and clamp
// the box in CSS so updating a counter never needs a synchronous height read.
const css = readingTheme(".trigger, .badge, .panel") + `
  :host {
    all: initial;
    position: fixed !important; width: 40px !important; height: 40px !important;
    margin: 0 !important; padding: 0 !important; border: 0 !important;
    z-index: 2147483646 !important;
    direction: ltr !important;
    transform: none !important; transition: none !important; animation: none !important;
    opacity: 1 !important;
  }
  :host([hidden]) { display: none !important; }
  @media (max-width: 520px) { :host([data-quick-open]) { display: none !important; } }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .announcement { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(100%); white-space: nowrap; }
  button, summary { font: 500 13px/1.45 var(--text); color: var(--ink); cursor: pointer; }
  button { appearance: none; border: 0; padding: 7px 11px; background: var(--wash); border-radius: var(--radius); min-height: 36px; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button:disabled { opacity: .6; cursor: default; }
  .trigger {
    width: 40px; height: 40px; padding: 6px; display: grid; place-items: center;
    border-radius: 50%; border: 1px solid var(--line); background: var(--paper);
    box-shadow: 0 2px 8px #2618000d; opacity: .88; user-select: none; touch-action: none;
  }
  .trigger svg { width: 19px; height: 23px; display: block; fill: currentColor; pointer-events: none; }
  .trigger circle { fill: var(--action); }
  .trigger[data-status="running"] {
    opacity: .96; border: 2px solid transparent;
    background: linear-gradient(var(--paper) 0 0) padding-box,
      conic-gradient(var(--accent) var(--progress),var(--line) 0) border-box;
  }
  .trigger[aria-busy="true"] { cursor: progress; }
  .trigger[aria-expanded="true"], .trigger:focus-visible { opacity: 1; }
  :host([data-dragging]) .trigger { cursor: grabbing; opacity: 1; }
  .badge {
    position: absolute; right: 46px; top: 3px; max-width: calc(100vw - 82px); overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-variant-numeric: tabular-nums;
    border-radius: 20px; min-height: 34px; background: var(--paper);
    border: 1px solid var(--rule); box-shadow: var(--shadow);
  }
  :host([data-edge="left"]) .badge { right: auto; left: 46px; }
  .trigger[data-status="running"] + .badge {
    width: calc(24px + (var(--digits, 1) * 2 + 2) * 1ch);
  }
  .badge[data-problem="true"] { color: var(--error); background: var(--warning); }
  .panel {
    --gutter: 64px;
    position: fixed; width: min(252px, calc(100vw - var(--gutter) - 14px)); max-height: calc(100dvh - 28px);
    top: var(--anchor); right: var(--gutter);
    transform: translateY(clamp(calc(14px - var(--anchor)), -29px, calc(100dvh - 14px - var(--anchor) - 100%)));
    overflow: auto; overscroll-behavior: contain; padding: 12px 14px 14px; border: 1px solid var(--rule);
    font: 400 13px/1.55 var(--text); border-radius: 12px; background: var(--paper); color: var(--ink);
    box-shadow: var(--shadow);
  }
  :host([data-edge="left"]) .panel { right: auto; left: var(--gutter); }
  .heading { display: flex; gap: 8px; align-items: center; min-height: 34px; padding-right: 64px; }
  .heading strong { font: 700 22px/1 var(--book); letter-spacing: -.9px; }
  .progress { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .close, summary {
    position: absolute; top: 12px; width: 34px; height: 34px; min-height: 34px; border-radius: 50%;
    display: grid; place-items: center; color: var(--muted); padding: 0; background: transparent;
  }
  .close { right: 8px; }
  summary { right: 44px; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::before { content: ""; background: currentColor; width: 3px; height: 3px; border-radius: 50%; box-shadow: -5px 0, 5px 0; }
  details[open] summary { background: var(--tint); color: var(--accent); }
  p { margin: 6px 0 3px; color: var(--ink); overflow-wrap: anywhere; }
  .primary { width: 100%; min-height: 38px; margin-top: 9px; background: var(--action); color: var(--on-action); font-weight: 600; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .actions button { margin-top: 7px; flex-grow: 1; }
  details button { margin-top: 6px; width: 100%; background: transparent; color: var(--muted); }
  /* Keep the tab in the gutter even while hovered or focused. A wider
     transparent hit area is useful on touch screens. Dragging stays free. */
  @media (max-width: 710px) {
    :host(:not([data-dragging])) { width: 24px !important; }
    :host([data-edge="right"]:not([data-dragging])) { right: 0 !important; }
    :host([data-edge="left"]:not([data-dragging])) { left: 0 !important; }
    :host(:not([data-dragging])) .trigger {
      width: 100%; padding: 0; background: transparent; border: 0; box-shadow: none;
      justify-items: end; position: relative;
    }
    :host(:not([data-dragging])) .trigger::before {
      content: ""; position: absolute; width: 18px; inset-block: 0; border: 1px solid var(--rule);
      background: var(--paper); border-radius: 9px 0 0 9px; border-right: 0;
    }
    :host(:not([data-dragging])) .trigger[data-status="running"]::before {
      background: linear-gradient(to top, var(--tint) var(--progress), var(--paper) 0);
      border-color: var(--accent);
    }
    :host(:not([data-dragging])) .trigger svg { width: 12px; position: relative; margin-inline: 3px; }
    :host([data-edge="left"]:not([data-dragging])) .trigger { justify-items: start; }
    :host([data-edge="left"]) .trigger::before { transform: scaleX(-1); }
    .trigger:focus-visible { outline-offset: -2px; }
    .trigger[data-status="running"] + .badge[data-problem="false"] { display: none; }
  }
  @media (max-width: 710px) and (pointer: coarse) {
    :host(:not([data-dragging])) { width: 40px !important; }
  }
  @media (max-width: 300px) {
    .panel { --gutter: 14px; }
    .trigger[aria-expanded="true"] { visibility: hidden; }
    .heading:has(.progress:not([hidden])) strong { display: none; }
  }
  @media (hover:hover) and (pointer:fine) {
    .trigger:hover { opacity: 1; }
    .primary:enabled:hover { background: var(--hover); }
    .close:hover, summary:hover, details button:hover, .actions button:hover { color: var(--accent); background: var(--tint); }
  }
  @media (pointer:coarse) {
    .heading { min-height: 44px; padding-right: 82px; }
    .panel button, summary { min-height: 44px; }
    .close, summary { width: 44px; }
    summary { right: 52px; }
  }
  @media (prefers-reduced-motion:no-preference) {
    .trigger { transition: opacity .16s; }
    .panel button, summary { transition: background-color .14s, color .14s; }
  }
`;

export function floatingView(root: ShadowRoot) {
  root.innerHTML = `<style>${css}</style>
    <button class="trigger" type="button" aria-controls="folio-panel">
      <svg viewBox="0 0 34 42" aria-hidden="true">
        <path d="M1.2 38.4v-1.5c4.7-.6 5.4-1.1 5.4-5.4V9.1c0-4.5-.6-4.9-5.4-5.5V2.2h32.7l.4 10.7h-1.6C30 5.7 27.8 4 21.2 4h-6.1v15.7h3.7c5.1 0 5.9-1.1 6.9-6h1.5v14.1h-1.5c-1-5.3-2.1-6.1-6.9-6.1h-3.7v9.6c0 4.1.9 5 6.5 5.6v1.5Z"/>
        <circle cx="28.5" cy="34.9" r="4.2"/>
      </svg>
    </button>
    <button class="badge" type="button" aria-controls="folio-panel" hidden></button>
    <section class="panel" id="folio-panel" role="region" aria-label="Folio 翻译状态" hidden>
      <div class="heading">
        <strong>Folio</strong><span class="progress"></span>
        <button class="close" type="button" aria-label="关闭翻译面板">
          <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
      <p class="message"></p>
      <button class="primary" type="button"></button>
      <div class="actions">
        <button data-action="retry" type="button"></button>
        <button data-action="restore" type="button">恢复原文</button>
      </div>
      <details>
        <summary aria-label="更多操作" title="更多操作"></summary>
        <button data-action="stop" type="button">停止续译</button>
        <button data-action="retranslate" title="忽略缓存" type="button">重新翻译全文</button>
      </details>
    </section>
    <span class="announcement" role="status" aria-live="polite" aria-atomic="true"></span>`;
}
