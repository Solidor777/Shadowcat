# Observations: gm-scene-prep on android

Scope: flow gm-scene-prep (create scene, map, grid, walls, regions, lights, place tokens), profile android-tablet, role gm (the only role folder). All screenshots are under docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/ (abbreviated below as `<dir>`). Viewport in every screenshot is 1024x640, landscape only; portrait was not captured, so orientation behaviour is unverified. This is Chromium touch emulation, not a real Android tablet: real touch, real keyboard and real native pickers may differ. Video was not watched.

## Run facts

- android-tablet / gm: engine chromium, emulated true, outcome "complete", floorMs 6.12 (run.json:7-10 region), 33 steps.
- Outcomes: ok 17 (steps 1-10, 14, 17, 18, 20, 23, 24, 26, 28, 29, 30 - see run.json), blocked 8 (11, 13, 15, 16, 19, 21, 25, 31), skipped 5 (12, 22, 27, 32, 33), no no-feedback steps.
- Notes in run.json: no name-scene control ("a scene shows as Scene N"); no save-scene-config control (settings write on change); set-grid-size did not complete; set-light-radius and select-placed-token have only a canvas repaint as feedback (weak signal); no drag-actor-to-stage or drag-asset-to-stage gesture exists, a tap-select then tap-stage stands in.
- Keyboard estimate: steps 2 and 3 keyboard.covered false (fieldBottom 259.9 and 335.9 vs keyboardTop 371.2). It is an estimate, not a real keyboard.
- Layout shift: step 1 only, 0.0613; all other steps 0.

## Strengths

- S1. The login card is simple: two labelled fields, one full-width primary button, fields about 40 px tall, nothing competing. Evidence: <dir>01-open-app.png (step 01). Keyboard did not cover either field: <dir>02-type-username-keyboard.png (step 02), <dir>03-type-password-keyboard.png (step 03), run.json keyboard.covered false.
- S2. Plain taps answer fast. Steps 6, 7, 8, 9, 10, 14, 17, 23 have feedbackMs 76-99 against floorMs 6.1, i.e. about the 0.1 s "instant" mark. Evidence: run.json steps 06-10, 14, 17, 23.
- S3. The scene list states status clearly: Active and Viewing badges, a "Follow active" banner when viewing another scene, a highlighted current View button, and background thumbnails. Evidence: <dir>08-create-scene.png (step 08), <dir>09-view-scene.png (step 09).
- S4. The active tool is clearly marked with a filled blue rail button. Evidence: <dir>14-choose-wall-tool.png (step 14), <dir>17-choose-region-tool.png (step 17), <dir>20-choose-light-tool.png (step 20).
- S5. The picked token art gets a visible blue outline in the rail picker. Evidence: <dir>30-pick-token-art.png (step 30).
- S6. One consistent dark theme, one blue primary colour, rounded dark panels with tab headers. Evidence: <dir>05-enter-world.png (step 05), <dir>08-create-scene.png (step 08).

## Problems

### O1. Docked panels collapse to title strips; their content is unreachable and does not scroll
- Profiles: android-tablet. Severity: Major. Dimension: rendered (with flow).
- Observed: opening a second or third panel in the right column squeezes every panel. In step 10 the Scenes row is cut through the middle by the Game settings tab and the Game settings body shows only the heading, one select and "Engine default". By step 29 Scenes, Game settings and Actors show only their heading with zero body, and the chat composer is cropped. The script then reports the background thumbnail, grid-size input and actor row as "outside the visible area" (steps 11, 13, 25).
- Evidence: <dir>10-open-scene-config.png (step 10), <dir>24-open-actor-browser.png (step 24), <dir>29-open-asset-browser.png (step 29); run.json steps 11, 13, 25 outcome blocked with offscreen notes, scrolled false.
- Timing: none.
- Cause (inferred from source): not traced into the panel manager; the run.json notes and controller context say several panels do not scroll. Unverified in source.
- Fix size: Big (panel layout / default arrangement; rule: changing panel layout or default arrangement). A small stop-gap, a per-panel body with overflow auto and a minimum height, is possible only if it lives in each panel's own component.
- Suggested change: give each docked panel a minimum body height and a scrollable body, or let the column itself scroll, so a panel opened from the launcher is usable at 640 px height.

### O2. The stage is only about 485 px wide because Chat takes half the screen by default
- Profiles: android-tablet. Severity: Major. Dimension: tablet (responsiveness of layout).
- Observed: from the first world screen the map area is x 53-540 of 1024; Chat fills the rest, and its content (tabs, composer) is empty. At the 100 px default grid that is under five cells, so walls, regions, lights and token placement targets fall outside the visible stage or under a panel (steps 15 and 16 covered by section.scene-browser, step 19 and 31 offscreen, step 21 covered by the Game settings provenance paragraph). Nothing in the screenshots shows a pan or zoom control.
- Evidence: <dir>05-enter-world.png (step 05), <dir>15-draw-wall-1.png and <dir>16-draw-wall-2.png (steps 15, 16), <dir>19-draw-region.png (step 19), <dir>21-place-light.png (step 21), <dir>31-place-token-art.png (step 31); run.json steps 15, 16, 19, 21, 31. Part of this is a harness issue (see Harness issues); the narrow stage is the UI cause.
- Fix size: Big (default panel arrangement; rule: changing panel layout or default arrangement).
- Suggested change: on a touch tablet default to a stage-first layout with panels as a collapsible drawer.

### O3. Scene Configure lands in a Game settings panel that cannot show the scene's fields
- Profiles: android-tablet. Severity: Major. Dimension: flow.
- Observed: tapping Configure opens a Game settings panel whose visible part is "Movement restriction" and "Engine default". The scene background picker and grid size are not visible and not reachable (steps 11, 13 blocked); step 12 skipped. The user is not told which scene they are configuring. So on this profile the map and grid part of the flow cannot be completed from the screen as rendered. Whether closing other panels frees room was not tested (unverified), so I rate Major, not Blocker.
- Evidence: <dir>10-open-scene-config.png (step 10), <dir>11-pick-background.png (step 11), <dir>13-set-grid-size.png (step 13); run.json steps 11, 12, 13.
- Cause (inferred from source): SceneBrowserPanel.svelte:165 documents Configure as deep-linking the game-settings panel to the scene's per-scene section; the per-scene section is further down the panel body.
- Fix size: Big (the scene settings live in a different panel from the scene list; rule: moving controls between panels). Small alternative: scroll the deep-linked section into view and show its scene name on open.
- Suggested change: scroll the target scene's section into view on Configure and label it.

### O4. Tool-rail labels are truncated and wrapped
- Profiles: android-tablet. Severity: Minor. Dimension: rendered.
- Observed: the rail is about 48 px wide. "Select / Move" is cut at the right ("Select" plus "/" plus "Move"), "Place token" clips ("token" cut), "Temp", "Meas", "Regio", "Snap: cell cente" are all cut. Users cannot tell Template from Temp... or Measure from Meas.
- Evidence: <dir>05-enter-world.png (step 05), <dir>17-choose-region-tool.png (step 17), <dir>26-choose-place-tool.png (step 26), <dir>20-choose-light-tool.png (step 20).
- Cause (inferred from source): ToolRail.svelte:1541 comments that the vertical rail is narrower than 8rem and fits text rather than overflowing; ToolRail.svelte:1506 sets overflow-wrap: anywhere.
- Fix size: Small (labels, width and size inside one component; rule: text and labels, spacing, size).
- Suggested change: icons with short labels under them, or a wider rail with a tooltip/label on press.

### O5. Region behaviour select is at the far end of a scrolled rail, truncated, and lists raw identifiers
- Profiles: android-tablet. Severity: Minor. Dimension: flow.
- Observed: after choosing Region, the rail scrolls (step 18 scrolled true) and the behaviour select sits at the bottom, showing "impass" cut off. The picker lists terrain, impassable, arrest, ambient_light, with a snake-case value. Selecting took 713 ms (see O10).
- Evidence: <dir>18-configure-region.png (step 18); run.json step 18 (feedbackMs 713, scrolled true, notes "native picker emulated").
- Fix size: Small (label text, size, wording; rule: text and labels). Moving the control into the stage area would be Big.
- Suggested change: show human labels (Ambient light), widen the select, add a label above it.

### O6. The rail is one long mixed list: tools, snap toggles, emotes
- Profiles: android-tablet. Severity: Minor. Dimension: flow (discoverability).
- Observed: from the top the rail runs Select, Place token, Draw, Template, Measure, Ping, Wall, Region, Light, FX, Snap to grid, Snap: cell center, Center on my token (greyed), then emote faces and "Custom", "Send emote". At 640 px only the first ten show, so Light needs scrolling (step 20) and the earlier tools disappear above the fold. Emotes sit between scene-prep tools and the end.
- Evidence: <dir>20-choose-light-tool.png (step 20), <dir>22-set-light-radius.png (step 22), <dir>30-pick-token-art.png (step 30).
- Fix size: Big (moving controls between panels / changing panel layout).
- Suggested change: group tools, toggles and emotes into separate sections with headings, or a second column.

### O7. A newly viewed scene is a blank black stage with no empty state
- Profiles: android-tablet. Severity: Minor. Dimension: responsiveness (missing empty state).
- Observed: after View on the new scene the stage is dark with a faint grid and no message such as "No map yet" or a prompt to configure a background. The only explanation is the small "Viewing a scene other than the active one" line in the list.
- Evidence: <dir>09-view-scene.png (step 09), compared with step 08 where Scene 1 shows a map.
- Fix size: Small (a missing empty state; rule: a missing loading, empty, error or confirmation state).
- Suggested change: centred hint with a Configure shortcut.

### O8. A scene cannot be named; it shows as "Scene 2"
- Profiles: android-tablet. Severity: Minor. Dimension: flow.
- Observed: the new row is "Scene 2" with a placeholder map icon; no name field in the list. run.json notes state the same for the settings.
- Evidence: <dir>08-create-scene.png (step 08); run.json top-level note "name-scene: no such control".
- Fix size: Big (a new control / interaction; rule: new component or interaction pattern).
- Suggested change: inline rename in the scene row.

### O9. The place-token asset picker is cramped; its text wraps one word per line and says "click"
- Profiles: android-tablet. Severity: Minor. Dimension: rendered and tablet.
- Observed: the instruction "Pick an asset, then click the map to place a token." breaks to one word per line; the primary button reads "Brow" (cut off, likely Browse); thumbnails are about 40 px with no names. The word "click" is used on a touch device.
- Evidence: <dir>30-pick-token-art.png (step 30).
- Cause (inferred from source): the picker is rendered inside the narrow rail (see O4); AssetPicker.svelte is the likely component, not opened.
- Fix size: Small (text, size, wording).
- Suggested change: "tap" wording and a wider picker popover.

### O10. Longer waits with no progress indication
- Profiles: android-tablet. Severity: Polish. Dimension: responsiveness.
- Observed: feedbackMs above the 0.1 s mark: step 30 757 ms (pick token art), step 18 713 ms (region behaviour), step 5 541 ms (enter world), step 20 489 ms (Light tool), step 1 358 ms (open app), step 26 346 ms (Place tool). All under 1 s so no progress indicator is required (Nielsen 1993), but the rail shows no interim state on a tap. Step 1 has a layout shift of 0.0613 (below the 0.1 "good" bound commonly used).
- Evidence: run.json steps 01, 05, 18, 20, 26, 30 (floorMs 6.12).
- Fix size: Small (feedback state).
- Suggested change: instant pressed state on the tapped control.

### O11. Form controls and headings are inconsistent across panels
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: the chat selects ("Myself", "Roll mode") are light grey native-looking, "Movement restriction" is a small default select with a white background, "See all" is another dark variant. The headings "Scenes", "Game settings" repeat the tab title directly under it; the Game settings heading and text start at x=539, flush with the panel edge, while Scenes content is inset at x=543.
- Evidence: <dir>10-open-scene-config.png (step 10), <dir>05-enter-world.png (step 05).
- Fix size: Small (spacing, tokens).
- Suggested change: one select style, one panel inset, drop the duplicate heading.

### O12. Low-contrast text on dark
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: the chat "Message #General" placeholder, the greyed "Center on my token" rail button and the "(gm)" suffix on the world row look dim. These are visual estimates, not measured ratios.
- Evidence: <dir>05-enter-world.png (step 05), <dir>20-choose-light-tool.png (step 20), <dir>04-log-in.png (step 04).
- Fix size: Small (colour with existing theme tokens).
- Suggested change: measure against 4.5:1 and lift the greys.

### O13. Destructive Delete sits beside the world entry on the worlds page
- Profiles: android-tablet. Severity: Minor. Dimension: tablet.
- Observed: a red-outlined "Delete" button is an 8 px finger-width from the "Synthetic Test World (gm)" button that enters the world. The run did not tap Delete so any confirmation is unverified.
- Evidence: <dir>04-log-in.png (step 04).
- Fix size: Small (spacing, a confirmation state).
- Suggested change: more separation and a confirm step.

### O14. Top bar shows a raw world UUID and identical "U" avatars
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: "world 00f777a5-1bba-4036-b700-f07e9c19f6a5" and three circles all labelled "U".
- Evidence: <dir>05-enter-world.png (step 05).
- Fix size: Small (text).
- Suggested change: show the world name; use distinct initials.

### O15. New-scene creation gives weak confirmation
- Profiles: android-tablet. Severity: Polish. Dimension: flow.
- Observed: after Create, the row appears but the stage keeps showing Scene 1, the "New scene" button stays teal-highlighted, and the list is cut at the panel bottom so the new row is partly at the edge. No toast.
- Evidence: <dir>08-create-scene.png (step 08).
- Fix size: Small.
- Suggested change: scroll to and briefly highlight the new row.

### O16. Scene row buttons are slightly under 44 px tall
- Profiles: android-tablet. Severity: Polish. Dimension: tablet.
- Observed: Activate, View, Configure, Levels measure about 42 px tall in the screenshot (estimated by eye, not measured). The rail buttons are about 44 px wide. They pass the WCAG 2.2 AA 24 px minimum.
- Evidence: <dir>08-create-scene.png (step 08), <dir>05-enter-world.png (step 05).
- Fix size: Small (touch target size).

## Functional bugs

None found in the screenshots. Steps that did not complete have a UI or script cause (O1-O3, Harness issues), not a wrong result.

## Harness issues

- Steps 15, 16 (draw-wall-1/2), android-tablet: aims at cell (8,2), which lies under section.scene-browser; the script does not pan or zoom the stage first. UI cause O2 also applies.
- Step 19 (draw-region): cell (10,3) outside the visible area; same targeting.
- Step 21 (place-light): cell (5,5) covered by the Game settings provenance paragraph; same targeting. Step 22 skipped as a consequence.
- Step 31 (place-token-art): cell (6,8) outside the visible area; steps 27, 32, 33 skipped as a consequence.
- Steps 9 and 10: both targets are recorded as button.svelte-vjjs47, a generated class that matches several buttons; which row was tapped for Configure cannot be confirmed from run.json.
- Steps 22 and 33: only feedback is a canvas repaint (run.json notes), so no real check of the outcome.
- Steps 11, 13, 25 are scored blocked from the offscreen test; the screenshots show a UI cause (O1, O3), so they are listed as problems, not only harness.

## Counts

Blocker 0, Major 3 (O1-O3), Minor 6 (O4-O9 plus O13 = 7 counting O13: O4, O5, O6, O7, O8, O9, O13), Polish 6 (O10, O11, O12, O14, O15, O16). Functional bugs 0.

## UNREACHED
- video.webm (not watched). Source for the panel manager, AssetPicker.svelte and GameSettings (not opened).
- Portrait orientation (not captured).

## Decisions
- O3 rated Major, not Blocker, because closing other panels as a workaround was not tested.
- O8 (no scene name) sized Big as a new control.
- Contrast and touch size are visual estimates, not measurements.
