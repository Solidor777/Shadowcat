import { fireEvent } from "@testing-library/svelte";

/**
 * Opens the app dropdown behind `trigger` and returns its option elements.
 * @param trigger - The dropdown's trigger button.
 * @returns The option elements in display order.
 * @example
 * ```
 * const options = await openOptions(screen.getByLabelText("gameSettings.dice.mode"));
 * ```
 */
async function openOptions(trigger: HTMLElement): Promise<HTMLElement[]> {
  await fireEvent.click(trigger);
  return Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
}

/**
 * Opens the app dropdown behind `trigger` and clicks the option holding `value`.
 * @param trigger - The dropdown's trigger button.
 * @param value - The option's value.
 * @example
 * ```
 * await pickOption(screen.getByLabelText("gameSettings.dice.mode"), "success_count");
 * ```
 */
export async function pickOption(trigger: HTMLElement, value: string): Promise<void> {
  const option = (await openOptions(trigger)).find((o) => o.dataset.value === value);
  if (!option) throw new Error(`no option with value "${value}"`);
  await fireEvent.click(option);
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
 * Reads the option values, labels and chosen value of the app dropdown behind `trigger`, leaving it closed.
 * @param trigger - The dropdown's trigger button.
 * @returns The option values and labels in display order, and the chosen value (null when none is chosen).
 * @example
 * ```
 * const { values, selected } = await readOptions(screen.getByLabelText("gameSettings.dice.mode"));
 * ```
 */
export async function readOptions(trigger: HTMLElement): Promise<DropdownReading> {
  const options = await openOptions(trigger);
  const result = {
    values: options.map((o) => o.dataset.value ?? ""),
    labels: options.map((o) => o.textContent?.trim() ?? ""),
    selected: options.find((o) => o.getAttribute("aria-selected") === "true")?.dataset.value ?? null,
  };
  await fireEvent.click(trigger);
  return result;
}
