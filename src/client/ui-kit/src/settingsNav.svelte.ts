/**
 * Pending category requests for settings panels, so one module can open another module's settings
 * panel on a chosen category without importing it. A stable instance held by WorldSession and
 * shared through `AppContext.settingsNav`; its record is a `$state` object mutated in place, so a
 * panel reading `pending` inside an effect or derived re-runs when a request arrives.
 *
 * The request is only recorded: opening the panel itself stays a separate `ctx.panels.open` call,
 * so a panel that is already open still receives the request.
 */
export class SettingsNav {
  /** The requested category id per panel id; an absent key means no request is waiting. */
  #pending = $state<Record<string, string>>({});

  /**
   * Records that `panelId` should show `categoryId` the next time it reads its request; replaces an
   * earlier request for the same panel. Does not open the panel.
   * @param panelId The settings panel's contribution id.
   * @param categoryId The category to show.
   * @example
   * ```ts
   * import { SettingsNav } from "@shadowcat/ui-kit";
   *
   * const nav = new SettingsNav();
   * nav.open("example:panel", "combat");
   * ```
   */
  open(panelId: string, categoryId: string): void {
    this.#pending[panelId] = categoryId;
  }

  /**
   * The category waiting to be shown in `panelId`. Reactive: reads the `$state` record.
   * @param panelId The settings panel's contribution id.
   * @returns The requested category id, or `null` when none is waiting.
   * @example
   * ```ts
   * import { SettingsNav } from "@shadowcat/ui-kit";
   *
   * const nav = new SettingsNav();
   * nav.pending("example:panel"); // null
   * ```
   */
  pending(panelId: string): string | null {
    return this.#pending[panelId] ?? null;
  }

  /**
   * Clears the request waiting for `panelId`; the panel calls it once it has shown the category.
   * @param panelId The settings panel's contribution id.
   * @example
   * ```ts
   * import { SettingsNav } from "@shadowcat/ui-kit";
   *
   * const nav = new SettingsNav();
   * nav.consume("example:panel");
   * ```
   */
  consume(panelId: string): void {
    delete this.#pending[panelId];
  }
}
