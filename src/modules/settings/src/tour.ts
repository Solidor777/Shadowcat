import type { TourMeta } from "@shadowcat/core";

/** The settings panel's guided tour, run from the replay list: the panel is closed by default, so
 * it is never offered automatically. Its targets are the `data-tour` anchors `Settings` sets on
 * its own root and language picker. Replaying it opens `settings:panel` first: its anchors are inside the settings panel. */
export const settingsTour: TourMeta = {
  id: "settings.intro",
  labelKey: "settings.tour.name",
  version: 1,
  audience: "any",
  scope: "global",
  panel: "settings:panel",
  trigger: "manual",
  steps: [
    { target: "settings.panel", titleKey: "settings.tour.panel.title", bodyKey: "settings.tour.panel.body", placement: { spot: "middle-left", compact: { screen: "bottom-middle" } } },
    { target: "settings.language", titleKey: "settings.tour.language.title", bodyKey: "settings.tour.language.body", placement: { spot: "bottom-middle" } },
  ],
};
