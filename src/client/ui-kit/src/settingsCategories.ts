import type { Snippet } from "svelte";
import type { Contribution } from "@shadowcat/core";

/** The context key under which `SettingsLayout` publishes its settings-search state; `SettingsRow`
 * reads it to hide rows that do not match. */
export const SETTINGS_FILTER_KEY = "shadowcat.settings-filter";

/** The settings-search state shared through `SETTINGS_FILTER_KEY`. A `$state` object mutated in
 * place, so every reader sees the current query. */
export interface SettingsFilter {
  /** The text typed in the settings search; empty when no filter is active. */
  query: string;
}

/** The context key under which `SettingsSection` publishes whether the settings search matches its own
 * heading or description; `SettingsRow` reads it so a matching section keeps every row visible. */
export const SETTINGS_SECTION_KEY = "shadowcat.settings-section";

/** The state `SettingsSection` shares through `SETTINGS_SECTION_KEY`. */
export interface SettingsSectionState {
  /** Whether the settings search is active and matches the section's label or description. */
  readonly matched: boolean;
}

/** The context key under which `SettingsLayout` publishes its "Saved" sink; `SettingsChangeScope` reads it. */
export const SETTINGS_SAVED_KEY = "shadowcat.settings-saved";

/** The context key under which `SettingsChangeScope` publishes a `() => void` that reports one applied
 * change; `Select` reads it because a `Select` raises no native change event. */
export const SETTINGS_CHANGE_KEY = "shadowcat.settings-change";

/** The sink `SettingsLayout` shares through `SETTINGS_SAVED_KEY`. */
export interface SettingsSaved {
  /** Shows the "Saved" note on the open page. */
  mark(): void;
}

/** One collapsible section on a category page. A built-in section supplies `render`; a section
 * built from a contribution supplies `contribution`, whose component the layout mounts. */
export interface SettingsCategorySection {
  /** The section id, unique within its category. */
  id: string;
  /** The translated section heading, shown as the collapsible summary. */
  label: string;
  /** An optional translated line under the heading. */
  description?: string;
  /** Draws the section body; takes no arguments. */
  render?: Snippet;
  /** The contribution whose component and props make up the body, when `render` is absent. */
  contribution?: Contribution;
}

/** One page of the settings layout: a title, a one-line description and its sections. */
export interface SettingsCategory {
  /** The category id, unique across the layout. */
  id: string;
  /** The translated category name, shown in the category list and as the page title. */
  label: string;
  /** The translated one-line description shown under the page title; may be empty. */
  description: string;
  /** The id of the group heading the category is listed under. */
  group: string;
  /** The category's sections, in display order. */
  sections: SettingsCategorySection[];
}

/** A settings-section contribution paired with the module that registered it. */
export interface SettingsSectionEntry {
  /** The contribution; its `settingsSection.category` picks the page. */
  contribution: Contribution;
  /** The registering module's id; absent for a host-registered contribution. */
  module?: string;
}

/**
 * Sorts contributed settings sections into categories. A section whose `settingsSection.category`
 * equals a built-in id joins that built-in category; every other section joins one category per
 * registering module, named by `moduleName`, under the "modules" group.
 * @param sections The contributed sections with their registering module ids, in display order.
 * @param builtins The built-in categories; copied, never mutated.
 * @param moduleName Resolves a module id to the translated name of its category.
 * @param translate Resolves a section's label and description keys; defaults to returning the key.
 * @returns The built-in categories in their given order, each with its joined sections appended,
 *   then the module categories in first-seen order.
 * @example
 * const categories = groupSections([], [{ id: "general", label: "General", description: "", group: "core", sections: [] }], (id) => id);
 */
export function groupSections(
  sections: readonly SettingsSectionEntry[],
  builtins: readonly SettingsCategory[],
  moduleName: (moduleId: string) => string,
  translate: (key: string) => string = (key) => key,
): SettingsCategory[] {
  const result: SettingsCategory[] = builtins.map((category) => ({ ...category, sections: [...category.sections] }));
  const byId = new Map(result.map((category) => [category.id, category]));
  const moduleCategories: SettingsCategory[] = [];
  for (const { contribution, module } of sections) {
    const meta = contribution.settingsSection;
    const entry: SettingsCategorySection = {
      id: contribution.id,
      label: translate(meta?.labelKey ?? ""),
      description: meta?.description === undefined ? undefined : translate(meta.description),
      contribution,
    };
    const builtin = meta?.category === undefined ? undefined : byId.get(meta.category);
    if (builtin !== undefined) {
      builtin.sections.push(entry);
      continue;
    }
    const moduleId = module ?? "";
    let target = moduleCategories.find((category) => category.id === "module:" + moduleId);
    if (target === undefined) {
      target = { id: "module:" + moduleId, label: moduleName(moduleId), description: "", group: "modules", sections: [] };
      moduleCategories.push(target);
    }
    target.sections.push(entry);
  }
  return [...result, ...moduleCategories];
}
