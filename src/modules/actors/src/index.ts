import { ACTOR_SHEET_SECTION_CONTRACT, INSPECTOR_SECTION_CONTRACT, PANEL_CONTRACT, TOUR_CONTRACT, type Module } from "@shadowcat/core";
import ActorSheetSection from "./ActorSheetSection.svelte";
import ActorsPanel from "./ActorsPanel.svelte";
import TokenInspectorSection from "./TokenInspectorSection.svelte";
import { actorsTour } from "./tour";

/** Actor create/list/pick panel plus the selected-token section of the Inspector. Requires the
 * panel-manager's contract and the inspector-section contract; contributes ActorsPanel
 * launcher-closed by default, and its token-option editors as a section of the actor sheet
 * (ACTOR_SHEET_SECTION_CONTRACT, provided by the actor sheet module). */
export const actors: Module = {
  manifest: {
    id: "actors",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT, INSPECTOR_SECTION_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "actors:panel",
      contract: PANEL_CONTRACT,
      order: 1,
      component: ActorsPanel,
      panel: { icon: "actors", labelKey: "actors.tab", group: "content" },
    });
    ctx.contributions.contribute({
      id: "actors:inspector-token",
      contract: INSPECTOR_SECTION_CONTRACT,
      component: TokenInspectorSection,
      inspectorSection: { labelKey: "actors.tokenInspectorLabel", appliesTo: "token" },
    });
    ctx.contributions.contribute({ id: "actors:sheet-section", contract: ACTOR_SHEET_SECTION_CONTRACT, order: 0, component: ActorSheetSection });
    ctx.contributions.contribute({ id: "actors:tour", contract: TOUR_CONTRACT, component: null, tour: actorsTour });
  },
};
