/** Serialize account changes and saves. Login can be superseded by cancellation. */
export function connectionLock(form: HTMLFieldSetElement, cancel: HTMLButtonElement, onUnlock: () => void) {
  let mutationSequence = 0;
  let activeMutation: { id: number; kind: "save" | "test" | "login" | "cancel" | "logout" | "profile" } | undefined;
  let disabledBeforeMutation = new Map<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement, boolean>();

  function setMutationControls(disabled: boolean, allowCancel = false): void {
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement>("input, select, button, textarea");
    if (disabled) {
      disabledBeforeMutation = new Map([...controls].map((control) => [control, control.disabled]));
      for (const control of controls) control.disabled = allowCancel && control === cancel ? false : true;
      form.setAttribute("aria-busy", "true");
      return;
    }
    for (const [control, wasDisabled] of disabledBeforeMutation) control.disabled = wasDisabled;
    disabledBeforeMutation.clear();
    form.removeAttribute("aria-busy");
    onUnlock();
  }

  function beginMutation(kind: NonNullable<typeof activeMutation>["kind"], allowCancel = false): number | undefined {
    if (activeMutation) return undefined;
    const id = ++mutationSequence;
    activeMutation = { id, kind };
    setMutationControls(true, allowCancel);
    return id;
  }

  function finishMutation(id: number): void {
    if (activeMutation?.id !== id) return;
    activeMutation = undefined;
    setMutationControls(false);
  }

  function replaceLoginWithCancel(): number | undefined {
    if (activeMutation?.kind !== "login") return undefined;
    const id = ++mutationSequence;
    activeMutation = { id, kind: "cancel" };
    cancel.disabled = true;
    return id;
  }

  return { begin: beginMutation, finish: finishMutation, cancelLogin: replaceLoginWithCancel,
    get busy() { return !!activeMutation; } };
}
