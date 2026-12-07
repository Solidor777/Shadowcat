# Observations: gm-scene-prep on desktop

Method: all three skills loaded. Viewed 1920 steps 05,07-16,18-22,24-26,29-31 and 1366 steps 05,10,11,15,18,22,25,30. Not viewed: other steps (login 01-04, 06, 17, 23, 27, 28, 32, 33), judged from run.json only. Source reading was limited to one grep of scene-tools (ToolRail.svelte:975); causes below are mostly unverified. Paths are relative to C:\Dev\Shadowcat\docs\ux-audit\media\before\gm-scene-prep\ (abbreviated D1920 = desktop-1920/gm/, D1366 = desktop-1366/gm/).

## Run facts
- desktop-1920: chromium, not emulated, outcome complete, floorMs 6.87. 33 steps: ok 24, blocked 5 (13 set-grid-size, 19 draw-region, 22 set-light-radius, 25 select-actor), skipped 3 (27, 32, 33). Count check: blocked = 13,19,22,25 = 4; ok = 26. Run notes: no name field for scene ("Scene N"); no save button (settings write on change); set-grid-size did not complete; no drag-actor-to-stage gesture (place by selecting row then tapping stage); asset tiles drag only onto folders; stage host exposes no light-radius/selection attribute (weak feedback signal).
- desktop-1366: chromium, not emulated, outcome complete, floorMs 6.04. 33 steps: blocked 8 (11, 13, 15, 16, 19, 22, 25, 31), skipped 4 (12, 32, 33, 27), rest ok. Same run notes.
- Tablet profiles are not in this dispatch.

## Strengths
- S1: Launcher -> panel opens are instant: 62-124 ms feedback vs floor ~7 ms (steps 06, 07, 08, 09, 10, 24, 29 both profiles). Evidence: run.json steps 6-10 (D1920, D1366).
- S2: Scene list row is clear: thumbnail, name, Active / Viewing badge, and four labelled text actions; the "Viewing a scene other than the active one." banner with a "Follow active" button explains a mode the GM could miss. Evidence: D1920/09-view-scene.png (step 09).
- S3: Selected tool gets a strong blue fill (Wall, Light, Place token), so the active tool is obvious. Evidence: D1920/14-choose-wall-tool.png, 20-choose-light-tool.png, 26-choose-place-tool.png.
- S4: Wall drawing gives live red preview and the finished wall is visible; light placement shows a yellow radius ring and marker immediately. Evidence: D1920/15-draw-wall-1.png, 16-draw-wall-2.png, 21-place-light.png (step 21 feedback 247 ms).
- S5: Placed token art appears on the grid where clicked, with a white ring, and the asset picker tiles in the tool strip show the selected asset with a blue outline. Evidence: D1920/31-place-token-art.png, 30-pick-token-art.png.
- S6: Empty-state helper text "Pick an asset, then click the map to place a token." tells the user the next step. Evidence: D1920/29-open-asset-browser.png.
- S7: No notable layout shift: login CLS 0.033 / 0.046, world entry about 0.0003-0.0008, all others 0. Evidence: run.json steps 1 and 5 (both profiles).

## Problems
### O1: Tool options are crammed into the 50 px tool strip
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered.
- Observed: the tool rail is a ~50 px column. Tool names truncate ("Select / Move" wraps over three lines, "Regio", "Meas", "Cente on my token"). Per-tool options (region behavior select, light Enabled / Intensity / Bright radius / Dim, asset picker hint) render inside the same column: the select shows "impas" clipped and its open list is wider than the strip; labels such as "Intensi" and "Bright radius (cells)" wrap one word per line; the hint "Pick an asset, then click the map to place a token." is a 10-line tall ragged column. The rail scrolls internally, so the options push the tool buttons off the top.
- Evidence: D1920/18-configure-region.png (step 18), D1920/22-set-light-radius.png (step 22), D1920/29-open-asset-browser.png (step 29), D1366/18-configure-region.png (step 18).
- Cause (inferred from source): ToolRail.svelte:975 renders the region behavior select inside the rail; the rail width appears fixed.
- Fix size: small for truncated labels and wrapping (labels, size, spacing). Moving the options to a separate panel would be big (moves controls between panels).
- Suggested change: widen the rail or use icons plus tooltips for tool names, and give each option a full label with a fixed input width; at minimum stop clipping labels.

### O2: Stacked panels overlap each other and clip content with no scroll cue
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered.
- Observed: each newly opened panel (Game settings, Actors, Assets) is placed on top of the one above and cuts it off mid-row. Scene 2 row is half hidden behind the Game settings header; "Mock Hero A" row is cut by the Assets header; the Assets panel shows only the folder column and the first filter row; "Movement model" settings are cut at "Engine default". No scrollbar or fade indicates more content. The Chat panel keeps a large, mostly empty area above while the working panels are squeezed.
- Evidence: D1920/29-open-asset-browser.png (step 29), D1920/25-select-actor.png (step 25), D1366/10-open-scene-config.png (step 10), D1366/30-pick-token-art.png (step 30).
- Cause (inferred from source): not read; likely the panel layout splits the right column evenly and each panel clips its own overflow.
- Fix size: big (changes default panel arrangement) for resizing or collapsing chat; small for a visible scrollbar or overflow cue.
- Suggested change: give working panels a minimum height and show a scrollbar; collapse empty panels.

### O3: Scene configuration, background picker and actor list are unreachable at 1366
- Profiles: desktop-1366 (and 1920 for actor list and grid size). Severity: Blocker at 1366 for choosing a background; Major elsewhere.
- Dimension: flow / rendered.
- Observed: at 1366 the background thumbnails are hidden behind the Game settings panel (step 11 blocked, step 12 skipped); the screenshot shows the Scene 2 row covered, with nothing to scroll. At both sizes the grid-size input is outside the visible area (step 13 blocked) and the actor row to select is outside the visible area (step 25 blocked), because the panels are only ~100 px high. The user would have to resize panels by hand, which nothing hints at.
- Evidence: D1366/11-pick-background.png (step 11), D1366/10-open-scene-config.png (step 10), D1920/25-select-actor.png (step 25), D1920/13-set-grid-size.png (step 13), D1366/13-set-grid-size.png.
- Cause (inferred from source): same as O2.
- Fix size: small (min panel height / scroll) ; big if the layout changes.
- Suggested change: make panels scroll and open new panels with room for at least their primary content.

### O4: Configure opens a panel called "Game settings" with scene-level controls and no scene name
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: choosing Configure on Scene 2 opens a panel headed "Game settings" with "Movement restriction", "Movement model" and a repeated "Engine default" line under each; the panel does not say which scene it edits. The scene has no name field (run notes), so scenes stay "Scene 1/2". Each "Engine default" caption has no visual link to its control. Settings save on change with no confirmation.
- Evidence: D1920/10-open-scene-config.png (step 10); run.json notes (name-scene, save-scene-config).
- Fix size: small (labels, text) for the title and grouping; a name field is a new control (big).
- Suggested change: title the panel with the scene name, put the "Engine default" caption inline with its field, add a saved indicator.

### O5: Page-size dead area in Chat panel; stage becomes small
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: at 1920 the stage gets 935 px of 1920 and Chat takes the full right half with a large empty body (step 05); at 1366 the stage is 660 px wide. The wall, light and token work happens in the smaller area while the tool rail scrolls.
- Evidence: D1920/05-enter-world.png, D1366/05-enter-world.png.
- Fix size: big (default arrangement).
- Suggested change: default scene-prep layout with the stage larger and chat narrower.

### O6: Light radius preview is larger than the viewport with no explanation
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the default light ring (about 4 cells) extends beyond the visible stage and a ring is cut at the edges; the radius cannot be seen being edited because the field (step 22) is off-screen in the rail.
- Evidence: D1920/21-place-light.png (step 21), D1366/22-set-light-radius.png (step 22).
- Fix size: small.
- Suggested change: keep the radius field visible beside the light or show a radius handle.

### O7: Slow feedback on a few steps
- Profiles: both. Severity: Minor. Dimension: responsiveness.
- Observed: feedbackMs minus floorMs (about 7 ms): enter-world 609 / 552 ms (step 05); configure-region 538 / 549 (step 18); choose-place-tool 551 / 752 (step 26); pick-token-art 505 / 814 (step 30); wall drags 958 and 891 ms at 1920 (steps 15, 16, drag duration may be counted). Nothing on screen shows progress in these waits; there is no loading state after Enter world (step 05 shows an empty stage).
- Evidence: run.json steps 5, 18, 26, 30 (both profiles), steps 15 and 16 (D1920).
- Timing: all under 1 s, so no progress indicator is mandated, but 0.5-0.8 s for a tool toggle is noticeable.
- Fix size: small.
- Suggested change: investigate the cost of switching tools and opening the asset picker; add pressed state.

### O8: Region cannot be drawn: target cell covered by panel
- Profiles: both. Severity: Minor (script cause suspected, see Harness issues). Dimension: flow.
- Observed: step 19 blocked: cell (10,3) is covered by button.sc-tab-menu-btn (1920) or p.hint (1366); the screenshot shows the region-behavior dropdown still open over the rail.
- Evidence: D1920/19-draw-region.png (step 19), run.json step 19.

## Functional bugs
- F1: Grid size does not take effect in the run (run notes: "set-grid-size did not complete; later cells are converted at the grid size in effect, 100 px"). Steps to reproduce: create scene, view it, open Configure, try the grid size field (off screen). Not confirmed as a bug in the product; it is an unreachable control (see O3). Evidence: run.json step 13 (both).
- F2: The new-scene stage shows no feedback at New scene (step 08): stage still shows Scene 1 (tokens and walls) after creating Scene 2, which could confuse. Observed in D1920/08-create-scene.png; this is by design (active scene stays) so listed as Minor flow, not bug: Scene 2 row has a generic icon and no hint that it is empty.

## Harness issues
- Step 15/16 (draw-wall-1/2, desktop-1366): target cell (8,2) covered by div.dv-void-container, blocked; script aimed at a cell outside the stage because the stage is only 660 px wide at 1366. Also a UI size issue (O5).
- Step 19 (draw-region, both): cell (10,3) lies in the right-hand panel area at both widths; script aim.
- Step 31 (place-token-art, 1366): cell (6,8) outside visible area, script aim.
- Steps 11-13, 22, 25: control off screen; judged from screenshots as UI cause (O3), not script.
- Step 22: the stage host exposes no light-radius attribute; weak feedback signal (run notes).
- Steps 27, 32, 33: skipped because step 25 was blocked (dependency, not a UI result).
- Step 31 (1920) light-click placed token at a different position than the light; not an issue.

## UNREACHED
- Screens not viewed: 01-04, 06, 17, 23, 27, 28, 32, 33 on both profiles, and 1366 steps 07-09, 12-14, 16, 19-21, 24, 26, 29, 31. No keyboard.png file read (keyboard null on all desktop steps). Source read only at ToolRail.svelte:975. video.webm not watched.

## Decisions
- Counted blocked/skipped from run.json directly; a blocked step is a UI problem only when the screenshot showed a panel or rail too small to reach the control.
- Treated feedbackMs minus floorMs as feedbackMs (floor about 7 ms).
