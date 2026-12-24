/** Show the user's actual bindings, including disabled or reassigned commands. */
export async function renderShortcuts(): Promise<void> {
  if (!chrome.commands?.getAll) return;
  const commands = await chrome.commands.getAll().catch(() => []);
  for (const slot of document.querySelectorAll<HTMLElement>("[data-shortcut]")) {
    const command = commands.find(item => item.name === slot.dataset.shortcut);
    if (!command) continue;
    slot.replaceChildren();
    if (!command.shortcut) {
      slot.textContent = "未设置";
      continue;
    }
    for (const part of command.shortcut.split("+")) {
      const key = document.createElement("kbd");
      key.textContent = part;
      if (slot.childElementCount > 0) slot.append(" + ");
      slot.append(key);
    }
  }
}
