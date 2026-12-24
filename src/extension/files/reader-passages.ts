import { reorderedMath } from "./math-output.js";
import { showLine } from "./reader-inline.js";
import { readerMath } from "./reader-math.js";
import { required } from "../ui.js";
import { displayText, readingSource, type ReadingFile } from "./document.js";

const groupSize = 32;

function cueTime(seconds: number) {
  const clock = [Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  if (seconds >= 3600) clock.unshift(Math.floor(seconds / 3600));
  return clock.map(n => String(n).padStart(2, "0")).join(":");
}

/** A large book stays searchable by the browser. Only nearby groups need
 * row-level observation for translation priority. Output nodes are created
 * on first use, so previewing doesn't allocate a second empty book. */
export function readingPassages(article: HTMLElement, seek: (index: number) => void, retry: (index: number) => void) {
  const math = readerMath();
  const rows: HTMLElement[] = [];
  const sources: HTMLElement[] = [];
  const outputs: (HTMLElement | undefined)[] = [];
  const visible = new Set<number>();
  const previews = new Set<number>();
  const moved = new Set<number>();
  const failures = new Map<number, string>();
  const retryAction = required<HTMLTemplateElement>("retry-action");
  const editAction = required<HTMLTemplateElement>("edit-action");
  let doc: ReadingFile;
  const locations: HTMLButtonElement[] = [];
  const observed = new Set<Element>();
  const listeners = new Set<() => void>();
  const onVisibility = (callback: () => void) => listeners.add(callback);
  const rowObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const i = Number((entry.target as HTMLElement).dataset.index);
      if (!observed.has(entry.target)) continue;
      if (entry.isIntersecting) visible.add(i);
      else visible.delete(i);
    }
    for (const listener of listeners) listener();
  });
  function addEditor(row: HTMLElement, index: number) {
    const action = row.querySelector<HTMLButtonElement>(".edit-action");
    if (action) return action;
    const button = editAction.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
    button.setAttribute("aria-label", `修改第 ${index + 1} 段译文`);
    row.append(button);
    return button;
  }

  function offerRetry(row: HTMLElement, index: number, reason: string) {
    let button = row.querySelector<HTMLButtonElement>(".retry-action");
    if (!button) {
      button = retryAction.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
      button.onclick = () => retry(index);
      row.append(button);
    }
    button.title = reason + " · 重试";
    button.setAttribute("aria-label", `重试第 ${index + 1} ${doc.passages[index].cue ? "条字幕" : "段"}，${reason}`);
  }

  function watch(row: HTMLElement, active: boolean) {
    const i = Number(row.dataset.index);
    if (!doc.passages[i].input) return;
    if (active) {
      observed.add(row);
      if (row.dataset.state === "done") addEditor(row, i);
      if (row.dataset.state === "failed") offerRetry(row, i, failures.get(i)!);
      rowObserver.observe(row);
    } else {
      visible.delete(i);
      observed.delete(row);
      rowObserver.unobserve(row);
    }
  }
  const groupObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (target.parentNode !== article) continue;
      for (const child of target.children) watch(child as HTMLElement, isIntersecting);
    }
  }, { rootMargin: "500px 0px" });

  article.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button.location");
    if (button) seek(Number(button.parentElement!.dataset.index));
  });

  function build(file: ReadingFile) {
    math.reset();
    doc = file;
    article.classList.toggle("long-video", file.passages.some(p => p.cue && p.cue.start >= 3600));
    rowObserver.disconnect();
    groupObserver.disconnect();
    observed.clear();
    rows.length = outputs.length = sources.length = locations.length = 0;
    visible.clear();
    previews.clear();
    failures.clear();
    moved.clear();
    const fragment = document.createDocumentFragment();
    let group: DocumentFragment | HTMLDivElement = fragment;
    for (const [i, part] of doc.passages.entries()) {
      if (doc.passages.length > 160 && i % groupSize === 0) {
        group = document.createElement("div");
        group.className = "passage-group";
        group.style.containIntrinsicBlockSize = `auto ${Math.min(groupSize, doc.passages.length - i) * 76}px`;
        fragment.append(group);
        groupObserver.observe(group);
      }
      const row = document.createElement("section");
      row.className = part.cue ? "cue" : part.heading ? "heading" : part.math === "block" ? "formula" : part.code ? "code" : "passage";
      row.dataset.index = String(i);
      row.dataset.number = String(i + 1).padStart(2, "0");
      if (part.label) {
        const label = document.createElement(part.cue ? "button" : "small");
        label.className = "location";
        label.textContent = part.cue ? cueTime(part.cue.start) : part.label;
        if (part.cue) label.title = part.label;
        if (label instanceof HTMLButtonElement) {
          label.disabled = true;
          locations.push(label);
        }
        row.append(label);
      }
      const source = document.createElement(part.heading ? "h2" : "p");
      source.className = "source";
      showLine(source, part, readingSource(part), part.input);
      if (part.math) math.update(source,part,part.input);
      row.append(source);
      group.append(row);
      rows.push(row);
      sources.push(source);
      if (group === fragment) watch(row, true);
    }
    article.replaceChildren(fragment);
  }

  function update(index: number, text: string, state: "done" | "failed" | "skipped" | "preview", language: string) {
    const row = rows[index];
    if (state === "preview") previews.add(index);
    else previews.delete(index);
    row.dataset.state = state;
    if (doc.passages[index].math) {
      if (state === "done" && reorderedMath(doc.passages[index], text)) moved.add(index);
      else moved.delete(index);
    }
    if (state === "failed") {
      failures.set(index, text);
      if (outputs[index] && doc.passages[index].math) math.update(outputs[index]!,doc.passages[index]);
      outputs[index]?.remove();
      outputs[index] = undefined;
      row.querySelector(".edit-action")?.remove();
      if (observed.has(row)) offerRetry(row, index, text);
      return;
    }
    if (state !== "preview" && failures.delete(index)) row.querySelector(".retry-action")?.remove();
    if (state === "skipped") {
      // A new target may make a previously translated passage redundant.
      if (outputs[index]) {
        if (doc.passages[index].math) math.update(outputs[index]!,doc.passages[index]);
        outputs[index]!.remove();
        outputs[index] = undefined;
        row.querySelector(".edit-action")?.remove();
      }
      return;
    }
    let output = outputs[index];
    if (!output) {
      output = outputs[index] = document.createElement("p");
      output.className = "result";
      row.append(output);
    }
    const value = displayText(doc.passages[index], text, state === "preview");
    showLine(output, doc.passages[index], value, state === "done" ? text : undefined);
    if (doc.passages[index].math) math.update(output,doc.passages[index],state === "done" ? text : undefined);
    if (output.lang !== language) output.lang = language;
    // Balance short translations to avoid a lone final character on a new line.
    if (state === "done") output.classList.toggle("brief", value.length <= 45);
    if (state === "done" && observed.has(row)) addEditor(row, index);
    return value;
  }

  function discardPreviews() {
    for (const i of previews) {
      if (failures.has(i)) update(i, failures.get(i)!, "failed", "zh-CN");
      else {
        outputs[i]!.textContent = "";
        delete rows[i].dataset.state;
      }
    }
    previews.clear();
  }
  function setSeekable(value: boolean) {
    for (const button of locations) button.disabled = !value;
  }
  function searching(show: boolean) {
    article.classList.toggle("searching", show);
  }
  const editButton = (index: number) => addEditor(rows[index], index);
  return { rows, sources, outputs, failures, visible, onVisibility, build, update, discardPreviews,
    setSeekable, searching, editButton, moved, compare: math.compare };
}

export type ReadingPassages = ReturnType<typeof readingPassages>;
