/** What the backup browser is asked to show: one document's saved versions, the saved copies that
 * hold one type, or those of the whole world or of the settings. */
export type BackupNavTarget =
  | {
      /** The document whose saved versions to list. */
      document: string;
      /** The document's name, or `null` when it has none. */
      name: string | null;
    }
  | {
      /** The document type whose copies to list, single backups among them. */
      docType: string;
    }
  | {
      /** Which copies to list. */
      scope: "world" | "settings";
    };

/**
 * The pending request for the backup browser, so a document's menu or the settings can open it on
 * one thing without importing it. A stable instance held by WorldSession and shared through
 * `AppContext.backupNav`; the request is `$state`, so a panel reading `pending` inside an effect
 * or derived re-runs when a request arrives.
 *
 * The request is only recorded: opening the panel stays a separate `ctx.panels.open` call, so a
 * panel that is already open still receives the request.
 */
export class BackupNav {
  /** The waiting request; replaced whole, so it needs no deep proxy. */
  #pending = $state.raw<BackupNavTarget | null>(null);

  /**
   * Records what the backup browser should show the next time it reads its request; replaces an
   * earlier one. Does not open the panel.
   * @param target What to show.
   * @example
   * ```ts
   * import { BackupNav } from "@shadowcat/ui-kit";
   *
   * const nav = new BackupNav();
   * nav.open({ scope: "world" });
   * ```
   */
  open(target: BackupNavTarget): void {
    this.#pending = target;
  }

  /**
   * The request waiting to be shown. Reactive: reads the `$state` value.
   * @returns The waiting request, or `null` when none is.
   * @example
   * ```ts
   * import { BackupNav } from "@shadowcat/ui-kit";
   *
   * new BackupNav().pending(); // null
   * ```
   */
  pending(): BackupNavTarget | null {
    return this.#pending;
  }

  /**
   * Clears the waiting request; the panel calls it once it has shown it.
   * @example
   * ```ts
   * import { BackupNav } from "@shadowcat/ui-kit";
   *
   * const nav = new BackupNav();
   * nav.consume();
   * ```
   */
  consume(): void {
    this.#pending = null;
  }
}
