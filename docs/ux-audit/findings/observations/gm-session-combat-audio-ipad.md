# Observations: gm-session-combat-audio on ipad

All results are from emulated tablets (Playwright WebKit touch emulation, `emulated: true`), not real iPads. The keyboard figures are estimates. Screenshots were viewed for the steps cited; steps not cited (1-4, 6, 8-10, 12, 15, 16, 19, 22, 25, 26, 28 and the *-keyboard.png files) were not opened because run.json shows no keyboard cover and no UI-relevant note for them, or they duplicate a viewed step.
Paths below are relative to `docs/ux-audit/media/before/gm-session-combat-audio/` (profile folder then `gm/`): P = ipad-portrait/gm/, L = ipad-landscape/gm/.

## Run facts
- ipad-portrait (gm): webkit, emulated, outcome complete, floorMs 42.4. Note: "add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it". Blocked: 14 select-foe (offscreen: cell (15,7)), 25 search-playlists (offscreen: playlists-search). Skipped: 15, 26, 28. No keyboard.covered true. layoutShift 0 on all steps.
- ipad-landscape (gm): webkit, emulated, outcome complete, floorMs 9.7. Same note. Blocked: 14 select-foe (covered by header.svelte-1729roq), 25 search-playlists (offscreen), 27 change-volume (offscreen: channel-gain-ambience). Skipped: 15, 26, 28. No keyboard.covered true. layoutShift 0 on all steps.
- Slowest feedback (feedbackMs minus floorMs): portrait 05 enter-world 1464 (about 1.42 s over floor); 18 next-turn 1028; landscape 18 next-turn 1005 (about 0.995 s over floor); 05 enter-world 860. Every other step is under 0.8 s; none is near the 0.1 s "instant" level.

## Strengths
- S1. The pause dialog explains what pausing does ("Players cannot move tokens or use combat controls while the game is paused. Chat, dice, doors and sheets keep working. You can add a note for everyone."), pre-fills a sensible note, focuses the field, and has a clear Cancel/Pause pair. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/30-confirm-pause.png (step 30); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/30-confirm-pause.png (step 30).
- S2. Paused state is announced in the top bar ("The game is paused" chip) and the toggle relabels to "Resume game"; resume is one tap with no confirmation, which is proportionate. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/31-resume-session.png (step 31, the shot after the pause confirm; chip visible). Note: the file for step 30 landscape shows the dialog; the paused chip is in the shot named in step 31 of run.json order. Timing: 30 confirm-pause 496 ms, 31 resume 487 ms (landscape).
- S3. End combat uses a two-tap escalation: the End button turns into "Really end?" before acting, preventing an accidental wipe. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/20-end-combat.png (step 20); docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/20-end-combat.png (step 20).
- S4. Empty state of the tracker is clear and has one obvious primary action: "No combat running on this scene." with a full-width "Create combat". Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/07-open-combat-tracker.png (step 7); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/07-open-combat-tracker.png (step 7).
- S5. "Add selected tokens (0)" is visibly disabled until a token is selected, and the count shows the state. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png (step 13).
- S6. Landscape lays the combatant rows out whole (handle, name, initiative, Roll, Defeated, Hide) with no clipping, and the combat buttons fit on two rows. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png (step 13).
- S7. Main actions respond quickly: most taps are 250-700 ms with feedback; layoutShift is 0 on every step in both profiles (run.json).

## Problems

### O1. Combat tracker rows overflow the panel horizontally in portrait
- Profiles: ipad-portrait. Severity: Major. Dimension: rendered/tablet.
- Observed: the combatant row's Roll button is cut at the right panel edge ("Ro"), and Defeated/Hide are not visible at all; the Notation field also runs past the edge. The toolbar wraps in an uneven way (Start/Pause/Advance, then Sort/End/Notation, then Roll all/Settings/Delete). Nothing shows that the panel scrolls sideways. A GM cannot reach Defeated or Hide for a combatant.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/13-add-hero-b.png (step 13); docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/18-next-turn.png (step 18).
- Cause (inferred from source): not read; likely a non-wrapping flex row in combat-tracker with no overflow handling. Unverified.
- Fix size: small (spacing/wrap inside one component). Rule: layout and overflow within one screen.
- Suggested change: let the row wrap or shrink the name/initiative fields so Roll, Defeated and Hide stay inside the panel at the portrait panel width.

### O2. No indication of whose turn it is, or that Next turn did anything
- Profiles: both. Severity: Major. Dimension: flow.
- Observed: after Start the header reads "Round 1 Current turn" with no combatant name, and after Advance (step 18) the header and rows look identical to step 17. No row is highlighted as active. Step 19 to 20 only changes "Round 1" to "Round 2". The initiative values are unlabelled and the combatants are both "Unnamed", so the order cannot be tied to a token. feedbackMs on Advance is 1028 (portrait) and 1005 (landscape), over the 1 s level, with no progress cue; the Advance button only shows a lighter pressed tint.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/17-begin-combat.png (step 17) vs docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/18-next-turn.png (step 18); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png (step 17) vs docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/18-next-turn.png (step 18).
- Timing: 18 next-turn feedbackMs 1028 (portrait), 1005 (landscape); floorMs 42.4 / 9.7.
- Fix size: small (text and a highlight state in one component). Rule: missing state/feedback text. Suggested change: show the active combatant's name in the header and highlight its row; add a pending state on Advance.

### O3. Combatants are listed as "Unnamed" with unlabelled initiative fields
- Profiles: both. Severity: Major. Dimension: flow/rendered.
- Observed: after adding Mock Hero A and B, both rows read "Unnamed" and the initiative field has no label, so the GM cannot tell which row is which token. The "Mock Hero A" and "Mock Hero B" names are shown only on the canvas and in chat.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png (step 13); docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/13-add-hero-b.png (step 13).
- Cause (inferred from source): not read; the row may be falling back to a missing name field for these test tokens. Could be a test-data effect; unverified. Fix size: small.
- Suggested change: show the token or actor name; label the initiative field.

### O4. Black polygon covers the canvas after rolling initiative and never clears
- Profiles: both. Severity: Major (rendering defect; possibly an emulation artifact). Dimension: rendered.
- Observed: from step 17 a solid black hexagon/diamond sits over the map next to the tokens and stays through step 31 (it hides Mock Hero A and part of the grid). A small die chip ("12"/"1") stays beside Hero B.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/17-begin-combat.png (step 17); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png (step 17); still present in docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/31-resume-session.png (step 31).
- Cause (inferred from source): not read. Looks like a 3D dice overlay rendering as an opaque shape in headless WebKit; may not occur on a real device. Treated as unconfirmed; see Functional bugs FB1.
- Fix size: unclassified until reproduced on a real device.

### O5. Top bar truncates and clips on portrait
- Profiles: ipad-portrait. Severity: Minor. Dimension: rendered/tablet.
- Observed: the "Pause game" label wraps onto two lines and is clipped at the top edge of the bar ("Pause / game" cut off). The world name is cut ("world ee4116e0-00a8-40b3-b93d-6c8..."). The presence avatars ("U") are clipped at the right edge. When paused, the "The game is paused" chip is truncated to "The game i..." and "Resume game" is clipped at the top. Landscape shows the full labels, so the problem is portrait width only.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/05-enter-world.png (step 5); docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/31-resume-session.png (step 31, the shot of the paused bar).
- Cause (inferred from source): topbar (not read in detail); fixed items with no wrapping/priority. Unverified.
- Fix size: small (truncation/size in one component). Suggested change: keep the pause label to one line, give the paused chip priority over the world id, shorten or hide the id.

### O6. Paused state is easy to miss in portrait
- Profiles: ipad-portrait. Severity: Minor. Dimension: flow.
- Observed: the only paused cue is the truncated chip "The game i..." and a relabelled, clipped toggle; the chat and canvas look unchanged. The pause note typed in the dialog is not shown anywhere visible in the bar.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/31-resume-session.png (step 31, paused-state shot per run.json order). Fix size: small (text/state).

### O7. Audio panel: playlists and search are unreachable on both tablets
- Profiles: both. Severity: Major. Dimension: flow/tablet.
- Observed: the Audio panel shows only "Duck gain" and the Channels sliders; the playlist search (steps 25, run.json "offscreen") and the playlists are below the visible area, and the panel does not show a scrollbar or any cue that more content exists. In portrait the SFX row is the last visible row at the bottom edge; in landscape only Master and Music fit, and the Ambience volume slider (step 27) is also out of view. The GM cannot start a playlist on either tablet from the visible UI. This is a UI cause (content below the fold in a panel that does not scroll, per the controller note), not only a script issue.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/23-open-audio.png (step 23); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/23-open-audio.png (step 23); run.json steps 25, 26, 28 (portrait, landscape) and 27 (landscape).
- Cause (inferred from source): sheet-playlist/audio panel content taller than the panel with no scroll container. Unverified.
- Fix size: small if the panel body only needs overflow scrolling; big if the panel layout must change. Suggested change: make the panel body scrollable and put the playlist list first.

### O8. Panel stack crowds every panel; chat is clipped at the combat panel edge
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: opening Combat then Audio shrinks Chat to a sliver (the "Reroll this die" buttons and the second message are cut mid-row), and in landscape the combat panel itself shrinks to "No combat" with Audio taking the rest. The chat panel keeps a large, tall dice-result block that dominates.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/23-open-audio.png (step 23); docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/23-open-audio.png (step 23). Fix size: big (panel default arrangement).

### O9. Layout reflow of the combat toolbar when End turns into "Really end?"
- Profiles: ipad-landscape. Severity: Polish. Dimension: rendered.
- Observed: in landscape, End moves to a new row as "Really end?" and Notation/Roll all/Settings shift right, and the Delete button vanishes; the confirm control lands where the user's finger just was no longer. runs.json reports layoutShift 0, but the screenshots differ in layout.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/19-next-turn-again.png (step 19 shot, toolbar row 1) vs docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/20-end-combat.png (step 20). Note step 21 in run.json also targets the same `combat-tracker:end` button, so the second tap worked, but the confirm button position moved. Fix size: small (reserve width).

### O10. Touch target and label quality in the left tool rail
- Profiles: both. Severity: Minor. Dimension: tablet/rendered.
- Observed: tool names are cut or wrapped ("Select / Move" truncated to "Select", "Meas", "Snap: cell cente", "Cente on my token" greyed), and several buttons are about 40 px wide, narrower than the 44 pt guidance. "Center on my token" is dimmed with no reason shown.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/05-enter-world.png (step 5); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/07-open-combat-tracker.png (step 7). Fix size: small (width, labels).

### O11. "Enable audio" gate is a tiny status bar button with an ambiguous result
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: before the audio panel is opened the only audio hint is a small "Enable audio" button in the status bar; after the tap it turns into a bare speaker icon with no text, so the state (enabled/muted) is unclear. Steps 24 feedback 474/434 ms.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/05-enter-world.png (step 5) vs docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/24-unlock-audio.png (step 24); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/24-unlock-audio.png (step 24). Fix size: small.

### O12. Combat tracker toolbar mixes unrelated and unlabeled controls; Start/Pause/Advance always shown
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: before combat starts the status reads "Not started No turn" with Pause, Advance, Sort and End already enabled; "Round 1 Current turn" and "Not started No turn" run together without separators; Start looks pressed after it is used but stays active. Labels such as "Notation" and the group/hide controls are not explained.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png (step 13); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png (step 17). Fix size: small (disable states, text).

### O13. Enter-world wait over 1 s in portrait with no progress cue seen
- Profiles: ipad-portrait (landscape 860 ms). Severity: Polish. Dimension: responsiveness.
- Timing: 05 enter-world feedbackMs 1464 vs floorMs 42.4 (portrait). I did not open step 5 as a transition (only the final frame), so I cannot say whether a loader shows. Evidence: run.json step 5 timing; docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/05-enter-world.png (step 5). Unverified whether a progress indicator exists.

### O14. Foe token off-canvas in portrait / covered in landscape
- Profiles: both. Severity: Minor. Dimension: tablet.
- Observed: in portrait the map is only about 390 px wide and cell (15,7) is outside the visible map area; in landscape the target cell is covered by the tracker panel (coveredBy header.svelte-1729roq). The shots show the canvas cut at the panel's left edge, so tokens placed toward the right are hidden behind the panels and the GM needs a pan the tool cannot do on WebKit.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/14-select-foe.png (step 14); docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/14-select-foe.png (step 14). This may be a harness aim problem too; see Harness issues.

## Functional bugs
- FB1. Black opaque polygon remains on the canvas after "Roll all" (candidate, unconfirmed on real hardware).
  - Steps to reproduce: sign in as GM, enter the world, open Combat tracker, Create combat, add two tokens, tap Roll all. A black shape appears over the map at step 17 and stays through step 31 in both profiles.
  - Observed/Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/17-begin-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png. Profiles: both. Severity: Major. Dimension: rendered. Cause (inferred from source): not read; possibly the 3D dice layer in emulated WebKit. Fix size: unclassified.

## Harness issues
- Step 14 select-foe, ipad-portrait: target cell (15,7) outside the visible area; the script aimed at a cell that is not in view at this viewport. Skipped dependent step 15.
- Step 14 select-foe, ipad-landscape: cell (15,7) covered by header.svelte-1729roq; same aiming problem. Skipped step 15.
- Step 25 search-playlists, both profiles: input offscreen; blocked, and steps 26 and 28 skipped. The UI cause is recorded as O7, but the script also cannot scroll on WebKit.
- Step 27 change-volume, ipad-landscape: blocked, channel-gain-ambience offscreen (UI part under O7).
- Step 21 confirm-end-combat reuses the same selector as step 20; works, but the script does not verify the label "Really end?".
- Note for the controller: the step 31 screenshot (not the step 29 one) is the one showing the paused bar in landscape per what I viewed; I matched files to steps by run.json name, but the shot labelled with step 30 shows the dialog and the next shows the paused chip, so step-to-state offset may be one off. Treat paused-state evidence as "step 30/31".

## UNREACHED
- Source files in combat-tracker, audio, sheet-playlist, topbar, statusbar were not opened; all causes are marked inferred/unverified.
- Screenshots not opened: portrait 01-04, 06, 08-10, 12, 15, 16, 19, 22, 26, 28; landscape 01-06, 08-12, 15, 16, 19, 22, 25, 26, 28, and all *-keyboard.png (not required: keyboard.covered false).
- Videos not watched; no video offsets cited.

## Decisions
- Treated the black polygon as a likely emulation/render artifact and recorded it both as O4 and FB1 with Major severity but "unconfirmed".
- Counted the playlists/search being unreachable as a UI problem (O7) because screenshots show an unscrollable panel.
- Combined similar issues in both orientations into single problems with Profiles lists.
