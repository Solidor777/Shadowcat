import { ICONS, type IconName } from "./icons";

/** What a panel's `PanelMeta.icon` string draws as: the curated svg when the string names an entry
 * of `ICONS`, otherwise the string itself as text (a mod's own emoji or letter). */
export type PanelIconView =
  | {
      /** The raw svg markup of the curated icon the string named. */
      svg: string;
    }
  | {
      /** The string, drawn as plain text. */
      text: string;
    };

/** Resolves a `PanelMeta.icon` string. The one place that decides between the curated icon and the
 * text form, so every panel render site (dock tab, chips, compact switcher, launcher) agrees.
 * `Object.hasOwn` keeps an inherited member name such as `toString` from reading as an icon.
 * @param icon The `PanelMeta.icon` value.
 * @returns `{ svg }` for a name in `ICONS`, else `{ text }`.
 * @example
 * ```ts
 * import { resolvePanelIcon } from "@shadowcat/ui-kit";
 *
 * resolvePanelIcon("audio"); // { svg: "<svg ...>" }
 * resolvePanelIcon("🎲"); // { text: "🎲" }
 * ```
 */
export function resolvePanelIcon(icon: string): PanelIconView {
  return Object.hasOwn(ICONS, icon) ? { svg: ICONS[icon as IconName] } : { text: icon };
}
