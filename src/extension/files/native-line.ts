import { preservesLayout, PROTECTED_TOKEN, type ProtectedText } from "../../shared/protected-text.js";
import { FileError, passage, type Passage, type ReadingFile } from "./document.js";

export interface Run {
  text: string;
  /** Nodes whose content may be replaced. Never includes markup attributes. */
  nodes: Node[];
  style?: Element;
  literal?: boolean;
}

export interface NativeLine {
  runs: Run[];
  heading?: boolean;
  cell?: boolean;
  separator?: string;
  label?: string;
  write: (output: Segment[], bilingual: boolean) => void;
}

export interface Segment { run?: Run; text: string }

/** The parser sees the same sequence at import and export. Keep the DOM
 * and original formatting local. Send text, wrapper pairs and literals. */
export function linePlan(line: NativeLine) {
  const runs: Run[] = [];
  for (const run of line.runs) {
    const last = runs.at(-1);
    if (last && !last.literal && !run.literal && last.style === run.style) {
      last.text += run.text;
      last.nodes.push(...run.nodes);
    } else runs.push({...run, nodes: [...run.nodes]});
  }
  const source = runs.map(run => run.text).join("").trim();
  if (!source) return;
  const keep: ProtectedText[] = [];
  const edges = new Map<string, { run: Run; kind: "(" | ")" | "." }>();
  let next = 0;
  const mask = (text: string, edge?: { run: Run; kind: "(" | ")" | "." }) => {
    let token: string;
    do token = `⟪FOLIO:${next++}⟫`; while (source.includes(token));
    keep.push({token, text});
    if (edge) edges.set(token, edge);
    return token;
  };
  const normal: (Run | undefined)[] = [];
  let slot = 0;
  const marked = runs.filter(r => r.text.trim()).length > 1;
  let input = "";
  for (const run of runs) {
    const raw = run.text;
    if (run.literal) {
      input += mask(raw, {run, kind: "."});
      slot++;
      continue;
    }
    const wrap = marked && run.style && raw.trim();
    if (wrap) input += mask("", {run, kind: "("});
    const part = passage(raw, 0, raw.length);
    const inner = part.input || (part.protected.length ? mask(raw) : raw);
    const text = part.input && part.protected.length
      ? inner.replace(PROTECTED_TOKEN, token => {
          const item = part.protected.find(p => p.token === token);
          return item ? mask(item.text) : token;
        }) : inner;
    if (wrap) {
      input += text + mask("", {run, kind: ")"});
      slot++;
    } else {
      // A whitespace-only styled node may adjoin a normal text node.
      // Both belong to the same span outside any explicit markers.
      const previous = normal[slot];
      if (previous) {
        if (!previous.text.trim()) previous.nodes.unshift(...run.nodes);
        else previous.nodes.push(...run.nodes);
        previous.text += run.text;
      } else normal[slot] = run;
      input += text;
    }
  }
  const layout = keep.map(item => edges.get(item.token)?.kind ?? ".").join("");
  const part: Passage = {
    start: 0, end: source.length, source, protected: keep,
    input: /\p{L}/u.test(input.replace(PROTECTED_TOKEN, "")) ? input.trim() : "",
    ...(layout.includes("(") && { layout }),
    ...(line.cell && {cell: true}), ...(line.heading && {heading: true}), ...(line.label && {label: line.label}),
  };

  function segments(value: string) {
    if (!preservesLayout(part.input, value, part.layout)) throw new FileError("文档中的格式标记有误。");
    const output: Segment[] = [];
    const literals = new Map(keep.map(p => [p.token, p.text]));
    let position = 0, offset = 0, text = "";
    let styled: Run | undefined;
    const outputText = () => {
      const run = styled ?? normal[position];
      if (run || text) output.push({run, text});
      text = "";
    };
    for (const hit of value.matchAll(PROTECTED_TOKEN)) {
      text += value.slice(offset, hit.index);
      offset = hit.index + hit[0].length;
      const edge = edges.get(hit[0]);
      if (!edge) { text += literals.get(hit[0]) ?? hit[0]; continue; }
      outputText();
      if (edge.kind === "(") styled = edge.run;
      else {
        if (edge.kind === ".") output.push({run: edge.run, text: edge.run.text});
        position++;
        styled = undefined;
      }
    }
    text += value.slice(offset);
    outputText();
    return output;
  }
  return {part, segments};
}

export type Versions = { translations: Map<number, string>; bilingual: boolean; partial: boolean };

/** The model cannot add XML nodes. Formatting comes only from source nodes. */
export function addLine(file: ReadingFile, line: NativeLine, versions?: Versions) {
  const plan = linePlan(line);
  if (!plan) return;
  const {part} = plan;
  if (file.passages.length >= 12_000 || file.raw.length + part.source.length > 2_000_000) {
    throw new FileError("文档内容过多，请分章节导入。");
  }
  if (file.raw) file.raw += line.separator ?? "\n\n";
  part.start = file.raw.length;
  file.raw += part.source;
  part.end = file.raw.length;
  const i = file.passages.push(part) - 1;
  if (!versions || !part.input) return;
  const text = versions.translations.get(i);
  if (!text && !versions.partial) throw new FileError("尚有未译段落。");
  if (!text || text === part.source && !part.protected.length) return;
  const safe = text.replace(/[\u0000-\u001f\uFFFE\uFFFF]/gu, " ").trim();
  if (!safe) throw new FileError("译文中没有可写入的文字。");
  line.write(plan.segments(safe), versions.bilingual);
}

/** Preserve non-text children, hyperlinks and formatting even in translation-only mode. */
export function replaceRuns(output: Segment[], insert: (text: string, reference: Node, before: boolean) => void) {
  for (const [i, {run, text}] of output.entries()) {
    if (!run) {
      const next = output[i+1]?.run;
      const reference = next?.nodes[0] ?? output[i-1]?.run?.nodes.at(-1);
      if (reference) insert(text, reference, !!next);
    } else if (!run.literal) {
      run.nodes[0].textContent = text;
      for (const node of run.nodes.slice(1)) node.textContent = "";
    }
  }
}
