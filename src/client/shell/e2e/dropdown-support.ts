import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Whether a dropdown trigger is the native `<select>` the app dropdown falls back to for long lists.
 * @param trigger - The dropdown's trigger (an app dropdown button or a native select).
 * @returns True for a native select.
 * @example
 * ```
 * import type { Page } from "@playwright/test";
 * declare const page: Page;
 * const native = await isNativeSelect(page.getByTestId("playlist-mode"));
 * ```
 */
async function isNativeSelect(trigger: Locator): Promise<boolean> {
  return (await trigger.evaluate((el) => el.tagName)) === "SELECT";
}

/** An option picked by its visible text. */
export interface DropdownLabelChoice {
  /** The option's visible text. */
  label: string;
}

/**
 * Picks an option from an app dropdown by clicking its trigger and then the option, or from the native
 * select the dropdown falls back to above 12 options.
 * @param trigger - The dropdown's trigger.
 * @param choice - The option's value, or `{ label }` for the option's visible text.
 * @example
 * ```
 * import type { Page } from "@playwright/test";
 * declare const page: Page;
 * await pickDropdown(page.getByTestId("playlist-mode"), "soundboard");
 * ```
 */
export async function pickDropdown(trigger: Locator, choice: string | DropdownLabelChoice): Promise<void> {
  if (await isNativeSelect(trigger)) {
    await trigger.selectOption(choice);
    return;
  }
  await trigger.click();
  const options = trigger.page().getByRole("listbox").getByRole("option");
  const option =
    typeof choice === "string"
      ? trigger.page().locator(`[role="listbox"] [role="option"][data-value="${choice}"]`)
      : options.filter({ hasText: choice.label });
  await option.first().click();
}

/**
 * Picks the world role for the next invite in the invite form. The members list and the add-member
 * form carry role dropdowns of their own, so the lookup is limited to the form with the
 * "Create invite" button.
 * @param scope - The page or panel showing the invite form.
 * @param role - The visible text of the role option, such as "player".
 * @example
 * ```
 * import type { Page } from "@playwright/test";
 * declare const page: Page;
 * await pickInviteRole(page, "player");
 * ```
 */
export async function pickInviteRole(scope: Page | Locator, role: string): Promise<void> {
  const form = scope.locator("form", { has: scope.getByRole("button", { name: "Create invite" }) });
  await pickDropdown(form.getByLabel(/^Role(: .*)?$/), { label: role });
}

/**
 * Asserts the chosen value of an app dropdown (or of the native select it falls back to) by opening the list,
 * checking which option is selected, and closing it again.
 * @param trigger - The dropdown's trigger.
 * @param value - The expected option value.
 * @example
 * ```
 * import type { Page } from "@playwright/test";
 * declare const page: Page;
 * await expectDropdownValue(page.getByTestId("playlist-mode"), "soundboard");
 * ```
 */
export async function expectDropdownValue(trigger: Locator, value: string): Promise<void> {
  if (await isNativeSelect(trigger)) {
    await expect(trigger).toHaveValue(value);
    return;
  }
  await trigger.click();
  await expect(
    trigger.page().locator(`[role="listbox"] [role="option"][data-value="${value}"]`),
  ).toHaveAttribute("aria-selected", "true");
  // While open, the listbox and its popover share the trigger's accessible name; the button comes first.
  await trigger.first().click();
}

/**
 * Counts the options with a given value in an open-and-close pass over an app dropdown.
 * @param trigger - The dropdown's trigger.
 * @param value - The option value to count.
 * @returns How many options carry the value.
 * @example
 * ```
 * import type { Page } from "@playwright/test";
 * declare const page: Page;
 * const n = await countDropdownOption(page.getByLabel("Render hint for vision mode custom-1"), "custom");
 * ```
 */
export async function countDropdownOption(trigger: Locator, value: string): Promise<number> {
  if (await isNativeSelect(trigger)) return trigger.locator(`option[value="${value}"]`).count();
  await trigger.click();
  const n = await trigger.page().locator(`[role="listbox"] [role="option"][data-value="${value}"]`).count();
  await trigger.first().click();
  return n;
}
