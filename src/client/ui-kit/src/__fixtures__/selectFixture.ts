import { fireEvent, screen, waitFor } from "@testing-library/svelte";

/** An option picked by its value rather than its visible label. */
export interface OptionValueChoice {
  /** The option's value (the `data-value` of a listbox option, the `value` of a native option). */
  value: string;
}

/**
 * Chooses an option of a `Select` by its visible label, or by value with `{ value }`. A listbox
 * trigger is opened and the option clicked; a native select (a list past `SELECT_MENU_MAX_OPTIONS`)
 * gets the matching option's value and a change event.
 * @param control - The `Select` trigger button, or the native select it fell back to.
 * @param choice - The translated text of the option to choose, or `{ value }` for its value.
 * @returns Resolves once the listbox has closed.
 * @example
 * ```
 * // test fixture; `trigger` is the rendered Select's control
 * declare const trigger: HTMLElement;
 * await pickOption(trigger, "Circle");
 * await pickOption(trigger, { value: "circle" });
 * ```
 */
export async function pickOption(control: HTMLElement, choice: string | OptionValueChoice): Promise<void> {
  const byValue = typeof choice === "string" ? null : choice.value;
  const describe = byValue === null ? `labelled "${String(choice)}"` : `with value "${byValue}"`;
  if (control instanceof HTMLSelectElement) {
    const match = Array.from(control.options).find((o) =>
      byValue === null ? o.textContent === choice : o.value === byValue,
    );
    if (!match) throw new Error(`no option ${describe}`);
    await fireEvent.change(control, { target: { value: match.value } });
    return;
  }
  await fireEvent.click(control);
  const options = await screen.findAllByRole("option");
  const match = options.find((o) => (byValue === null ? o.textContent?.trim() === choice : o.dataset.value === byValue));
  if (!match) throw new Error(`no option ${describe}`);
  await fireEvent.click(match);
  await waitFor(() => {
    if (screen.queryByRole("listbox")) throw new Error("listbox still open");
  });
}

/** What an open dropdown shows. */
export interface DropdownReading {
  /** The option values in display order. */
  values: string[];
  /** The option labels in display order. */
  labels: string[];
  /** The chosen option's value, or null when none is chosen. */
  selected: string | null;
}

/**
 * Reads the option values, labels and chosen value of the `Select` listbox behind `trigger`, leaving it closed.
 * @param trigger - The `Select` trigger button.
 * @returns The option values and labels in display order, and the chosen value (null when none is chosen).
 * @example
 * ```
 * // test fixture; `trigger` is the rendered Select's trigger button
 * declare const trigger: HTMLElement;
 * const { values, selected } = await readOptions(trigger);
 * ```
 */
export async function readOptions(trigger: HTMLElement): Promise<DropdownReading> {
  await fireEvent.click(trigger);
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
  const result = {
    values: options.map((o) => o.dataset.value ?? ""),
    labels: options.map((o) => o.textContent?.trim() ?? ""),
    selected: options.find((o) => o.getAttribute("aria-selected") === "true")?.dataset.value ?? null,
  };
  await fireEvent.click(trigger);
  return result;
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
