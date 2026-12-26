// The user settings window as data: its pages, and the registered rows with their values. The
// window, the user-settings transfer and an agent's tools all read and write through here, so they
// cannot disagree about what there is to set.
import { SETTINGS_SECTION_CONTRACT, type Contribution, type ContributionRegistry, type SettingsSectionTransfer } from "@shadowcat/core";
import { groupSections, type AppContext, type SettingsCategory } from "@shadowcat/ui-kit";
import type { SettingField } from "./registerSetting";

/** One built-in page and the ids of the sections the window itself draws on it. */
export interface BuiltinPage {
  /** The page's category id. */
  id: string;
  /** The window's own sections on it, in display order; contributed sections join after them. */
  sections: string[];
}

/** The built-in pages in the window's order, with the sections this viewer gets.
 * @param role The viewer's role in the world.
 * @param serverRole The viewer's role on the server.
 * @returns Every built-in page; a page left without any section is not shown.
 * @example
 * ```ts
 * import { builtinPages } from "@shadowcat/module-settings";
 *
 * builtinPages("player", "user").map((page) => page.id);
 * ```
 */
export function builtinPages(role: AppContext["role"], serverRole: AppContext["serverRole"]): BuiltinPage[] {
  const gm = role === "gm";
  const admin = serverRole === "admin";
  return [
    { id: "general", sections: ["language", "session"] },
    { id: "appearance", sections: ["theme"] },
    { id: "performance", sections: ["performance"] },
    { id: "account", sections: ["profile", "password"] },
    { id: "keys", sections: [] },
    { id: "invites", sections: gm ? ["invites"] : [] },
    { id: "agents", sections: gm ? ["agents"] : [] },
    { id: "backups", sections: [...(gm ? ["world", "settings"] : []), ...(admin ? ["server"] : [])] },
    { id: "server", sections: admin ? ["users", "trash"] : [] },
  ];
}

/** The contributed sections this viewer's settings window shows.
 * @param contributions The contribution registry.
 * @param serverRole The viewer's role on the server.
 * @returns The user-scope sections, without the admin-only ones for anyone else.
 * @example
 * ```ts
 * import { ContributionRegistry } from "@shadowcat/core";
 * import { userSections } from "@shadowcat/module-settings";
 *
 * userSections(new ContributionRegistry(), "user"); // []
 * ```
 */
export function userSections(contributions: ContributionRegistry, serverRole: AppContext["serverRole"]) {
  return contributions
    .entriesFor(SETTINGS_SECTION_CONTRACT)
    .filter(({ contribution }) => (contribution.settingsSection?.scope ?? "user") === "user")
    .filter(({ contribution }) => !contribution.settingsSection?.serverAdminOnly || serverRole === "admin");
}

/** The ids of the pages the user settings window shows this viewer.
 * @param contributions The contribution registry.
 * @param role The viewer's role in the world.
 * @param serverRole The viewer's role on the server.
 * @returns The page ids, in the window's order.
 * @example
 * ```ts
 * import { ContributionRegistry } from "@shadowcat/core";
 * import { userPageIds } from "@shadowcat/module-settings";
 *
 * userPageIds(new ContributionRegistry(), "player", "user"); // ["general", "appearance", "performance", "account"]
 * ```
 */
export function userPageIds(contributions: ContributionRegistry, role: AppContext["role"], serverRole: AppContext["serverRole"]): string[] {
  const builtins: SettingsCategory[] = builtinPages(role, serverRole).map((page) => ({
    id: page.id,
    label: "",
    description: "",
    group: "core",
    sections: page.sections.map((id) => ({ id, label: id })),
  }));
  return groupSections(userSections(contributions, serverRole), builtins, (id) => id)
    .filter((category) => category.sections.length > 0)
    .map((category) => category.id);
}

/** The built-in category page ids a row's `settingsSection.category` may name; any other row joins
 * its module's own page. */
const BUILTIN_CATEGORIES: ReadonlySet<string> = new Set(builtinPages("gm", "admin").map((page) => page.id));

/** One registered user-scope row or transfer-carrying section. */
export interface UserSettingRow {
  /** The registering module's id. */
  moduleId: string;
  /** The contribution id, which is the entry's key in a file. */
  id: string;
  /** The i18n key of its name. */
  labelKey: string;
  /** The category page the entry sits on, resolved as the settings layout resolves it. */
  category: string;
  /** The row's value binding, when the entry is a row. */
  field?: SettingField;
  /** The section's transfer, when the entry draws its own controls. */
  transfer?: SettingsSectionTransfer;
}

/**
 * Whether a contribution prop is a settings row's value binding.
 * @param value The `props.field` value.
 * @returns `true` when it is a `SettingField`.
 * @example
 * isField({ kind: "toggle", get: () => true, set: () => {} });
 */
function isField(value: unknown): value is SettingField {
  const field = value as Partial<Record<"kind" | "get" | "set", unknown>> | null;
  return typeof field === "object" && field !== null && typeof field.get === "function" && typeof field.set === "function" && ["toggle", "select", "text"].includes(field.kind as string);
}

/**
 * Lists the registered user-scope rows and transfer-carrying sections: a module's settings for
 * this person.
 * @param contributions The contribution registry.
 * @returns The entries in display order.
 * @example
 * ```ts
 * import { ContributionRegistry } from "@shadowcat/core";
 * import { userSettingRows } from "@shadowcat/module-settings";
 *
 * userSettingRows(new ContributionRegistry()); // []
 * ```
 */
export function userSettingRows(contributions: ContributionRegistry): UserSettingRow[] {
  const result: UserSettingRow[] = [];
  for (const { contribution, module } of contributions.entriesFor(SETTINGS_SECTION_CONTRACT)) {
    const meta = (contribution as Contribution).settingsSection;
    if ((meta?.scope ?? "user") !== "user") continue;
    const field = (contribution.props as Partial<Record<"field", unknown>> | undefined)?.field;
    const transfer = meta?.transfer;
    if (!isField(field) && transfer === undefined) continue;
    const moduleId = module ?? "";
    const category = meta?.category !== undefined && BUILTIN_CATEGORIES.has(meta.category) ? meta.category : "module:" + moduleId;
    result.push({ moduleId, id: contribution.id, labelKey: meta?.labelKey ?? "", category, ...(isField(field) ? { field } : {}), ...(transfer === undefined ? {} : { transfer }) });
  }
  return result;
}

/** Counts the writes made through {@link writeUserSetting}; a row reads it to know when to read
 * its value again, since a module's getter need not be reactive itself. */
let writes = $state(0);

/** The number of writes made so far. Reactive.
 * @returns The count.
 * @example
 * ```ts
 * import { userSettingWrites } from "@shadowcat/module-settings";
 *
 * userSettingWrites();
 * ```
 */
export function userSettingWrites(): number {
  return writes;
}

/**
 * Whether a registered field accepts a value.
 * @param field The field.
 * @param value The candidate value.
 * @returns `true` for a boolean on a toggle, one of the options on a select, a string on a text field.
 * @example
 * ```ts
 * import { fieldAccepts } from "@shadowcat/module-settings";
 *
 * fieldAccepts({ kind: "toggle", get: () => true, set: () => {} }, false); // true
 * ```
 */
export function fieldAccepts(field: SettingField, value: unknown): boolean {
  if (field.kind === "toggle") return typeof value === "boolean";
  if (field.kind === "select") return field.options.some((option) => option.value === value);
  return typeof value === "string";
}

/** Writes one setting. The window's row and an agent's tool both write through here.
 * @param row The entry.
 * @param value The value; the caller has checked that the field or the transfer accepts it.
 * @example
 * ```ts
 * import { writeUserSetting, type UserSettingRow } from "@shadowcat/module-settings";
 *
 * declare const row: UserSettingRow;
 * writeUserSetting(row, true);
 * ```
 */
export function writeUserSetting(row: Pick<UserSettingRow, "field" | "transfer">, value: unknown): void {
  if (row.transfer !== undefined) row.transfer.write(value);
  else if (row.field !== undefined) (row.field.set as (value: unknown) => void)(value);
  writes += 1;
}
