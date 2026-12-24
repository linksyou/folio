import type { HostStatus, Result, SaveSettings } from "../shared/protocol.js";
import { host } from "./options-api.js";
import { glossaryMerge, type Decision, type TermConflict } from "./glossary-merge.js";
import { changedEndpoint } from "./options-sync.js";
import { required } from "./ui.js";

function choose(conflicts: TermConflict[]): Promise<Map<string, Decision> | undefined> {
  const dialog = required<HTMLDialogElement>("term-conflicts");
  const list = required("term-choices");
  const commit = required<HTMLButtonElement>("term-resolve");
  commit.disabled = true;
  const decisions = new Map<string, Decision>();

  for (const item of conflicts) {
    const row = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.source;
    title.dir = "auto";
    row.append(title);
    for (const side of ["mine","saved"] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("aria-pressed","false");
      const label = document.createElement("small");
      label.textContent = side === "mine" ? "本页" : "已存";
      const term = document.createElement("bdi");
      term.textContent = item[side] ?? "删除";
      if (!item[side]) term.classList.add("removal");
      b.setAttribute("aria-label", [item.source, label.textContent, item[side] ?? "删除此词"].join(" · "));
      b.append(label,term);
      b.onclick = () => {
        decisions.set(item.source, side);
        for (const button of row.querySelectorAll("button")) {
          button.setAttribute("aria-pressed",String(b === button));
        }
        commit.disabled = decisions.size !== conflicts.length;
      };
      row.append(b);
    }
    list.append(row);
  }

  return new Promise(resolve => {
    dialog.returnValue = "";
    dialog.onclose = () => {
      dialog.onclose = null;
      list.replaceChildren();
      resolve(dialog.returnValue === "save" ? decisions : undefined);
    };
    dialog.showModal();
    list.scrollTop = 0;
  });
}

/** Do not hold the native settings lock across human input. A second
 * concurrent write during review fails the new comparison, never overwrites. */
export async function saveWithTerms(settings: SaveSettings, original?: HostStatus): Promise<Result<HostStatus> | undefined> {
  const response = await host<HostStatus>({type:"settings.save",settings});
  if (response.ok || response.error.code !== "GLOSSARY_CHANGED" || !original
    || settings.glossary === undefined || settings.glossaryBase === undefined) return response;
  const status = await host<HostStatus>({type:"status"});
  if (!status.ok) return status;
  if (changedEndpoint(original,status.result)) {
    return {ok:false,error:{code:"SETTINGS_CHANGED",message:"连接已切换，请先撤销旧连接的修改。"}};
  }
  const latest = status.result.settings.glossary ?? "";
  try {
    const merge = glossaryMerge(settings.glossaryBase,settings.glossary,latest);
    const decisions = merge.conflicts.length ? await choose(merge.conflicts) : new Map<string, Decision>();
    if (!decisions) return;
    const glossary = merge.resolve(decisions);
    return host<HostStatus>({type:"settings.save",settings:{...settings,glossary,glossaryBase:latest}});
  } catch (error) {
    return {ok:false,error:{code:"GLOSSARY_CHANGED",message:error instanceof Error ? error.message : "请核对术语。"}};
  }
}
