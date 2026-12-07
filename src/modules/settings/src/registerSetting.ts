import { SETTINGS_SECTION_CONTRACT, type ModuleContext } from "@shadowcat/core";
import SettingRow from "./SettingRow.svelte";

/** One selectable option of a `"select"` `SettingField`. */
export interface SettingSelectOption {
  /** The value passed to `set` when this option is chosen. */
  value: string;
  /** i18n key of the option's visible label. */
  labelKey: string;
}

/** A single settings row's value binding: a closed union of the three control kinds
 * `SettingRow` renders. `get`/`set` are the owning module's own storage; `registerSetting`
 * never persists a value itself. */
export type SettingField =
  | {
      /** Discriminant: a checkbox. */
      kind: "toggle";
      /** Reads the current value. */
      get: () => boolean;
      /** Writes a new value. */
      set: (value: boolean) => void;
      /** The value a reset writes through `set`; a row without one is left alone by a reset. */
      default?: boolean;
    }
  | {
      /** Discriminant: a dropdown. */
      kind: "select";
      /** Reads the current value. */
      get: () => string;
      /** Writes a new value. */
      set: (value: string) => void;
      /** The selectable options, in display order. */
      options: SettingSelectOption[];
      /** The value a reset writes through `set`; a row without one is left alone by a reset. */
      default?: string;
    }
  | {
      /** Discriminant: a single-line text input. */
      kind: "text";
      /** Reads the current value. */
      get: () => string;
      /** Writes a new value. */
      set: (value: string) => void;
      /** Placeholder text, already translated; omitted for none. */
      placeholder?: string;
      /** The value a reset writes through `set`; a row without one is left alone by a reset. */
      default?: string;
    };

/** Options for `registerSetting`. */
export interface RegisterSettingOptions {
  /** The contribution id; unique across the contributing module's settings sections. */
  id: string;
  /** i18n key of the section heading and of the row's label. */
  labelKey: string;
  /** The row's value binding. */
  field: SettingField;
  /** The settings category page the row joins; see `SettingsSectionMeta.category`. */
  category?: string;
  /** Which settings window shows the row; see `SettingsSectionMeta.scope`. */
  scope?: "user" | "world";
  /** i18n key of a one-line description under the section heading. */
  description?: string;
  /** For `scope: "world"`: the key in this module's world settings slice that holds the value;
   * defaults to `id`. */
  key?: string;
}

/**
 * Wraps a field so its value lives in the module's world settings slice. `get` returns the stored
 * value, or the field's own `get()` while none is stored; `set` writes the value through
 * `settings.setWorld` and then calls the field's own `set`, so the module can react.
 * @param field The module's value binding; its `get` supplies the default.
 * @param settings The module's `ModuleContext.settings`.
 * @param key The key in the world slice.
 * @returns A field of the same kind backed by world storage.
 * @example
 * ```ts
 * import type { ModuleContext } from "@shadowcat/core";
 * import { worldBacked, type SettingField } from "./registerSetting";
 *
 * declare const settings: ModuleContext["settings"];
 * const field: SettingField = { kind: "toggle", get: () => false, set: () => {} };
 * worldBacked(field, settings, "flag");
 * ```
 */
export function worldBacked(field: SettingField, settings: ModuleContext["settings"], key: string): SettingField {
  /** The stored value when one of the field's own type is stored, else the field's own value.
   * @returns The value to show.
   * @example
   * read();
   */
  const read = (): unknown => {
    const stored = settings.getWorld()[key];
    const fallback = field.get();
    return typeof stored === typeof fallback ? stored : fallback;
  };
  /** Stores a value and tells the field.
   * @param value The new value.
   * @example
   * write(true);
   */
  const write = (value: boolean | string): void => {
    void settings.setWorld({ [key]: value });
    (field.set as (value: boolean | string) => void)(value);
  };
  return { ...field, get: read, set: write } as SettingField;
}

/**
 * Contributes one single-field settings section: a `SETTINGS_SECTION_CONTRACT` contribution
 * rendering `SettingRow` for `field`, under a `labelKey` heading in the given category. A strict subset of the raw
 * contribution shape; a module needing a richer control contributes its own component instead.
 * @param ctx The registering module's context; `contributions` is read, and `settings` when the row has `scope: "world"`, whose value then lives in the module's world settings slice (read and written through `settings`, so a GM edit reaches every client).
 * @param opts The contribution id, label key, value binding and optional category, scope and description.
 * @returns A dispose function that removes the contribution.
 * @example
 * ```ts
 * import type { ModuleContext } from "@shadowcat/core";
 * import { registerSetting } from "@shadowcat/module-settings";
 *
 * declare const ctx: Pick<ModuleContext, "contributions">;
 * let enabled = false;
 * const dispose = registerSetting(ctx, {
 *   id: "example:enabled",
 *   labelKey: "example.enabled",
 *   field: { kind: "toggle", get: () => enabled, set: (v) => (enabled = v) },
 * });
 * dispose();
 * ```
 */
export function registerSetting(
  ctx: Pick<ModuleContext, "contributions"> & Partial<Pick<ModuleContext, "settings">>,
  opts: RegisterSettingOptions,
): () => void {
  const field =
    opts.scope === "world" && ctx.settings !== undefined ? worldBacked(opts.field, ctx.settings, opts.key ?? opts.id) : opts.field;
  return ctx.contributions.contribute({
    id: opts.id,
    contract: SETTINGS_SECTION_CONTRACT,
    component: SettingRow,
    props: { field, labelKey: opts.labelKey },
    settingsSection: {
      labelKey: opts.labelKey,
      ...(opts.category === undefined ? {} : { category: opts.category }),
      ...(opts.scope === undefined ? {} : { scope: opts.scope }),
      ...(opts.description === undefined ? {} : { description: opts.description }),
    },
  });
}
