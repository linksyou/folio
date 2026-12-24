import type { Passage, ReadingFile } from "./document.js";
import type { Box } from "./pdf-order.js";

function region([x, y, end, bottom]: Box) {
  return [Math.max(0, x - .006), Math.max(0, y - .001), Math.min(1, end + .006), Math.min(1, bottom)];
}

/** A spatial formula cannot be faithfully reconstructed as Unicode by
 * concatenating positioned symbols. Use the original pixels, once per view. */
export function crop(source: HTMLCanvasElement, bounds: Box) {
  const [x, y, end, bottom] = region(bounds);
  const result = document.createElement("canvas");
  result.width = Math.max(1, Math.round((end - x) * source.width));
  result.height = Math.max(1, Math.round((bottom - y) * source.height));
  result.getContext("2d")!.drawImage(source, Math.floor(x * source.width),
    Math.floor(y * source.height), result.width, result.height, 0, 0, result.width, result.height);
  return result;
}

export function formulas(file: ReadingFile, rows: HTMLElement[], preview: (page: number) => HTMLCanvasElement | null) {
  const pdf = file.pdf!;
  const pending = new Set<HTMLElement>();
  const indices = new Map<HTMLElement, number>();
  const request = new AbortController();
  let busy = false;

  function figure(holder: HTMLElement, part: Passage, canvas: HTMLCanvasElement) {
    const diagram = crop(canvas, part.boxes![0]);
    diagram.setAttribute("aria-label", `原版第 ${part.page! + 1} 页公式`);
    diagram.setAttribute("role", "img");
    holder.replaceChildren(diagram);
    pending.delete(holder);
  }

  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (pending.size && !request.signal.aborted) {
        const holder = pending.values().next().value!;
        const page = indices.get(holder)!;
        const canvas = preview(page) ?? document.createElement("canvas");
        try {
          if (!canvas.parentElement) await pdf.draw(page, canvas, 1600, request.signal);
          for (const el of pending) {
            if (indices.get(el) !== page) continue;
            const row = el.parentElement!;
            figure(el, file.passages[Number(row.dataset.index)], canvas);
          }
        } catch {
          // The extracted text is still available if a font cannot render.
          for (const el of pending) {
            if (indices.get(el) !== page) continue;
            observer.unobserve(el);
            pending.delete(el);
            el.remove();
          }
        }
      }
    } finally { busy = false; }
  }

  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const holder = target as HTMLElement;
      if (isIntersecting && !holder.firstChild) pending.add(holder);
      else if (!isIntersecting) {
        pending.delete(holder);
        holder.replaceChildren();
      }
    }
    void flush();
  }, {rootMargin:"400px 0px"});

  for (const [index, item] of file.passages.entries()) {
    if (!item.code || !item.boxes || item.page === undefined) continue;
    const holder = document.createElement("div");
    const [x,y,r,b] = region(item.boxes[0]);
    const {width,height} = pdf.pages[item.page];
    if (x >= r || y >= b) continue;
    const w = (r - x) * width, h = (b - y) * height;
    holder.className = "pdf-formula";
    holder.style.aspectRatio = `${w} / ${h}`;
    holder.style.width = `${w / 10}em`;
    rows[index].append(holder);
    indices.set(holder, item.page);
    observer.observe(holder);
  }
  return () => {
    observer.disconnect();
    pending.clear();
    request.abort();
  };
}
