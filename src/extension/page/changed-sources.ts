import type { PageBlock } from "./batches.js";

/** One observer delivery can include thousands of text or child edits.
 * Index the ancestors of the edits and roots of moved/affected subtrees
 * once instead of comparing every record with every paragraph. */
export function affectedHosts(records: MutationRecord[]) {
  const parents = new Set<Node>();
  const subtrees = new Set<Node>();
  for (const record of records) {
    for (let node: Node | null = record.target; node && !parents.has(node); node = node.parentNode) parents.add(node);
    if (record.type === "attributes") subtrees.add(record.target);
    if (record.type !== "childList") continue;
    for (const group of [record.addedNodes, record.removedNodes]) {
      for (const node of group) if (node.nodeType === 1) subtrees.add(node);
    }
  }
  return (host: HTMLElement) => {
    if (parents.has(host)) return true;
    if (!subtrees.size) return false;
    for (let node: Node | null = host; node; node = node.parentNode) if (subtrees.has(node)) return true;
    return false;
  };
}

/** Only edits to known, substantial paragraphs can skip full discovery.
 * A structural change or mixed reading scope can change page priorities. */
export function changedParagraphs(records: MutationRecord[], blocks: PageBlock[], byNode: Map<Node, PageBlock>, doc: Document) {
  const dirty = new Map<HTMLElement, number>();
  const checked = new Set<Element>();
  let inline: Map<Node, PageBlock> | undefined;
  for (const record of records) {
    if (record.type !== "characterData" || (record.target.textContent?.trim().length ?? 0) < 80) return;
    // The first text node is the normal paragraph key. Other inline edits
    // still need the owning range, which can start at a different sibling.
    let block = byNode.get(record.target);
    if (!block) {
      if (!inline) {
        inline = new Map();
        for (const p of blocks) {
          if (p.element.tagName === "P") for (const node of p.range.nodes) inline.set(node, p);
        }
      }
      for (let node: Node | null = record.target; node && !block; node = node.parentNode) block = inline.get(node);
    }
    if (!block || block.element.tagName !== "P" || block.element.getRootNode() !== doc || block.source.length < 80) return;
    const main = block.element.closest("main, [role~='main']");
    if (main && !checked.has(main)) {
      if (main.querySelector("article") && blocks.some(b => main.contains(b.element) && !b.element.closest("article"))) return;
      checked.add(main);
    }
    dirty.set(block.element, block.range.readingPriority ?? 1);
  }
  return dirty;
}
