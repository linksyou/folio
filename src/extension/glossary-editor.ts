import type { ExtensionRequest, Result, TermDraft } from "../shared/protocol.js";
import { showNotice, showError } from "./options-notices.js";
import { normalizeGlossary } from "../shared/glossary.js";
import { initializeTermPreview } from "./options-terms.js";
import { required } from "./ui.js";

/** Read the one-shot handoff before replacing the fragment. Do not wait for
 * a model listing and never replace in-progress edits with a late message. */
function incomingTerm() {
  if (!location.hash.startsWith("#reading-settings?draft=")) return;
  const result: Promise<Result<TermDraft>> = chrome.runtime.sendMessage({ type:"term.take", ticket:location.hash.split("=")[1] } satisfies ExtensionRequest);
  history.replaceState(null,"","#reading-settings");
  return result.catch(() => undefined);
}

/** Raw and table views share one draft value. Never rebuild a focused row
 * in response to typing. The background receives only validated saved terms. */
export function glossaryEditor() {
  const value = required<HTMLTextAreaElement>("glossary");
  const error = required("glossary-error");
  const table = required("term-table");
  const rows = required("term-rows");
  const empty = required("term-empty");
  const find = required<HTMLInputElement>("term-find");
  const toggle = required<HTMLButtonElement>("term-raw-toggle");
  const raw = required("term-raw");
  const add = required<HTMLButtonElement>("term-add");
  const pick = required<HTMLInputElement>("term-file");
  const preview = initializeTermPreview(value);
  let incoming = incomingTerm();

  function report(problem?: unknown) {
    error.hidden = !problem;
    error.textContent = problem instanceof Error ? problem.message : problem ? "请检查术语格式" : "";
    if (problem) value.setAttribute("aria-invalid","true");
    else value.removeAttribute("aria-invalid");
  }
  function mode(text: boolean) {
    raw.hidden = !text;
    table.hidden = text;
    toggle.textContent = text ? "逐条编辑" : "批量编辑";
    toggle.setAttribute("aria-expanded", String(text));
  }
  function filter() {
    const query = find.value.trim().toLocaleLowerCase();
    const all = rows.querySelectorAll<HTMLElement>(".term-row");
    let count = 0;
    for (const row of all) {
      const inputs = row.querySelectorAll("input");
      row.hidden = !!query && !Array.from(inputs).some(i=>i.value.toLocaleLowerCase().includes(query));
      if (!row.hidden) count++;
    }
    empty.hidden = count > 0;
    find.hidden = !query && all.length < 5;
    add.disabled = all.length >= 100;
  }
  function update(text: string) {
    value.value = text;
    value.dispatchEvent(new Event("input",{bubbles:true}));
  }
  function mergeRows() {
    const lines = Array.from(rows.children, row => {
      const [left,right] = row.querySelectorAll("input");
      return left.value || right.value ? left.value + "=" + right.value : "";
    });
    update(lines.join("\n"));
  }
  function append(source = "", translation = "") {
    const row = document.createElement("div");
    row.className = "term-row";
    for (const [label,text] of [["原词",source],["译法",translation]]) {
      const input = document.createElement("input");
      input.setAttribute("aria-label",label);
      input.setAttribute("data-transient","");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = 80;
      input.value = text;
      input.oninput = mergeRows;
      row.append(input);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button";
    remove.textContent = "×";
    remove.setAttribute("aria-label","移除术语");
    remove.onclick = () => {
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      if (!rows.childElementCount) append();
      mergeRows();
      filter();
      (next ?? rows).querySelector("input")?.focus();
    };
    row.append(remove);
    rows.append(row);
    return row;
  }
  function rebuild(text: string) {
    rows.replaceChildren();
    for (const line of text.split("\n")) append(...line.split("="));
    find.value = "";
    filter();
  }
  function normalized() {
    try { return normalizeGlossary(value.value); }
    catch (problem) {
      report(problem);
      mode(true);
      value.focus();
      return undefined;
    }
  }
  value.addEventListener("input", () => report());
  find.oninput = filter;
  toggle.onclick = () => {
    if (raw.hidden) { mode(true); value.focus(); return; }
    const text = normalized();
    if (text === undefined) return;
    rebuild(text);
    mode(false);
  };
  add.onclick = () => {
    find.value = "";
    const row = append();
    filter();
    row.querySelector("input")?.focus();
  };
  required("term-import").onclick = () => pick.click();
  pick.onchange = async () => {
    const file = pick.files?.[0];
    pick.value = "";
    if (!file) return;
    try {
      if (file.size > 16_384) throw new Error("文件过大，最多导入 100 组术语");
      const text = (await file.text()).replace(/^\uFEFF/,"").replaceAll("\t","=");
      const input = [value.value,text].filter(Boolean).join("\n");
      if (input.includes("\uFFFD")) throw new Error("请使用 UTF-8 文本");
      const merged = normalizeGlossary(input);
      if (!merged) throw new Error("没有可导入的术语");
      update(merged);
      rebuild(merged);
    } catch (problem) { report(problem); }
  };
  required("term-export").onclick = () => {
    const text = normalized();
    if (!text) { if (text === "") report(new Error("没有可导出的术语")); return; }
    const a = document.createElement("a");
    a.download = "Folio-terms.txt";
    a.href = URL.createObjectURL(new Blob([text+"\n"],{type:"text/plain;charset=utf-8"}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  return {
    value, normalized,
    async receive(busy: () => boolean) {
      if (!incoming) return;
      const reply = await incoming;
      incoming = undefined;
      if (!reply?.ok) return showError("术语草稿已失效");
      if (busy() || location.hash !== "#reading-settings") return;

      const {source,target} = reply.result;
      const entries = [...rows.querySelectorAll<HTMLElement>(".term-row")];
      const match = entries.find(r => r.querySelector("input")!.value === source);
      const row = match ?? (value.value ? undefined : entries[0]);
      if (!row && entries.length >= 100) return showError("术语表已满");
      const entry = row ?? append();
      const [key, translation] = entry.querySelectorAll("input");
      const old = translation.value;
      key.value = source;
      translation.value = target;
      find.value = "";
      filter();
      mergeRows();
      translation.focus();
      translation.select();
      if (old) showNotice(old === target ? "术语已存在" : "原译 · " + old);
    },
    load(text: string) {
      value.value = text;
      report();
      rebuild(text);
      preview();
    },
  };
}
