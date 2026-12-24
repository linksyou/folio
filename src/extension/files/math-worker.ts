import { renderToString } from "katex";

// No macros are shared between formulas. Keep expansion and layout work out
// of the reading thread, even for documents from unknown sources.
function typeset(tex: string, displayMode: boolean) {
  if (!tex || tex.length > 4096) return;
  try {
    let restricted = false;
    const result = renderToString(tex, {
      output: "mathml", displayMode, strict: "error",
      // The reader renders the text box as text. The exported TeX stays exact.
      macros: { "\\mbox": "\\text" },
      trust() { restricted = true; return false; },
      throwOnError: true, maxExpand: 150, maxSize: 8,
    });
    return !restricted && result.length <= 80_000 ? result : undefined;
  } catch {
    return;
  }
}

self.onmessage = ({data}:MessageEvent<{ formulas:string[]; block:boolean }>) => {
  self.postMessage(data.formulas.map(tex => typeset(tex, data.block)));
};
