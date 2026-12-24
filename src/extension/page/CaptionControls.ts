import { CAPTION_STYLE, captionStyle, defaultCaptions, type CaptionStyle } from "../caption-style.js";
import { saveDisplayMode } from "../display-settings.js";

const css = `
  .tools{position:absolute;left:50%;bottom:calc(100% + 6px);transform:translate(-50%,3px);
    display:flex;align-items:center;gap:3px;padding:4px;border:1px solid #fff2;border-radius:13px;
    background:#211e1bf5;box-shadow:0 3px 16px #0003;opacity:0;pointer-events:none;
    font:500 13px/1 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:white}
  .tools[hidden]{display:none}
  .below{top:calc(100% + 6px)}
  .tools.active,.tools:focus-within{opacity:1;transform:translate(-50%,0);pointer-events:auto}
  button,.tools input{font:inherit;color:inherit;background:none;border:0;cursor:pointer;margin:0;
    box-sizing:border-box;height:30px;border-radius:8px;min-width:30px;padding:0 6px;white-space:nowrap}
  button:hover,button:active{background:#ffffff1f}
  button[aria-pressed=true]{color:#ffb7a0;background:#e46a4926}
  :is(input,button):focus-visible{outline:2px solid #ffb7a0;outline-offset:-1px}
  .tools input{width:64px;padding:0;accent-color:#f99477;margin:0 7px;touch-action:none}
  .handle{cursor:ns-resize;touch-action:none;user-select:none}
  .handle:before{content:"";display:block;width:14px;height:4px;border-block:2px solid #ddd6c8;
    margin:auto;border-radius:1px;box-sizing:content-box}
  @media(prefers-reduced-motion:no-preference){.tools{transition:opacity .12s,transform .12s}}
`;

/** Keep the subtitle itself click-through. Only the small, revealed controls
 * capture gestures. Scrubbing a setting never issues a new translation. */
export class CaptionControls {
  private bar = document.createElement("div");
  private handle = this.button("", "拖动字幕，双击复位");
  private mode = this.button("双语", "显示双语");
  private opacity = document.createElement("input");
  private current = defaultCaptions;
  private height = 0;
  private clearance = 0;
  private timer?: number;
  private frame?: number;
  private drag?: { id:number; y:number; offset:number };
  private events = new AbortController();

  constructor(root:ShadowRoot, private update:(style:CaptionStyle)=>void) {
    const style = document.createElement("style");
    style.textContent = css;
    this.bar.className = "tools";
    this.bar.role = "group";
    this.bar.ariaLabel = "字幕样式";
    const smaller = this.button("A−","减小字幕");
    const larger = this.button("A+","放大字幕");
    this.mode.onclick = e => {
      if (e.isTrusted) void saveDisplayMode(this.mode.ariaPressed==="true" ? "translation-only" : "bilingual").catch(()=>{});
    };
    smaller.onclick = e => { if (e.isTrusted) this.apply({size:this.current.size-10}); };
    larger.onclick = e => { if (e.isTrusted) this.apply({size:this.current.size+10}); };
    const slider = this.opacity;
    slider.type = "range";
    slider.min = "0"; slider.max = "100"; slider.step = "1";
    slider.title = slider.ariaLabel = "背景不透明度";
    slider.oninput = e => { if (e.isTrusted) this.apply({opacity:slider.valueAsNumber}, false); };
    slider.onchange = e => { if (e.isTrusted) this.apply({opacity:slider.valueAsNumber}); };
    this.bindDrag();
    this.bar.append(this.handle, this.mode, smaller, larger, slider);
    root.prepend(style, this.bar);
    const {signal} = this.events;
    this.bar.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Escape") {
        this.cancelDrag();
        if (root.activeElement instanceof HTMLElement) root.activeElement.blur();
        this.reveal(false);
      }
    });
    document.addEventListener("pointermove", e => {
      if (!e.isTrusted || this.drag || (root.host as HTMLElement).hidden || this.frame !== undefined) return;
      const {clientX:x,clientY:y} = e;
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        const r = root.host.getBoundingClientRect();
        const dx = Math.abs(x - r.left - r.width/2);
        const above = Math.max(0,this.clearance-r.height);
        this.reveal(dx <= Math.min(265, r.width/2) && y > r.top-54-above && y < r.bottom+54);
      });
    },{capture:true, passive:true, signal});
    this.bar.onpointerleave = () => {
      if (!this.bar.classList.contains("active")) return;
      if (root.activeElement instanceof HTMLElement && !root.activeElement.matches(":focus-visible")) {
        root.activeElement.blur();
      }
      if (!this.drag) this.reveal(true);
    };
  }

  private button(text:string, title:string) {
    const el = document.createElement("button");
    el.type = "button";
    el.title = el.ariaLabel = title;
    el.textContent = text;
    return el;
  }
  private reveal(value:boolean) {
    clearTimeout(this.timer);
    this.bar.classList.toggle("active", value);
    if (value) this.timer = window.setTimeout(() => {
      if (!this.drag && !this.bar.matches(":hover")) this.bar.classList.remove("active");
    },2200);
  }
  private apply(change:Partial<CaptionStyle>, save=true) {
    const next = this.current = captionStyle({...this.current,...change});
    this.update(next);
    if (save) void chrome.storage.local.set({[CAPTION_STYLE]:next}).catch(()=>{});
  }
  private cancelDrag() {
    if (!this.drag) return;
    const {id, offset} = this.drag;
    this.drag = undefined;
    if (this.handle.hasPointerCapture(id)) this.handle.releasePointerCapture(id);
    this.apply({offset},false);
  }
  private bindDrag() {
    const handle = this.handle;
    handle.className = "handle";
    handle.onpointerdown = e => {
      if (!e.isTrusted || e.button !== 0 || !this.height) return;
      e.preventDefault();
      this.drag = {id:e.pointerId,y:e.clientY,offset:this.current.offset};
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = e => {
      if (!e.isTrusted || !this.drag || this.drag.id !== e.pointerId) return;
      this.apply({offset:this.drag.offset + 100*(this.drag.y-e.clientY)/this.height}, false);
    };
    handle.onpointerup = e => {
      if (!e.isTrusted || this.drag?.id !== e.pointerId) return;
      this.drag = undefined;
      this.apply({});
      this.reveal(true);
    };
    handle.onlostpointercapture = () => this.cancelDrag();
    handle.ondblclick = e => { if (e.isTrusted) this.apply({offset:0}); };
    handle.onkeydown = e => {
      if (!e.isTrusted) return;
      const step = e.key === "ArrowUp" ? 5 : e.key === "ArrowDown" ? -5 : 0;
      if (!step && e.key !== "Home") return;
      e.preventDefault();
      this.apply({offset:step ? this.current.offset + step : 0});
    };
  }

  sync(style:CaptionStyle, bilingual:boolean) {
    this.current = style;
    this.mode.ariaPressed = String(bilingual);
    this.opacity.value = String(style.opacity);
  }
  position(rect:DOMRect, bottom:number, height:number) {
    this.height = rect.height;
    // Do not jump under the pointer when the original line disappears.
    const open = this.bar.matches(".active,:focus-within");
    this.clearance = Math.max(height+6,open ? this.clearance : 0);
    const below = bottom - this.clearance < rect.top + 42;
    this.bar.style.bottom = below ? "auto" : this.clearance+"px";
    this.bar.classList.toggle("below",below);
    this.bar.hidden = rect.width < 255 || rect.height < 130 || (below && rect.bottom-bottom<48);
  }
  remove() {
    this.events.abort();
    clearTimeout(this.timer);
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
  }
}
