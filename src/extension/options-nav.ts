import { announce, required } from "./ui.js";

/** Keep one set of controls mounted so drafts and selection survive navigation. */
export function initializeNavigation(controls: HTMLFieldSetElement) {
  const styleReset = required("translation-style-reset");
  const captionReset = required("caption-reset");
  const header = required("settings-heading");
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".settings-nav a")];
  const panes = links.map(link => required(link.hash.slice(1)));
  function display(focus = false) {
    const hash = location.hash === "#floating-settings" ? "#appearance-settings" : location.hash;
    const current = links.findIndex(link => link.hash === hash);
    const index = Math.max(0, current);
    const active = panes[index];
    for (const [i, link] of links.entries()) {
      panes[i].hidden = i !== index;
      if (i === index) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    controls.hidden = !controls.contains(active);
    styleReset.hidden = active.id !== "appearance-settings";
    captionReset.hidden = active.id !== "caption-settings";
    header.textContent = links[index].dataset.title ?? links[index].textContent!.trim();
    document.title = header.textContent + " · Folio 设置";
    if (focus && current !== -1) {
      window.scrollTo(0, 0);
      header.focus({ preventScroll: true });
    }
  }
  // A delayed hashchange can steal focus after the user has placed a
  // caret in the new pane. Activate synchronously for ordinary clicks.
  for (const link of links) {
    link.addEventListener("click", event => {
      if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(null, "", link.hash);
      display(true);
    });
  }
  window.addEventListener("hashchange", () => display(true));
  display();
  return (pane: "connection-settings" | "reading-settings") => {
    if (location.hash !== "#" + pane) history.pushState(null, "", "#" + pane);
    display();
  };
}

export function watchDraft(controls: HTMLFieldSetElement, clearingKey: () => boolean, discard: () => void) {
  const actions = required("draft-actions");
  const test = required<HTMLButtonElement>("test");
  const button = required<HTMLButtonElement>("discard");
  const status = required("draft-state");
  const count = required("term-count");
  const terms = required<HTMLTextAreaElement>("glossary");
  const panes = ["connection-settings", "reading-settings"].map(id => ({
    pane: required(id),
    link: document.querySelector<HTMLAnchorElement>('.settings-nav a[href="#' + id + '"]')!,
  }));
  // Compare user-edited controls only. Background model list refreshes must not
  // dirty a draft. Never duplicate or persist the password input's contents.
  const baseline = new Map<Element, string>();
  const edited = new Set<Element>();
  const fields = controls.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    "input:not(#term-sample,[data-transient]), select:not(#profile), textarea");
  const value = (field: typeof fields[number]) => {
    if (field instanceof HTMLInputElement && field.type === "radio") return String(field.checked);
    if (field.type === "password") return String(Boolean(field.value || clearingKey()));
    return field.value;
  };
  let testing = false;
  function sync() {
    for (const { pane, link } of panes) {
      link.toggleAttribute("data-draft", [...edited].some(field => pane.contains(field)));
    }
    actions.hidden = button.hidden = !edited.size;
    announce(test, testing ? "测试中…" : edited.size ? "保存并测试" : "测试连接");
    announce(status, edited.size ? "未保存" : "");
    announce(count, terms.value.split("\n").filter(line => line.trim()).length + " / 100 组");
  }
  function reset() {
    edited.clear();
    for (const field of fields) baseline.set(field, value(field));
    sync();
  }
  function changed(target: EventTarget | null) {
    for (const field of fields) {
      if (target !== field && field.type !== "radio" && field.type !== "password") continue;
      if (value(field) !== baseline.get(field)) edited.add(field);
      else edited.delete(field);
    }
    sync();
  }
  controls.addEventListener("input", event => changed(event.target));
  controls.addEventListener("change", event => changed(event.target));

  button.addEventListener("click", discard);
  window.addEventListener("beforeunload", event => {
    if (!edited.size) return;
    event.preventDefault();
    event.returnValue = true;
  });
  return {
    reset,
    setTesting(value: boolean) {
      testing = value;
      test.setAttribute("aria-busy", String(value));
      sync();
    },
    get dirty() { return edited.size > 0; },
    syncKey: () => changed(null),
    edited: (field: Element) => edited.has(field),
    syncField(field: HTMLSelectElement | HTMLInputElement | HTMLTextAreaElement, next: string) {
      if (edited.has(field)) return false;
      field.value = next;
      baseline.set(field, next);
      if (field === terms) sync();
      return true;
    },
  };
}
