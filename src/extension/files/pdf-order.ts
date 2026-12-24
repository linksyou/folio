/** Page coordinates in points, top left origin. PDF content streams can
 * interleave columns or even draw the last line first. */
export interface Glyph {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  rtl?: boolean;
}
interface Line extends Glyph { end: number }
export type Box = [number, number, number, number];
export interface TextArea {
  text: string;
  box: Box;
  continuation?: Box;
  heading: boolean;
  math: boolean;
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const terminal = /[.!?;。；！？:：][\]”’"'）)]?$/u;
function median(ns: number[]) {
  return ns.sort((a,b) => a-b)[Math.floor(ns.length/2)] ?? 10;
}

function rowsOf(items: Glyph[]) {
  const rows: Glyph[][] = [];
  const sorted = items.filter(i => i.text.trim() && i.height > 0 && i.width >= 0)
    .sort((a,b) => a.y - b.y || a.x - b.x);
  // Build baselines from the body face first. Sub/superscripts either side
  // of a baseline should not split one prose line into several paragraphs.
  const body = median(sorted.filter(i => i.text.length >= 6).map(i => i.height));
  const small: Glyph[] = [];
  for (const item of sorted) {
    if (item.height < body * .82 && item.text.trim().length < 6) {
      small.push(item);
      continue;
    }
    const row = rows.at(-1);
    if (row && item.y - row[0].y <= Math.max(1.7, Math.max(item.height, row[0].height) * .32)) row.push(item);
    else rows.push([item]);
  }
  const extras: Glyph[][] = [];
  let at = 0;
  for (const item of small) {
    while (at + 1 < rows.length && Math.abs(rows[at+1][0].y - item.y) < Math.abs(rows[at][0].y - item.y)) at++;
    const nearest = rows[at];
    if (nearest && Math.abs(nearest[0].y - item.y) <= body * .6) nearest.push(item);
    else if (extras.length && item.y - extras.at(-1)![0].y < body * .28) extras.at(-1)!.push(item);
    else extras.push([item]);
  }
  return rows.concat(extras).sort((a,b) => a[0].y - b[0].y);
}

function lineOf(parts: Glyph[]): Line {
  const first = parts[0];
  let text = "", end = first.x;
  const rtl = parts.filter(p => p.rtl).length > parts.length / 2;
  const prose = parts.filter(p => p.text.length > 4);
  const height = median((prose.length ? prose : parts).map(p => p.height));
  const baseline = median((prose.length ? prose : parts).map(p => p.y));
  for (const p of parts) {
    const space = p.x - end > height * .14 && !cjk.test(text) && !/^\p{P}/u.test(p.text) ? " " : "";
    text = rtl ? p.text + space + text : text + space + p.text;
    end = Math.max(end, p.x + p.width);
  }
  return {...first, y: baseline, rtl, height, width: end - first.x, end, text: text.replace(/\s+/gu, " ").trim()};
}

// Vote for a repeated vertical gutter. Wide single-column lines and
// captions spanning both columns may coexist with these narrow fragments.
function gutterOf(rows: Glyph[][], width: number, em: number) {
  const candidates = new Map<number, number>();
  for (const row of rows) {
    row.sort((a,b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) {
      const a = row[i - 1], b = row[i];
      const left = a.x + a.width;
      if (b.x - left < Math.max(width * .017, em) || b.x < width * .32 || left > width * .68) continue;
      if (left - row[0].x < width * .12 || row.at(-1)!.x + row.at(-1)!.width - b.x < width * .12) continue;
      for (let x = 34; x <= 66; x++) {
        const middle = x * width / 100;
        if (left + em * .32 <= middle && middle + em * .32 <= b.x) {
          candidates.set(x, (candidates.get(x) ?? 0) + 1);
        }
      }
    }
  }
  const [best] = [...candidates].sort(([x,n],[y,m]) => m-n || Math.abs(x-50)-Math.abs(y-50));
  if (best && best[1] >= Math.max(3, rows.length * .09)) return best[0] * width / 100;

  // Columns sometimes have different line spacing. Count long, overlapping
  // runs on either side, without requiring their baselines to match.
  const lines = rows.map(lineOf).filter(l => l.width > width * .2);
  const left = lines.filter(l => l.end < width * .496);
  const right = lines.filter(l => l.x > width * .504);
  if (left.length < 4 || right.length < 4) return;
  const depth = Math.min(left.at(-1)!.y, right.at(-1)!.y) - Math.max(left[0].y, right[0].y);
  if (depth >= em * 3) return width / 2;
}

function order(rows: Glyph[][], gutter: number | undefined) {
  const sections: Line[][] = [];
  let wide: Line[] = [], left: Glyph[] = [], right: Glyph[] = [];
  // Rebuild baselines within each column. An exponent between two lines
  // cannot belong to a slightly closer baseline in the opposite column.
  function column(glyphs: Glyph[]) {
    if (!glyphs.length) return;
    const rows = rowsOf(glyphs);
    sections.push(rows.map(row => lineOf(row.sort((a,b) => a.x - b.x))));
  }
  function finish() {
    if (wide.length) sections.push(wide);
    const rtl = left[0]?.rtl && right[0]?.rtl;
    column(rtl ? right : left);
    column(rtl ? left : right);
    wide = []; left = []; right = [];
  }
  for (const row of rows) {
    if (!gutter || row.some(p => p.x < gutter && p.x + p.width > gutter)) {
      if (left.length || right.length) finish();
      wide.push(lineOf(row));
      continue;
    }
    const l = row.filter(p => p.x < gutter), r = row.filter(p => p.x >= gutter);
    const a = l.at(-1);
    if (a && r.length && r[0].x - a.x - a.width < a.height * .85) {
      if (left.length || right.length) finish();
      wide.push(lineOf(row));
      continue;
    }
    for (const item of l) left.push(item);
    for (const item of r) right.push(item);
  }
  finish();
  return sections;
}

function join(text: string, next: string, compounds: Set<string>) {
  const a = text.match(/(\p{L}+)-$/u)?.[1];
  const b = next.match(/^\p{Ll}+/u)?.[0];
  if (a && b && compounds.has((a + "-" + b).toLowerCase())) return text + next;
  if (/[\p{L}]{2,}[\u00ad-]$/u.test(text) && /^\p{Ll}/u.test(next) &&
      !/\b(?:non|self|well|high|low|two|three|long|short|cross|multi)-$/iu.test(text)) return text.slice(0,-1) + next;
  return text + (cjk.test(text) || /[-/‐‑]$/u.test(text) ? "" : " ") + next;
}

function formula(text: string) {
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return false;
  // Mixed Greek and Latin indices, or repeated one-letter factors, are
  // often detached from their parent fraction by the PDF producer.
  if (text.length < 28 && !/\p{L}{7,}/u.test(text)) {
    if (/\p{Script=Greek}/u.test(text) && /\p{Script=Latin}/u.test(text) && /[\p{Sm}\d/]/u.test(text)) return true;
    const factors = text.split(/\s+/u);
    if (factors.length > 1 && factors.every(s => /^\p{Ll}{1,2}$/u.test(s)) &&
        factors.filter(s => s.length === 1).length >= factors.length / 2) return true;
  }
  const words = text.match(/\p{L}{3,}/gu) ?? [];
  if (!words.some(w => w.length >= 6) && /[\p{Sm}∂∇→]/u.test(text) &&
      (text.match(/[\p{Sm}\p{N}{}()]/gu)?.length ?? 0) > text.length * .18) return true;
  if (words.length >= 4 || words.some(w => w.length >= 8)) return false;
  if (!words.some(w => w.length >= 6) && /[\p{N}()]/u.test(text) &&
      (text.match(/[\p{Sm}()\/]/gu)?.length ?? 0) >= 2) return true;
  if (/[∫∑√∂≃≈≠⇒∝∇∈=±×\p{Co}\p{Cc}]/u.test(text)) return true;
  return !words.length && /[\p{Sm}∞{}+\]\[()^′∗]|\p{L}\d|\d\p{L}/u.test(text);
}

// A displayed equation is often dozens of glyphs on different baselines.
// Preserve it as a single non-translatable figure, including its indices.
function equations(lines: Line[], em: number) {
  const marked = lines.map(line => formula(line.text));
  if (marked.some(Boolean)) {
    // Axis labels and loose indices on a mathematical page are not prose.
    lines.forEach(({text}, i) => {
      if (/^(?:[\p{Script=Latin}\p{Script=Greek}]\s*[/\d]?\s*){1,4}$/u.test(text) &&
          !/\p{L}{2,}/u.test(text) && !/^[AI]$/u.test(text)) marked[i] = true;
    });
  }
  function join(from: number, to: number) {
    const line = lines[to];
    if (marked[from] && Math.abs(line.y - lines[from].y) < em * 1.46 &&
        line.text.length <= 28 && !/\p{L}{4,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line.text)) {
      marked[to] = true;
    }
  }
  for (let i = 1; i < lines.length; i++) join(i-1,i);
  for (let i = lines.length - 2; i >= 0; i--) join(i+1,i);
  return marked;
}

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

export function pageOrder(items: Glyph[], width: number, height: number): TextArea[] {
  const rows = rowsOf(items.filter(glyph => glyph.x < width && glyph.x + glyph.width > 0 &&
    glyph.y > 0 && glyph.y - glyph.height < height &&
    !((glyph.y < height * .055 || glyph.y > height * .95) && glyph.x >= width * .93 &&
      /^\s*\d{1,3}\s*$/u.test(glyph.text)))).filter(row => row.length !== 1 ||
    !/^\s*\d{1,4}\s*$/u.test(row[0].text) || (row[0].y > height * .07 && row[0].y < height * .93));
  const em = median(rows.map(row => row[0].height));
  const areas: TextArea[] = [];
  const compounds = new Set(items.flatMap(i => i.text.toLowerCase().match(/\p{L}+-\p{L}+/gu) ?? []));
  for (const lines of order(rows, gutterOf(rows, width, em))) {
    const margin = lines.reduce((n,l) => Math.min(n,l.x), width);
    const right = lines.reduce((n,l) => Math.max(n,l.end), 0);
    let last: Line | undefined;
    let current: TextArea | undefined;
    const marked = equations(lines,em);
    for (const [i, line] of lines.entries()) {
      const math = marked[i];
      const title = !math && line.text.length < 140 && (line.height >= em * 1.16 ||
        /^[\dIVX. ]*[A-Z][A-Z .,:'’–-]{4,}$/u.test(line.text));
      const gap = last ? line.y - last.y : 0;
      const begins = !last || !current || title !== current.heading || math !== current.math ||
        (math ? gap > em * 1.94 :
        gap > Math.max(line.height,last.height) * 1.58 ||
        Math.abs(line.height - last.height) > em * .2 ||
        !title && (line.x > last.x + em * .75 && terminal.test(last.text) ||
          line.end - last.end > em * 2.4 && (terminal.test(last.text) || last.width < (right-margin) * .62)));
      const x = clamp(line.x / width), top = clamp((line.y - line.height) / height);
      const end = clamp(line.end / width), bottom = clamp((line.y + .3 * line.height) / height);
      if (!current || begins) {
        current = {text: line.text, heading: title, math, box: [x,top,end,bottom]};
        areas.push(current);
      } else {
        const b = current.box;
        current.text = math ? current.text + "\n" + line.text : join(current.text, line.text, compounds);
        current.box = [Math.min(b[0],x),Math.min(b[1],top),Math.max(b[2],end),Math.max(b[3],bottom)];
      }
      last = line;
    }
  }
  const ordered: TextArea[] = [];
  for (const area of areas) {
    const prior = ordered.at(-1);
    // One sentence may straddle columns. Keep both rectangles selectable.
    if (prior && !prior.math && !area.math && !prior.heading && !area.heading && !prior.continuation &&
        /[a-zA-Z]-$/u.test(prior.text) && /^\p{Ll}/u.test(area.text) &&
        ((area.box[0] > prior.box[2] && area.box[1] < prior.box[3]) || Math.abs(area.box[1] - prior.box[3]) * height < em)) {
      prior.text = join(prior.text, area.text, compounds);
      prior.continuation = area.box;
    } else ordered.push(area);
  }
  return ordered;
}
