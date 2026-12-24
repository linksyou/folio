import { record } from "../shared/validation.js";
import type { HostStatus } from "../shared/protocol.js";
import type { glossaryEditor } from "./glossary-editor.js";
import type { modelCatalog } from "./options-models.js";
import type { watchDraft } from "./options-nav.js";
import { LOCAL_ROUTE } from "./loopback.js";
import { required } from "./ui.js";

// On Chromium a tab can become visible without a window focus event.
// Group the visibility, focus and route events into a single status read.
export function watchEndpoint(check: () => Promise<void>) {
  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(check, 40);
  }
  window.addEventListener("focus", schedule);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[LOCAL_ROUTE];
    if (area !== "local" || !change) return;
    const { newValue: next, oldValue: old } = change;
    if (!record(old) || !record(next) || old.active !== next.active || old.port !== next.port) schedule();
  });
}

// A popup can change individual fields while another tab holds a draft.
// Never merge fields from a different connection into the current form.
export function changedEndpoint(before: HostStatus, after: HostStatus) {
  return !!before.direct !== !!after.direct ||
    before.settings.provider !== after.settings.provider ||
    before.settings.customBaseUrl !== after.settings.customBaseUrl;
}

export function syncModelFields(
  previous: HostStatus, current: HostStatus["settings"],
  draft: ReturnType<typeof watchDraft>, catalog: ReturnType<typeof modelCatalog>, terms: ReturnType<typeof glossaryEditor>,
) {
  const glossary = current.glossary ?? "";
  if (glossary !== (previous.settings.glossary ?? "") &&
      !document.activeElement?.matches("#glossary,.term-row input,#term-find") && draft.syncField(terms.value,glossary)) {
    previous.settings.glossary = glossary;
    terms.load(glossary);
  }
  const targetLanguage = required<HTMLSelectElement>("target-language");
  const customModelInput = required<HTMLInputElement>("custom-model");
  const customReasoningSelect = required<HTMLSelectElement>("custom-reasoning");
  const { select: modelSelect, strength: chatgptReasoningSelect } = catalog;
  const next = current.targetLanguage ?? "zh-CN";
  if (next !== (previous.settings.targetLanguage ?? "zh-CN") && draft.syncField(targetLanguage, next)) {
    previous.settings.targetLanguage = next;
  }
  if (current.customModel !== previous.settings.customModel && draft.syncField(customModelInput, current.customModel)) {
    previous.settings.customModel = current.customModel;
    previous.settings.customReasoningEffort = current.customReasoningEffort;
    draft.syncField(customReasoningSelect, current.customReasoningEffort ?? "auto");
  }
  if (current.chatgptModel !== previous.settings.chatgptModel && !draft.edited(modelSelect)) {
    previous.settings.chatgptModel = current.chatgptModel;
    previous.settings.chatgptReasoningEffort = current.chatgptReasoningEffort;
    catalog.show(current.chatgptModel, false, draft.edited(chatgptReasoningSelect));
    draft.syncField(modelSelect, current.chatgptModel);
    draft.syncField(chatgptReasoningSelect, chatgptReasoningSelect.value);
  }
}
