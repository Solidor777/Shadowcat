# Observations: gm-scene-prep on ipad

Reviewed with ux-foundation, web-ux-design and ui-design-craft. All iPad results are Playwright WebKit touch emulation, not real devices. Screenshots read: portrait steps 01, 05-14, 17, 20, 21, 24-26, 29, 33; landscape steps 05, 10, 11, 13, 14, 21, 22, 24, 25, 29. The remaining step screenshots are the same state as a neighbour (skipped or dependent steps) and were not opened. Both profiles are role gm only. Paths below are relative to docs/ux-audit/media/before/gm-scene-prep/.

## Run facts
- ipad-portrait (834x1194 screenshots): browser webkit, emulated true, outcome "complete", floorMs 7.77. Step outcomes {"ok":19,"blocked":4,"skipped":10} feedback min 164 max 1024 (ms). Blocked: 12 choose-crypt-map (covered by div.dv-sash), 13 set-grid-size (input offscreen), 21 place-light (cell (5,5) covered by button.svelte-vjjs47), 25 select-actor (button offscreen). Skipped: 15, 16, 19 (touch-drag not available on webkit), 18, 30 (swipe not available), 22, 27, 31, 32, 33 (dependencies). layoutShift 0 on every step. Slowest: enter-world 1024 ms (videoOffsetMs 2532, video.webm @ 00:02); type-password 589 ms.
- ipad-landscape (1194x834): browser webkit, emulated true, outcome "complete", floorMs 8.35. Step outcomes {"ok":19,"blocked":3,"skipped":11} feedback min 181 max 1047 (ms). Blocked: 11 pick-background (button.thumb covered by div.dv-sash), 13 set-grid-size (offscreen), 25 select-actor (offscreen). Skipped: 12, 15, 16, 19, 18, 22 (swipe), 27, 30-33. place-light succeeded (474 ms). Slowest: enter-world 1047 ms (video.webm @ 00:02, offset 2610).
- Run notes (both profiles): no scene-name control exists (scene shows as "Scene N"); no save button (each setting writes on change); set-grid-size did not complete so later cells use 100 px; the stage host exposes no light-radius or selection attribute so the only feedback for those is a canvas repaint; actors are placed by tapping the row then the stage (no drag); asset tiles drag only onto folders.
- floorMs is about 8 ms, so feedbackMs minus floorMs is effectively feedbackMs. Taps answer in 164-474 ms (above 0.1 s "instant", below 1 s). Only enter-world reaches about 1 s.

## Strengths
- S1: The login card is clean: labelled fields, full-width primary "Log in", clear hierarchy. Evidence: ipad-portrait/gm/01-open-app.png (step 01).
- S2: The Panels launcher menu uses icon plus plain-language labels (Chat, Assets, Actors, Scenes...) in a readable list with generous row height. Evidence: ipad-portrait/gm/06-open-launcher.png (step 06).
- S3: The Scenes panel states status plainly: "Active" and "Viewing" badges, the sentence "Viewing a scene other than the active one." with a "Follow active" escape, and a highlighted border on the selected row. Evidence: ipad-portrait/gm/10-open-scene-config.png (step 10); ipad-landscape/gm/10-open-scene-config.png (step 10).
- S4: The active tool is unmistakable (solid accent fill) and the tool buttons are tall enough for touch. Evidence: ipad-portrait/gm/14-choose-wall-tool.png (step 14), 17, 20; ipad-landscape/gm/14-choose-wall-tool.png (step 14).
- S5: Responsiveness is steady and no layout shifts: all tap feedback 164-474 ms with layoutShift 0 across steps (run.json steps, both profiles).
- S6: Landscape gives chat, scenes and stage side by side with the composer fully legible (message field with "Message #General" placeholder). Evidence: ipad-landscape/gm/05-enter-world.png (step 05).
- S7: Placing a light gives immediate, visible feedback: a clear ring around the point. Evidence: ipad-landscape/gm/21-place-light.png (step 21); timing 474 ms (run.json, ipad-landscape step place-light).

## Problems

### O1: Tool rail labels are clipped
- Profiles: ipad-portrait, ipad-landscape. Severity: Minor. Dimension: rendered.
- Observed: the rail is about 48 px wide; "Select / Move" wraps to three lines and loses its top and bottom, "Meas" and "Regio" and "Temp" are cut, "Snap: cell cente" and "Center on my token" are cut at the edge.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/14-choose-wall-tool.png (step 14).
- Cause (inferred from source): ToolRail.svelte .tool sets min-width/max-width: 100% against a column width derived from --input-height-coarse, with no text overflow handling (ToolRail.svelte ~1456-1470).
- Fix size: small (spacing, size, text). Rule: text and labels; touch target size.
- Suggested change: widen the rail column or use short labels plus icons with a tooltip/aria-label; never clip.

### O2: Rail mixes tools, toggles, a disabled action and six emotes in one overflowing column
- Profiles: both. Severity: Minor. Dimension: flow / tablet.
- Observed: Select, Place, Draw, Template, Measure, Ping, Wall, Region, Light, FX, two Snap toggles, "Center on my token" and emote buttons form one undifferentiated list that runs past the bottom of the viewport (portrait: thumbs-up emote cut at the status bar; landscape: stops at "Center on"). Snap toggles look identical to tools, so on/off state is not legible.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: big (moving controls between panels, grouping). Rule: moving controls between panels/changing panel layout.
- Suggested change: group scene-prep tools, snapping, and emotes with separators or a secondary panel; show toggle state.

### O3: Docked panels stack in squeezed slots and overlap one another, hiding the controls the flow needs
- Profiles: both. Severity: Major. Dimension: rendered / tablet.
- Observed: each opened panel (Scenes, Game settings, Actors, Assets) is a stacked slot with no usable height. Scenes shows the Scene 2 row cut mid-row under the Game settings tab (portrait 11); the background chooser ("No background" and two thumbnails) is cut at the slot boundary and cannot be tapped; in landscape the Scene 2 row ("Scene 2 Viewing") is half covered; the Actors panel shows one row and a faded "Locate on scene"; the Assets panel shows only the folder list and filters. The harness recorded these as blocked (covered by div.dv-sash; offscreen), and the screenshots show a UI cause.
- Evidence: ipad-portrait/gm/11-pick-background.png and 12-choose-crypt-map.png (steps 11-12); ipad-portrait/gm/25-select-actor.png (step 25); ipad-portrait/gm/29-open-asset-browser.png (step 29); ipad-landscape/gm/10-open-scene-config.png (step 10); ipad-landscape/gm/11-pick-background.png (step 11); ipad-landscape/gm/25-select-actor.png (step 25); ipad-landscape/gm/29-open-asset-browser.png (step 29).
- Timing: n/a.
- Cause (inferred from source): not read in depth; the dv-sash class suggests dockview panel splitters sit over the clipped content.
- Fix size: big (panel layout and default arrangement). Rule: changing panel layout or default arrangement.
- Suggested change: give each panel a minimum height with its own scrolling, or open panels as a single tabbed or sheet surface on tablet, and let a new panel replace rather than stack.
- Note: iPad WebKit cannot scroll in this tool; whether the content scrolls for a real user is unverified. The overlap itself is visible without scrolling.

### O4: "Configure" opens "Game settings", not a scene configuration
- Profiles: both. Severity: Major. Dimension: flow.
- Observed: tapping Configure on Scene 2 changes nothing in the Scenes panel except opening a panel titled "Game settings" with Movement restriction, Movement model, and Explored-fog pooling. The scene's background and grid size are not visible; the grid-size input was offscreen (blocked, step 13) and the background chooser is inside the Scene row instead.
- Evidence: ipad-portrait/gm/10-open-scene-config.png (step 10); ipad-landscape/gm/10-open-scene-config.png (step 10); run.json set-grid-size blocked in both profiles.
- Cause (inferred from source): SceneBrowserPanel.svelte configure() selects the scene and opens "game-settings:panel" (lines ~165-180); the per-scene section sits below world-level settings.
- Fix size: small if the panel scrolls to and highlights the per-scene section and the label names the scene; big if it becomes a separate scene panel. Rule: text and labels, focus order.
- Suggested change: title the opened section "Scene 2 settings" and scroll to it.

### O5: Portrait gives the stage under half the screen while an empty chat takes the rest
- Profile: ipad-portrait. Severity: Major. Dimension: tablet / rendered.
- Observed: the stage is about 390 px wide in an 834 px screen; the map is cropped at the right edge (tiles run under the panel) and the chat panel, with no messages, takes the top half of the right column while Scenes and Game settings are squeezed below it. A cell the script targeted for the light (5,5) lies behind the panels (blocked place-light, covered by button.svelte-vjjs47).
- Evidence: ipad-portrait/gm/09-view-scene.png (step 09); ipad-portrait/gm/21-place-light.png (step 21); run.json place-light blocked.
- Fix size: big (default arrangement, orientation-specific layout). Rule: changing panel layout or default arrangement.
- Suggested change: stack the stage above the panels in portrait, or collapse chat by default.

### O6: Empty black stage, no hint, and a 1 s wait to enter the world
- Profiles: both. Severity: Minor. Dimension: responsiveness / flow.
- Observed: after entering the world the stage is pure black with no message or action about what to do (open Scenes). enter-world took 1024 ms (portrait) and 1047 ms (landscape), above the 1 s guide, and the screenshots show only the final state, so whether a progress indicator existed during the wait is unverified.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/05-enter-world.png (step 05). Timing: enter-world feedbackMs 1024 (floor 7.77) and 1047 (floor 8.35); video.webm @ 00:02 for both (offset 2532 and 2610 ms).
- Fix size: small (empty and loading state). Rule: a missing loading or empty state.
- Suggested change: show an empty-state card ("No scene in view. Open Scenes.") and a loading indicator.

### O7: Portrait top bar is cropped
- Profile: ipad-portrait. Severity: Minor. Dimension: rendered.
- Observed: "Pause game" wraps to two lines and its text is cut at the bar's top edge; the presence avatars ("U", "U", "U") are cut at the right edge; the world id is truncated with an ellipsis, a GUID that carries no meaning. Landscape shows all of it.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/05-enter-world.png (step 05) for comparison.
- Fix size: small. Rule: truncation, spacing.
- Suggested change: no-wrap labels, shorten the id or show the world name, collapse the avatars into a count.

### O8: Portrait chat composer is crushed
- Profile: ipad-portrait. Severity: Minor. Dimension: rendered / tablet.
- Observed: the message field is about 30 px wide, its placeholder wrapping as "Me ssa"; two selects and "@doc" take the room. Landscape shows a full field.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small. Rule: spacing, size.
- Suggested change: give the field flex-grow priority or wrap the selects to a second row.

### O9: Native selects and some inputs use a serif font and a different look
- Profiles: both. Severity: Polish. Dimension: rendered (consistency).
- Observed: "Myself", "Roll mode", "See all", "visible", "grid-stepped" and the composer placeholder render in a serif face at small size, unlike the sans buttons beside them.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05); ipad-landscape/gm/10-open-scene-config.png (step 10).
- Fix size: small (theme tokens). Rule: color/type with existing tokens.
- Suggested change: set font-family: inherit on form controls.

### O10: Scene row actions wrap raggedly and the name breaks
- Profiles: ipad-portrait mainly. Severity: Minor. Dimension: rendered.
- Observed: Activate/View/Configure/Levels break across two lines with "Levels" alone on line 2; Scene 2's name wraps as "Scene / 2" beside the actions, and the inline background chooser makes the row taller than the slot (see O3). Landscape fits on one line.
- Evidence: ipad-portrait/gm/10-open-scene-config.png (step 10); ipad-portrait/gm/11-pick-background.png (step 11); ipad-landscape/gm/10-open-scene-config.png (step 10).
- Fix size: small. Rule: spacing, size.
- Suggested change: put the name on its own line, actions in a fixed 2x2 or a single row.

### O11: A scene cannot be named
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: the new scene appears as "Scene 2" with a generic map icon, and there is no way to rename it in the visible UI (run note name-scene: no such control).
- Evidence: ipad-portrait/gm/08-create-scene.png (step 08); run.json notes (name-scene).
- Fix size: big (a new control). Rule: new component or interaction pattern.
- Suggested change: add an inline rename in the scene row.

### O12: Creating a scene gives little confirmation
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: after "New scene" the new row appears at the bottom of the list with no highlight or toast, and the user must work out that View is the next step (step 09 then switches the stage and shows a "Viewing a scene other than the active one" notice).
- Evidence: ipad-portrait/gm/08-create-scene.png (step 08); ipad-portrait/gm/09-view-scene.png (step 09). Timing: create-scene 298 ms.
- Fix size: small (feedback). Rule: a missing confirmation state.
- Suggested change: highlight the new row and offer "View it now".

### O13: After placing a light there is no visible way to set its radius
- Profile: ipad-landscape (portrait blocked). Severity: Minor. Dimension: flow / tablet.
- Observed: step 21 shows a large default-radius ring wider than the stage, clipped at the panel edge, and no handle, inspector or hint; the set-light-radius step has no on-screen control in the screenshot (step 22 identical).
- Evidence: ipad-landscape/gm/21-place-light.png (step 21); ipad-landscape/gm/22-set-light-radius.png (step 22).
- Fix size: small if a radius hint is shown, big if a new inspector is needed.
- Suggested change: show a radius readout and handle after placing.

### O14: Game settings panel shows orphan "Engine default" lines and a duplicated heading
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the large "Game settings" heading repeats the tab title, and each setting is followed by a bare "Engine default" line with no clear tie to its row; "Scenes" repeats its tab title too.
- Evidence: ipad-portrait/gm/10-open-scene-config.png (step 10).
- Fix size: small. Rule: text and labels, spacing.
- Suggested change: drop the repeated heading and join the default note to its setting as helper text.

### O15: Disabled "Center on my token" gives no reason
- Profiles: both. Severity: Polish. Dimension: flow.
- Observed: the button is faded to low contrast with no explanation of why it cannot apply.
- Evidence: ipad-portrait/gm/05-enter-world.png (step 05).
- Fix size: small. Rule: a control that cannot apply says why.
- Suggested change: add a tooltip or inline reason ("You have no token in this scene").

## Functional bugs

### F1 (suspected, unverified): the map background vanishes between set-grid-size and choose-wall-tool
- Profiles: both. Severity: Major if confirmed. Dimension: flow.
- Observed: in steps 09-13 the viewed scene shows tan tiles; at step 14 (wall tool) the tiles are gone and only a dark empty grid remains, in both profiles. The two preceding actions were blocked (step 12 or 11; step 13), so the script performed no successful tap that should clear it. Possible causes (unverified): a "No background" tap that fell through, or the stage re-rendered on scene view.
- Evidence: ipad-portrait/gm/13-set-grid-size.png vs 14-choose-wall-tool.png (steps 13, 14); ipad-landscape/gm/13-set-grid-size.png vs 14-choose-wall-tool.png (steps 13, 14).
- Steps to reproduce: log in as gm, enter the world, open Scenes, tap New scene, tap View on Scene 2, tap Configure, then tap the Wall tool. Observe the stage.
- Fix size: unknown.

## Harness issues
- Step 12 choose-crypt-map, ipad-portrait: tap blocked, covered by div.dv-sash (also a UI cause, see O3).
- Step 11 pick-background, ipad-landscape: tap blocked, covered by div.dv-sash (also O3); step 12 skipped as a dependency.
- Step 13 set-grid-size, both: the input is outside the visible area; the script has no scroll route on WebKit (also O4).
- Steps 15, 16, 19, both profiles: touch-drag not available on webkit (wall and region drawing). Tool limit, not a UI problem.
- Steps 18 and 30, both profiles; step 22 in landscape: "swipe not available on webkit". Tool limit.
- Step 21 place-light, ipad-portrait: the script targeted cell (5,5), which lies behind the right-hand panels in portrait (see O5); the target should be a cell inside the visible stage.
- Step 25 select-actor, both: the actor's button is offscreen (also O3).
- Steps 22 (portrait), 27, 31, 32, 33 and landscape 12, 27, 31-33 skipped because an earlier step failed; the places they would exercise (wall, region, token placement, selection) are therefore not judged.
- Stage-only feedback (light radius, selection) has no DOM signal, so the run records a weak canvas-repaint signal; no feedbackMs exists for those steps.
- Not judged because not reached: wall, region, and light drawing by drag, token placement from actors and assets, token selection, keyboard-covered screenshots (no step reported keyboard.covered true).
