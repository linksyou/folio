// A new sentence gets a frame to settle. A draft stays open while the
// page keeps writing to the same paragraph.
const normal = 50;
const quiet = 150;
const sentence = 16;

function writer(records?: MutationRecord[]) {
  let owner: Node | undefined;
  let tail: Node | undefined;
  for (const record of records ?? []) {
    if (record.type === "attributes") return;
    const text = record.type === "characterData";
    const added = record.addedNodes;
    const last = text ? record.target : added[added.length - 1];
    if (!last) return;
    // Ignore a placeholder that the page replaced in this same delivery.
    if (!last.isConnected) continue;
    // An appended paragraph belongs to itself. Text or inline spans appended
    // within it are writes to that same paragraph, not separate posts.
    const append = !text && !record.removedNodes.length && added.length === 1 && last.nodeType === 1
      && !(last as Element).matches("span,em,strong,b,i,a,small");
    const host = text ? record.target.parentNode : append ? last : record.target;
    if (!host || owner && owner !== host) return;
    owner = host;
    tail = last;
  }
  if (!owner || !tail) return;
  while (tail.lastChild) tail = tail.lastChild;
  const ended = /[。！？.!?…][”’」』"')\]]*\s*$/u.test(tail.nodeValue?.slice(-24) ?? "");
  return { owner, ended };
}

interface Pending {
  owner?: Node;
  due: number;
  draft: boolean;
  ready: Promise<void>;
  finish: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One promise per observer window. An independent update ends the draft's
 * wait, so that a finished post never has to queue behind a moving deadline. */
export class SourceUpdates {
  private readonly recent = new WeakMap<Node, { time: number; ended: boolean }>();
  private pending?: Pending;

  wait(records?: MutationRecord[], now = performance.now()) {
    const edit = writer(records);
    const previous = edit && this.recent.get(edit.owner);
    if (edit) this.recent.set(edit.owner, { time: now, ended: edit.ended });
    const rapid = previous && now - previous.time < quiet;
    const completed = rapid && !previous.ended && edit?.ended;
    const wait = edit?.ended ? sentence : rapid ? quiet : normal;
    const active = this.pending;
    if (active) {
      const independent = active.owner && active.owner !== edit?.owner;
      if ((independent && active.draft) || completed) {
        clearTimeout(active.timer);
        active.finish();
        return active.ready;
      }
      if (independent) active.owner = undefined;
      active.draft = !!active.owner && wait === quiet;
      const due = active.owner ? now + wait : Math.min(active.due, now + normal, now + wait);
      if (due !== active.due) {
        clearTimeout(active.timer);
        active.timer = setTimeout(active.finish, Math.max(0, due - now));
        active.due = due;
      }
      return active.ready;
    }
    if (completed) return Promise.resolve();
    let finish!: () => void;
    const ready = new Promise<void>(resolve => {
      finish = () => { this.pending = undefined; resolve(); };
    });
    this.pending = { owner: edit?.owner, due: now + wait, draft: wait === quiet, ready, finish, timer: setTimeout(finish, wait) };
    return ready;
  }
}
