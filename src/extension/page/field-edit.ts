type Field = HTMLInputElement | HTMLTextAreaElement;
interface ValueRange {
  getBoundingClientRect(): DOMRect;
  disconnect?: () => void;
}
type Measurable = Field & { createValueRange?(start: number, end: number): ValueRange };

/** Read selection geometry without copying unselected user text into the DOM.
 * Older engines and collapsed selections anchor to the control. */
function selectedBounds(field: Measurable, start: number, end: number) {
  const box = field.getBoundingClientRect();
  if (!field.createValueRange || start === end) return box;
  let range: ValueRange | undefined;
  try {
    range = field.createValueRange(start,end);
    const rect = range.getBoundingClientRect();
    const left = Math.max(rect.left,box.left), top = Math.max(rect.top,box.top);
    const right = Math.min(rect.right,box.right), bottom = Math.min(rect.bottom,box.bottom);
    const Rect = field.ownerDocument.defaultView?.DOMRect;
    if (Rect && left < right && top < bottom) return new Rect(left,top,right-left,bottom-top);
  } catch { /* Fall back to the control if the editor has been replaced. */ }
  finally { range?.disconnect?.(); }
  return box;
}

export type EditFailure = "原文已变化" | "选区已变化" | "超出字数" | "未替换" | "含有换行";

/** Capture the text AND the selected range. Page handlers can change either
 * synchronously when we focus the control or ask permission to edit it. */
export function fieldEdit(field: Field, allowed: () => boolean) {
  const value = field.value;
  const a = field.selectionStart ?? 0, b = field.selectionEnd ?? 0;
  const start = a !== b ? a : 0, end = a !== b ? b : value.length;
  const text = value.slice(start,end);
  const doc = field.ownerDocument;
  function changed(replacement: string): EditFailure | undefined {
    if (!allowed() || field.value !== value) return "原文已变化";
    if (field.selectionStart !== a || field.selectionEnd !== b) return "选区已变化";
    if (field.localName === "input" && /[\r\n]/u.test(replacement)) return "含有换行";
    if (field.maxLength >= 0 && value.length - text.length + replacement.length > field.maxLength) return "超出字数";
  }

  function replace(translated: string): EditFailure | undefined {
    const replacement = translated.replace(/\r\n?/gu,"\n");
    const stale = changed(replacement);
    if (stale) return stale;
    if (text === replacement) return;
    if (doc.activeElement !== field && !doc.activeElement?.matches("[data-folio-ui=selection]")) return "选区已变化";
    const EditEvent = doc.defaultView?.InputEvent;
    if (!EditEvent) return "未替换";
    field.focus({preventScroll:true});
    const afterFocus = changed(replacement);
    if (afterFocus || doc.activeElement !== field) return afterFocus ?? "未替换";

    const event = { bubbles:true, composed:true, inputType:"insertReplacementText", data:replacement };
    if (!field.dispatchEvent(new EditEvent("beforeinput", {...event, cancelable:true}))) return "未替换";
    const afterHandler = changed(replacement);
    if (afterHandler || doc.activeElement !== field) return afterHandler ?? "未替换";

    // In Chromium, insertText records a native undo entry. Never run a
    // second write when an editor takes over or vetoes the first one.
    if (doc.queryCommandSupported?.("insertText")) {
      field.setSelectionRange(start,end);
      if (!doc.execCommand("insertText", false, replacement)) {
        if (field.value === value && field.selectionStart === start && field.selectionEnd === end)
          field.setSelectionRange(a,b);
        return "未替换";
      }
    } else {
      field.setRangeText(replacement, start, end, "end");
      field.dispatchEvent(new EditEvent("input", event));
    }
  }
  return { text, rect: () => selectedBounds(field,a,b), valid: () => !changed(text), replace };
}
