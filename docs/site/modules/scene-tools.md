# scene-tools

## Purpose

The canvas tool rail: place / select / move / draw / template / measure / ping /
wall / region tools. Contributes into core-ui's toolrail surface and drives the
canvas exclusively through public seams — it never imports core-ui or render
internals (the contract-only element boundary).

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `scene-tools:toolrail` | `shadowcat.surface:toolrail` | `ToolRail` | — |
| `scene-tools:options` | `shadowcat.panel` | `ToolOptionsPanel` | label "Options", icon `toolOptions`, docked right in group `tool-options` (order -10), starts closed for players and spectators |
| `scene-tools:inspector` | `shadowcat.panel` | `InspectorPanel` | label "Inspector", icon `inspector`, docked right in group `inspector` (order 100), starts closed |
| `scene-tools:inspector-wall`, `-light`, `-region`, `-drawing`, `-template` | `shadowcat.inspector-section` | `SelectionInspector` | `appliesTo` the matching entity type |
| `scene-tools:edge-arrows` | `shadowcat.stage-overlay` | `EdgeArrows` | an arrow at the screen edge for each off-screen token: a player's own tokens, a GM's selected tokens |
| `scene-tools:tour` | `shadowcat.tour` | none | tour `scene-tools.intro`, first use (anchors `scene-tools.rail` and one per tool) |
| `scene-tools.toolLabels` | `shadowcat.settings-section` | `SettingRow` | user setting "Tool names" in Appearance: `names` (default) prints each tool's short name under its icon on a touch screen; `hold` shows the name while a finger rests on the icon. A fine pointer keeps the tooltip and shows neither |

## Components

- `ToolRail.svelte` — tool buttons, pan-to-owned, the Fit button and the moves-paused chip. Emotes are sent from the chat box (see `chat-composer`). It
  owns the `ToolController` and publishes it through `toolControllerHost`.
- `ToolOptionsPanel.svelte` / `ToolOptions.svelte` — the `scene-tools:options` panel: the active
  tool's options, or "No options".
- `InspectorPanel.svelte` — the `scene-tools:inspector` panel: the contributions of the inspector-section
  contract that apply to the one selected object, or "Nothing selected".
- A player's select-tool drag of several tokens is one request and one change to undo. A token the
  server refuses or stops does not hold back the others.
- With the select tool, a right click (long press on touch) on a token, or for a GM a wall, light,
  region, drawing or template, opens a menu with Delete. A token that is part of a selection deletes
  the whole selection. A right-button drag still moves or pans, and a long press on a door toggles it
  as a press does. A tool offers this by implementing `SceneTool.onContextMenu`.
- `SelectionInspector.svelte` — the module's own inspector section (wall, light, region, drawing and
  template editors).
- `AssetPicker.svelte` — background/art picker used by placement flows.
- `LevelsEditor.svelte` — the floor editor the GM-only `levels` rail tool shows in the options
  panel for the viewed scene: add/remove/edit a level's name, elevation band (`[bottom, top)`) and
  background. It commits the WHOLE `SceneEngine.levels` array on any edit, in one `/engine/levels`
  write. Another module turns the tool on with `ctx.scene.requestTool("levels")`.
  The stage draws the viewed level's background picture. A level with no picture shows the scene's own
  picture, and the scene's picture position and scale apply to a level picture too. A floor change
  swaps the picture and does not move the camera.
- `RegionTriggerTeleportEditor.svelte` — a region trigger row's `Teleport`
  effect editor: destination scene (live search; untouched = the region's own
  scene), x/y, pick-on-stage targeting, elevation, and a VFX asset picker.

## Contracts & seams

- **Requires** `shadowcat.surface:toolrail` (multi, from core-ui), `shadowcat.panel` and the settings-section contract (for the tool-names setting); depends on
  `core-ui ^0.1.0`.
- **Provides** `STAGE_OVERLAY_CONTRACT` (`shadowcat.stage-overlay`, multi) for the edge arrows.
- **Provides** `INSPECTOR_SECTION_CONTRACT` (`shadowcat.inspector-section`, multi). A contribution carries
  `inspectorSection: InspectorSectionMeta` — `{ labelKey, order?, appliesTo }` where `appliesTo` is one of
  `"token"`, `"wall"`, `"light"`, `"region"`, `"drawing"`, `"template"` — and a component that
  receives `{ id: string }`, the selected object's document id. The inspector shows every section
  whose `appliesTo` matches the selected object's type, sorted by `order` (default 0), each under a
  heading from `labelKey`. A minimal section:

  ```ts
  ctx.contributions.contribute({
    id: "my-module:token-notes",
    contract: INSPECTOR_SECTION_CONTRACT,
    component: TokenNotes, // a Svelte component with a `{ id: string }` prop
    inspectorSection: { labelKey: "myModule.notes", appliesTo: "token", order: 10 },
  });
  ```
- Drives `ctx.scene` (active tool, snap, drag), `ctx.actorSelection` (what the
  place tool stamps), `ctx.tokenSelection`, `ctx.sendPing`, and the
  `pathfind`/`moveRequest` seams for gated movement.
- **Elevation-band stamping**: `ToolContext.viewedLevelBand`/
  `viewedLevelBottom` (resolved by `ToolRail` from `ctx.viewedLevel` + the
  viewed scene's `levels`) stamp newly-authored geometry to the currently
  viewed floor — `viewedLevelBand` (a `{bottom,top}` pair) onto walls/
  regions/drawings/templates' `/engine/elevation`, `viewedLevelBottom` (a
  point value) onto newly-placed tokens/lights'. Absent/no viewed level ⇒
  `elevation: null` (today's behavior for a level-less scene, unchanged).
  `editWallElevation`'s band-edit logic is factored into a shared
  `editElevationBand` helper, reused by the region/drawing/template
  elevation-band editors (`editRegionElevation`/`editDrawingElevation`/
  `editTemplateElevation`): the select tool picks a region/drawing/template
  shape (`topRegionAt`/`topDrawingAt`/`topTemplateAt` in `hit-test.ts`, reusing
  the SAME tessellation `regionShapeSpec`/`drawingShapeSpec`/`templateShapeSpec`
  the corresponding render-layer view draws from) into
  `ToolController.editingEntity`, and `ToolRail` renders the matching
  elevation-band editor. Shape/fill/stroke/color/behavior/cost/secrecy/triggers
  remain create-only for all four kinds (region/drawing/template/wall) — a GM
  re-authors those by delete+recreate.
- **Sense-blocking regions**: the region tool carries three checkboxes
  (`ToolController.regionOccludesSight`/`regionOccludesLight`/
  `regionOccludesSound`) that persist as `RegionEngine.occludes` on the next
  region (none ticked persists `null`; the server rejects an all-false block).
  The region editor edits the same three flags on an existing region through
  `/engine/occludes`, writing `null` when the last one is cleared. The region
  layer draws each sense on its own channel (`regionShapeSpec`): sight swaps
  the fill for a pale haze, light darkens and thickens the rim, sound dashes
  the ring (`ShapeNodeSpec.stroke.dash`, painted by `PixiBackend` as one
  subpath per dash from `dashPath`). The server turns the covered-cell outline
  into walls for the blocked senses; movement is unaffected.
- **`Teleport` region trigger**: `ToolController.beginPickPortalTarget`/
  `endPickPortalTarget` capture one stage click as the trigger's destination
  x/y, temporarily roaming the viewed scene (`ToolContext.setGmViewedScene`,
  sourced from `AppContext.setGmViewedScene`) to the authored destination
  scene while picking, then restore both the original scene and the
  previously active tool.

- **Client copies of server bounds**: `scene-tools/src/__fixtures__/server-bounds.json` is the
  shared fixture both sides test against (`server-bounds.test.ts` here and the server's
  `client_bounds_parity` test), so a bound changed on one side fails the other.

- **Turning on a tool by id**: any module can turn on a scene tool through the `ctx.scene` bridge.
  `requestTool(id: string): boolean` returns `true` when the tool is now active. It returns `false` when
  scene-tools is not running, `id` names no tool, or the user's role may not use that tool (the
  GM-only tools are the rows of `GM_ONLY_TOOLS`, the one definition `ToolRail` also hides its buttons
  by). A request for the tool that is already active leaves it active. Scene-tools answers through
  `onToolRequest(handler)`, which stores one handler (a later call replaces it) and returns a remove
  function that clears the handler only while it is still the current one. Both members work before the
  Stage mounts. After a successful request the `scene-tools:options` panel opens so the tool's options
  show.

  ```ts
  ctx.scene.requestTool("wall"); // true for a GM; false for a player
  ```

- **Grid edit mode**: the GM-only `grid` tool (in `GM_ONLY_TOOLS`, with no rail button and no canvas
  gesture) lines the map picture up with the grid. The "Edit grid" button in the scene settings turns it on with
  `ctx.scene.requestTool("grid")`. The keys move the map picture under the fixed grid: the arrow keys move it 1
  px (Shift: 10 px), `=`/`+` and `-` change the cell size by 1 px (Shift: 5 px), `.` and `,` change the map scale by
  1% (Shift: 5%). Enter keeps (unless focus is on a button, link, tab, menu item or other control that acts on Enter itself, which then gets its own action) and Escape cancels. The keys are module keybindings, so they show in the shortcut list
  and can be rebound; they are live only while the tool is active. The options panel shows a readout and on-screen
  buttons for the same steps (at least 44 px, hold to repeat) with a Fine/Coarse toggle for Shift, and Keep and
  Cancel buttons. A "Detect" button looks for a printed grid on the scene's background picture, only when
  clicked: when the spacing found along the columns and along the rows agrees within 3%, the draft cell size becomes
  that spacing times the draft map scale, and the user still decides with Keep or Cancel; otherwise the panel shows
  "No grid found" and the draft is unchanged. A hint beside the button says it needs a printed grid. Keep writes one `Update` with the changed fields (`/engine/grid/size`,
  `/engine/backgroundOffset`, `/engine/backgroundScale`) only; the cell size stays at 1 or more and the scale
  between 0.1 and 10. While the mode is open the draft draws live on this client only, through
  `ctx.scene.previewGrid(draft | null)` (`GridPreview`: `size`, `offsetX`, `offsetY`, `scale`). A mod that
  implements `SceneToolHost` in its own tests must add `previewGrid`. `KeybindingOptions` (from
  `@shadowcat/core`) gains an optional `when(event: KeyboardEvent): boolean`: a binding whose `when` returns `false` stays
  listed and rebindable but neither claims its key nor calls `preventDefault`; the event lets a binding skip a
  keystroke by its target.

  ```ts
  ctx.scene.requestTool("grid"); // true for a GM; false for a player
  ```

- **Fitting the view**: `ctx.scene.fitToVisible(): void` fits the camera to the part of the map the viewer can
  see: the whole scene for a viewer with no fog, the revealed area for a fogged one. The scale stays between
  `FIT_MIN_SCALE` (0.25) and `FIT_MAX_SCALE` (2). The stage also fits once when a scene first loads. A mod that
  implements `SceneToolHost` in its own tests must add `fitToVisible`. `@shadowcat/render` exports
  `fitTransform(rect, viewport)` and the `FIT_*` constants; `@shadowcat/ui-kit` exports
  `ownedTokenIds(documents, selfId, sceneId)`, the ids of the scene's tokens a user effectively owns, and
  `effectiveTokenId(input)` / `effectiveTokenFor(ctx)`, the selected token or, for a player with nothing selected,
  the token they implicitly mean (their default actor's token in the viewed scene, else their only owned token).
  `TokenEngine.show_owner_ring?` (absent = on) turns the coloured "mine" ring off for one token.

  ```ts
  ctx.scene.fitToVisible();
  ```

## Pointers

- Source: `src/modules/scene-tools/`
- API: [`@shadowcat/module-scene-tools`](/api/ts/modules/_shadowcat_module-scene-tools.html)
