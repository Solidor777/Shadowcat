import { fireEvent, screen, waitFor } from "@testing-library/svelte";

/**
 * Chooses an option of a `Select` by its visible label. A listbox trigger is opened and the
 * option clicked; a native select (a list past `SELECT_MENU_MAX_OPTIONS`) gets the matching
 * option's value and a change event.
 * @param control - The `Select` trigger button, or the native select it fell back to.
 * @param label - The translated text of the option to choose.
 * @returns Resolves once the listbox has closed.
 * @example
 * ```
 * // test fixture; `trigger` is the rendered Select's control
 * declare const trigger: HTMLElement;
 * await pickOption(trigger, "Circle");
 * ```
 */
export async function pickOption(control: HTMLElement, label: string): Promise<void> {
  if (control instanceof HTMLSelectElement) {
    const match = Array.from(control.options).find((o) => o.textContent === label);
    if (!match) throw new Error(`no option labelled "${label}"`);
    await fireEvent.change(control, { target: { value: match.value } });
    return;
  }
  await fireEvent.click(control);
  const options = await screen.findAllByRole("option");
  const match = options.find((o) => o.textContent?.trim() === label);
  if (!match) throw new Error(`no option labelled "${label}"`);
  await fireEvent.click(match);
  await waitFor(() => {
    if (screen.queryByRole("listbox")) throw new Error("listbox still open");
  });
}

/**
 * Reads the label a `Select` currently shows.
 * @param control - The `Select` trigger button, or the native select it fell back to.
 * @returns The visible label of the chosen option.
 * @example
 * ```
 * // test fixture; `trigger` is the rendered Select's control
 * declare const trigger: HTMLElement;
 * selectedLabel(trigger);
 * ```
 */
export function selectedLabel(control: HTMLElement): string {
  if (control instanceof HTMLSelectElement) return control.selectedOptions[0]?.textContent?.trim() ?? "";
  return control.textContent?.trim() ?? "";
}
