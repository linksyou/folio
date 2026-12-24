import type { ReadingFile } from "./document.js";
import type { ReadingSession } from "../reading-channel.js";
import type { ReadingPassages } from "./reader-passages.js";
import { translateFile } from "./translate.js";

/** A second pass has a readable predecessor. Keep it intact until we have
 * a complete replacement. Partial drafts never enter the saved book. */
export class FileRevision {
  readonly completed = new Map<number,string>();
  private readonly skipped = new Set<number>();
  firstMs?: number;

  constructor(previous: ReadonlyMap<number,string>, corrections: ReadonlyMap<number,string>, readonly sameLanguage:boolean) {
    if (sameLanguage) {
      for (const index of corrections.keys()) {
        const text = previous.get(index);
        if (text !== undefined) this.completed.set(index,text);
      }
    }
  }

  async translate(doc: ReadingFile, session:ReadingSession, polish:boolean, visible:Set<number>,
    current:()=>boolean, progress:()=>void) {
    const start = performance.now();
    await translateFile(doc,session,{
      completed:this.completed, polish, visible, current, retrySingles:false,
      update:(i, _, state) => {
        if (!current()) return;
        if (state === "skipped") this.skipped.add(i);
        if (state === "done") this.firstMs ??= Math.round(performance.now()-start);
        if (state === "done" || state === "skipped") progress();
      },
    });
  }

  apply(view:ReadingPassages, language:string, previous:Map<number,string>, corrections:Map<number,string>) {
    for (const [index,text] of this.completed) {
      const state = this.skipped.has(index) ? "skipped" : "done";
      const row = view.rows[index];
      if (!this.sameLanguage || previous.get(index) !== text || row.dataset.state !== state) {
        view.update(index,text,state,language);
        previous.set(index,text);
      }
      if (!this.sameLanguage && corrections.has(index)) row.removeAttribute("data-edited");
    }
    if (!this.sameLanguage) corrections.clear();
  }
}
