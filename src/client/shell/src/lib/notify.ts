import type { Notification, NotificationLevel, NotificationProgress, CardPlacement } from "@shadowcat/core";
import type { AppContext } from "@shadowcat/ui-kit";

/**
 * Builds `AppContext.notify` over a notification centre's `push` and `dismiss`. A call that names
 * no level posts at `"info"`; the returned handle closes the notice it posted.
 * @param push Posts a notice and returns its id.
 * @param dismiss Closes the notice with the given id if it is still showing.
 * @returns The `notify` function an `AppContext` carries.
 * @example
 * ```ts
 * declare const center: { push(level: NotificationLevel, message: string): string; dismiss(id: string): void };
 * const notify = notifyWith((level, message) => center.push(level, message), (id) => center.dismiss(id));
 * const handle = notify("Saved");
 * handle.dismiss();
 * ```
 */
export function notifyWith(
  push: (level: NotificationLevel, message: string, action?: Notification["action"], progress?: NotificationProgress, placement?: CardPlacement) => string,
  dismiss: (id: string) => void,
): AppContext["notify"] {
  return (message, level, placement, action) => {
    const id = push(level ?? "info", message, action, undefined, placement);
    return { dismiss: () => dismiss(id) };
  };
}
