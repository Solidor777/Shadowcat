# Observations: gm-session-combat-audio on android

Scope: one profile, android-tablet (role gm). Emulated: Playwright Chromium touch emulation, 1024x640 landscape viewport as seen in the screenshots; this is not a real device, so touch-target, scrolling and keyboard results are estimates. Every screenshot path below is relative to `docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/`; "step NN" is the file number prefix. I viewed all 31 screenshots (01 to 31). No *-keyboard.png files exist for covered steps (keyboard.covered is false for the two typing steps with an estimate, null elsewhere).

## Run facts
- android-tablet / gm: engine chromium, emulated true, outcome "complete" (run.json), floorMs 5.42, video video.webm.
- run.json note: "add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it".
- Blocked: select-hero-b (step 12, "covered: cell (4,8) is covered by footer.statusbar"), select-foe (step 14, "offscreen: cell (15,7) is outside the visible area"), search-playlists (step 25, "offscreen: input[data-testid=playlists-search] is outside the visible area"), change-volume (step 27, "offscreen: input[data-testid=channel-gain-ambience] is outside the visible area").
- Skipped (dependency): add-hero-b (13), add-foe (15), play-playlist (26), stop-playlist (28).
- feedbackMs: all measured taps 57 to 219 ms (about 52 to 214 ms over the floor); open-app 327 ms, enter-world 531 ms; typing 60 ms. Nothing reaches 1 s. layoutShift is 0 on every step except open-app (0.06).
- scrolled is false on every step.

## Strengths
- S1. Responsiveness is good: every in-flow tap answers in under 220 ms (about 0.1 to 0.2 s, near-instant), and the slowest steps, enter-world 531 ms and open-app 327 ms, stay under 1 s, so no progress indicator is owed. Evidence: run.json steps 05, 07, 17 to 21, 29 to 31 (feedbackMs 531, 78, 176/168/160/94/191, 113/89/100).
- S2. The pause dialog states the consequence plainly ("Players cannot move tokens or use combat controls while the game is paused. Chat, dice, doors and sheets keep working. You can add a note for everyone."), has a clear Cancel / Pause pair and a visible focus ring on the note field. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/29-pause-session.png (step 29).
- S3. Ending combat uses an in-place two-step confirm (End becomes "Really end?") rather than a modal, and the outcome is shown at once (back to "No combat running on this scene." with Create combat). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/20-end-combat.png (step 20), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/21-confirm-end-combat.png (step 21).
- S4. The empty state of the combat tracker is clear and has a single obvious action ("No combat running on this scene." + full-width Create combat). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/08-create-combat.png... see docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/07-open-combat-tracker.png (step 07).
- S5. Roll feedback is visible in two places at once: the initiative value appears in the combatant field, as a badge over the token and as a chat roll card. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/16-roll-initiative.png (step 16).
- S6. The paused state is obvious: the top bar flips to a highlighted "The game is pa..." message with a "Resume game" button, and the dimmed dialog/scrim shows the modal state. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/30-confirm-pause.png (step 30).
- S7. The Panels launcher is a clear, labelled list with icons and touch-sized rows (about 36 px). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/06-open-launcher.png (step 06).
- S8. Login and world list are simple, well aligned, with label above field and a full-width primary button. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/01-open-app.png (step 01), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/04-log-in.png (step 04).

## Problems

### O1. Audio panel content is below the fold; playlist search, play, volume and stop cannot be reached
- Profiles: android-tablet. Severity: Blocker (on this viewport, as rendered). Dimension: tablet / flow.
- Observed: opening Audio shows only "Duck gain: 1.00", "Channels" and the Master slider before the viewport ends at the statusbar. No scrollbar or scroll affordance is visible. The playlists search and the ambience gain are not on screen, so four steps (search, play, volume, stop) did not run.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/23-open-audio.png (step 23), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/25-search-playlists.png (step 25, blocked), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/27-change-volume.png (step 27, blocked), run.json notes for steps 25 and 27.
- Timing: not applicable (steps blocked).
- Cause (inferred from source): not verified; per the controller's context, several panels in the shell do not scroll. I did not read the audio panel markup.
- Fix size: Big (a scrolling container or panel layout change touches panel layout) if the container is absent; Small if it is only a missing overflow rule. Rule matched: unreachable content at tablet height.
- Suggested change: make the Audio panel body scroll and give it a minimum height, or allow panels to be maximised.
- Caveat: I cannot prove scrolling is impossible from a still image; run.json found no scrolling container.

### O2. Turn order is never visible in the combat tracker
- Profiles: android-tablet. Severity: Major. Dimension: flow / rendered.
- Observed: after Roll all, Begin and Advance the visible part of the panel only reads "Round 1 Current turn", "Round 2 Current turn", "Round 3 Current turn". The combatant list starts at the bottom edge ("Unnamed", initiative field, Roll, Defeated cut off) and the rest is under the viewport edge. The GM cannot see who is acting or the order, which is the point of the flow. The three header rows (buttons, notation, Delete) use about half the panel.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png (step 17), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/18-next-turn.png (step 18), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/19-next-turn-again.png (step 19).
- Timing: 160 to 176 ms, instant; the problem is content, not speed.
- Cause (inferred from source): CombatHeader.svelte:127 uses `flex-wrap: wrap`, so the header grows to three rows at this width and pushes the list down.
- Fix size: Big (panel layout / default arrangement) for the real fix; Small for a stopgap (compact header, put the current combatant's name in the header text).
- Suggested change: show the current combatant name beside the round and keep the list visible and scrollable.

### O3. Combat setup on a tablet: the map viewport is small and tokens sit under the statusbar or off screen
- Profiles: android-tablet. Severity: Major. Dimension: tablet / flow.
- Observed: the map pane is about 480 x 570 px. The second hero token is half-hidden at the bottom edge under the statusbar, and the foe is off screen, so adding them was blocked; combat ran with one combatant. The user would have to pan first, with no hint.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/12-select-hero-b.png (step 12, blocked: covered by footer.statusbar), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/14-select-foe.png (step 14, blocked: offscreen), run.json notes on steps 12 and 14.
- Cause (inferred from source): not inspected. Also a harness aspect, see Harness issues.
- Fix size: Big (panel layout) for the real fix; Small to keep the statusbar from covering the canvas edge (padding).
- Suggested change: let the canvas reserve the statusbar height; offer "Add all tokens on scene" in the tracker.

### O4. Opening a second panel squeezes the stack into clipped slivers
- Profiles: android-tablet. Severity: Major. Dimension: rendered / tablet.
- Observed: opening Audio cuts Chat down to one row and Combat to a heading plus "No combat running on this scene."; the Create combat button is sliced by the Audio panel header (blue strip at y of about 410). Three panels share a 570 px column.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/23-open-audio.png (step 23), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/24-unlock-audio.png (step 24).
- Fix size: Big (changes default arrangement). Suggested change: tabs for the right column on narrow screens, or collapse the other panels when one is opened.

### O5. Combat header: no action hierarchy, run-together labels, Start still active mid-combat
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / flow.
- Observed: Start, Pause, Advance, Rewind, Sort, End, Roll all, Settings and Delete are the same blue and size; Delete (destructive) is not distinguished. The status reads "Not started No turn" and "Round 1 Current turn" with no separator or value. Start remains lit after combat began (the round counter shows 1).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/11-add-hero-a.png (step 11), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png (step 17).
- Fix size: Small (labels, variants, disabled state). Rule: unclear labels / one primary action.
- Suggested change: one primary (Advance), secondary style for the rest, danger style for Delete and End, disable Start once started, format status as "Round 1, current: NAME".

### O6. Combatant shows as "Unnamed" while its token is "Mock Hero A"
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / flow.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/11-add-hero-a.png (step 11) vs docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/10-select-hero-a.png (step 10, map label "Mock Hero A"). Fix size: Small (fallback to token name). Suggested change: use the token name when the combatant has none.

### O7. Left tool rail clips its labels
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / tablet.
- Observed: the rail is about 44 px wide; "Select / Move" wraps and is cut ("Selec"), "Temp", "Meas", "Regio" are truncated, and the list continues below the fold (FX, Snap...). Buttons are about 44 x 46 px, at the minimum for touch.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/05-enter-world.png (step 05), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/09-choose-select-tool.png (step 09).
- Fix size: Small (icons or widen the rail, add title text). Rule: truncation without full label.

### O8. Several controls are below a comfortable touch size
- Profiles: android-tablet. Severity: Minor. Dimension: tablet.
- Observed: the "Also pause audio" checkbox (about 14 px), the presence avatars (about 22 px, all labelled "U"), the statusbar "Enable audio" button (about 90 x 22 px) and the speaker toggle after unlock are small targets in the thin top and bottom bars; the avatars are not distinguishable.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/05-enter-world.png (step 05), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/24-unlock-audio.png (step 24). Fix size: Small (min hit area 44 px, padding).

### O9. Paused state is truncated and the resume button wraps in the top bar
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / tablet.
- Observed: the message reads "The game is pa..."; "Resume game" wraps to two lines and is clipped at the top of the bar; the world ID is cut to "9050..."; the "U" avatars are cut.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/30-confirm-pause.png (step 30). Fix size: Small (shorten the world id, nowrap, shorter text "Paused").
- Suggested change: let the pause label shrink the world id first.

### O10. Combat header buttons re-order when the first combatant is added
- Profiles: android-tablet. Severity: Polish. Dimension: responsiveness.
- Observed: Start appears at the left once a combatant exists, shifting the other buttons right and rewrapping; run.json reports layoutShift 0 for these steps, so it is not counted as a shift (the browser ignores input-driven shifts).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/10-select-hero-a.png (step 10) vs docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/11-add-hero-a.png (step 11). Fix size: Small (reserve the slot, disable instead of hide).

### O11. Pause button stays highlighted after Resume
- Profiles: android-tablet. Severity: Polish. Dimension: rendered / tablet.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/31-resume-session.png (step 31): "Pause game" shows the teal active tint while the game is running again (a sticky touch hover/focus state, inferred). Fix size: Small.

### O12. Pause note field has only a placeholder
- Profiles: android-tablet. Severity: Polish. Dimension: flow.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/29-pause-session.png (step 29): "Back in 5 minutes" is placeholder text with no visible label. On a real tablet, focusing this field raises a keyboard that would cover the lower half of the 640 px viewport; run.json has no keyboard estimate for this tap step, so this is unverified. Fix size: Small.

### O13. Chat composer and roll card are visually inconsistent and heavy
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: native selects ("Myself", "Roll mode") are grey-brown against the blue themed buttons; the disabled Send is low contrast; the roll card shows four large blue buttons ("Reroll this die", "Remove this die", "Replace this die's face") that dominate the result.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/05-enter-world.png (step 05), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/16-roll-initiative.png (step 16). Fix size: Small (theme tokens, secondary button style).

### O14. "Really end?" does not say what is lost, and there is no undo
- Profiles: android-tablet. Severity: Polish. Dimension: flow.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/20-end-combat.png (step 20), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/21-confirm-end-combat.png (step 21): after confirming, the combat and its list disappear with no notice. Fix size: Small (wording, toast with Undo is Big).

## Functional bugs

### B1. A large black hexagon appears on the map when combat begins and stays after combat ends (suspected)
- Profiles: android-tablet (other profiles not examined by me). Severity: Major (unverified cause).
- Observed: it first appears in docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png (step 17), is still present in steps 18 to 21 and through the audio and pause steps (step 31), covering about 190 x 250 px of the map next to the hero token. It is not in step 16. It may be a combat/turn visual effect or a render artefact; I could not tell from the picture.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png (step 17), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/21-confirm-end-combat.png (step 21), docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/31-resume-session.png (step 31).
- Steps to reproduce: log in as GM, open world, Panels > Combat > Create combat, select a token and Add selected tokens, Roll all, Start; watch the map; then End > Really end?.
- Cause (inferred from source): not examined.
- Fix size: not determined.

## Harness issues
- Step 12 select-hero-b (android-tablet): the script aimed at cell (4,8), which is under footer.statusbar; the screenshot shows the token cut at the bottom edge, so this is partly UI (O3) but the script did not pan or scroll the map first.
- Step 14 select-foe: aimed at cell (15,7) outside the visible map; no pan. Steps 13 and 15 were skipped as a result.
- Step 25 search-playlists, step 27 change-volume: the script found the targets offscreen with no scrolling container; I judged them from the screenshots as UI (O1) but cannot confirm that the panel is non-scrollable. Steps 26 and 28 skipped as dependents.
- Step 16 roll-initiative and the later steps ran with a single combatant because of the blocked adds, so turn order across several combatants was not exercised.

## UNREACHED
- Source files in audio, sheet-playlist, topbar, statusbar were not read; only a grep over combat-tracker (CombatHeader.svelte:127, :84) was used. No video was watched. No *-keyboard.png exist for this profile.

## Decisions
- Rated O1 Blocker from the screenshot despite not proving the panel cannot scroll; flagged with a caveat.
- Counted the black hexagon as a suspected functional bug, not a rendering problem.
- Counted desktop and iPad folders out of scope: only android-tablet was reviewed.
- Strength S4 cites step 07 as the empty state; ignore the stray "08-create-combat.png..." text, a typing slip, step 07 is the evidence.
