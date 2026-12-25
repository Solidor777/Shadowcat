import { INSPECTOR_SECTION_CONTRACT, PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT, STAGE_OVERLAY_CONTRACT, TOUR_CONTRACT, type InspectorSectionMeta, type Module } from "@shadowcat/core";
import { registerSetting } from "@shadowcat/module-settings";
import EdgeArrows from "./EdgeArrows.svelte";
import InspectorPanel from "./InspectorPanel.svelte";
import SelectionInspector from "./SelectionInspector.svelte";
import ToolOptionsPanel from "./ToolOptionsPanel.svelte";
import ToolRail from "./ToolRail.svelte";
import { sceneToolsTour } from "./tour";
import { GRID_KEY_BINDINGS, handlesEnterItself } from "./gridEdit";
import { toolControllerHost } from "./toolControllerHost.svelte";
import { TOOL_LABELS, toolLabelsPreference, type ToolLabels } from "./toolLabels.svelte";

export { TOOL_IDS } from "./controller.svelte";

/** One scene entity type `SelectionInspector` edits. */
interface EntitySection {
  /** The entity type the section applies to. */
  type: InspectorSectionMeta["appliesTo"];
  /** The i18n key of the section heading. */
  labelKey: string;
}

/** The scene entity types `SelectionInspector` edits, each with its section heading key. */
const ENTITY_SECTIONS: readonly EntitySection[] = [
  { type: "wall", labelKey: "tools.wall" },
  { type: "light", labelKey: "tools.light" },
  { type: "region", labelKey: "tools.region" },
  { type: "drawing", labelKey: "tools.inspectorDrawing" },
  { type: "template", labelKey: "tools.template" },
];

/** First-party canvas tools module. Contributes the tool rail into core-ui's toolrail
 * surface; owns place/select/move tools. Contributes the active tool's options and the selected
 * object's inspector as dockable panels, and provides the inspector-section contract the
 * inspector renders (its own wall, light, region, drawing and template editors are sections of
 * it). Depends on core-ui (the toolrail provider) and communicates only through public seams
 * (contributions, AppContext) — never imports core-ui internals (the contract-only element
 * boundary). */
export const sceneTools: Module = {
  manifest: {
    id: "scene-tools",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: ["shadowcat.surface:toolrail", PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT],
    provides: [
      { contract: INSPECTOR_SECTION_CONTRACT, cardinality: "multi" },
      { contract: STAGE_OVERLAY_CONTRACT, cardinality: "multi" },
    ],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "scene-tools:toolrail",
      contract: "shadowcat.surface:toolrail",
      component: ToolRail,
    });
    ctx.contributions.contribute({
      id: "scene-tools:options",
      contract: PANEL_CONTRACT,
      component: ToolOptionsPanel,
      panel: {
        icon: "toolOptions",
        labelKey: "tools.options",
        group: "play",
        defaultPlacement: { kind: "docked", zone: "right", group: "tool-options", order: -10, startClosed: ["player", "spectator"] },
      },
    });
    ctx.contributions.contribute({
      id: "scene-tools:inspector",
      contract: PANEL_CONTRACT,
      component: InspectorPanel,
      panel: {
        icon: "inspector",
        labelKey: "tools.inspector",
        group: "play",
        defaultPlacement: { kind: "docked", zone: "right", group: "inspector", order: 100, startClosed: true },
      },
    });
    for (const { type, labelKey } of ENTITY_SECTIONS) {
      ctx.contributions.contribute({
        id: `scene-tools:inspector-${type}`,
        contract: INSPECTOR_SECTION_CONTRACT,
        component: SelectionInspector,
        inspectorSection: { labelKey, appliesTo: type },
      });
    }
    ctx.contributions.contribute({
      id: "scene-tools:edge-arrows",
      contract: STAGE_OVERLAY_CONTRACT,
      component: EdgeArrows,
    });
    ctx.contributions.contribute({ id: "scene-tools:tour", contract: TOUR_CONTRACT, component: null, tour: sceneToolsTour });
    // The grid edit mode's keys. They stay registered so they show in the shortcut list and can be
    // rebound, but are live only while the grid tool is active: a live binding claims its key
    // (arrows, Enter), so an inactive one must not.
    const gridActive = (): boolean => toolControllerHost.current?.active === "grid";
    for (const { id, combo, labelKey, key, big } of GRID_KEY_BINDINGS) {
      ctx.keybindings.register(id, { defaultCombo: combo, labelKey, when: gridActive, action: () => toolControllerHost.current?.stepGrid(key, big) });
    }
    // Keep also yields Enter to a focused control (Cancel, Detect, a step button, a tab, a menu item),
    // so a keyboard user gets that control's own action instead of a write.
    const keepLive = (event: KeyboardEvent): boolean => gridActive() && !handlesEnterItself(event.target);
    ctx.keybindings.register("grid-keep", { defaultCombo: "Enter", labelKey: "tools.gridKey.keep", when: keepLive, action: () => toolControllerHost.current?.keepGrid() });
    registerSetting(ctx, {
      id: "scene-tools.toolLabels",
      labelKey: "tools.labels",
      category: "appearance",
      scope: "user",
      field: {
        kind: "select",
        get: () => toolLabelsPreference.labels,
        set: (value) => toolLabelsPreference.set(value as ToolLabels),
        default: "names",
        options: TOOL_LABELS.map((value) => ({ value, labelKey: `tools.labels${value[0].toUpperCase()}${value.slice(1)}` })),
      },
    });
  },
};
