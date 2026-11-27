# Observations: gm-session-combat-audio on desktop

Skills read: ux-foundation, web-ux-design, ui-design-craft. Source was not read; no "Cause (inferred from source)" lines are given. Screenshots viewed: 1920 steps 8,10,13,14,16,17,18,20,21,23,24,25,27,29,30,31; 1366 steps 8..., 14,17,20,23,24,27,30 (the 1366 flow is the same sequence). No *-keyboard.png read: every desktop step has keyboard null. Video not watched.

## Run facts
- desktop-1920 (docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/run.json): chromium, emulated=false, outcome complete, floorMs 11.3. 31 steps: 26 ok, 2 blocked (14 select-foe, 25 search-playlists), 3 skipped (15, 26, 28). Run note: "add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it".
- desktop-1366 (docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/run.json): chromium, emulated=false, outcome complete, floorMs 8.3. 31 steps: 25 ok, 3 blocked (14, 25, 27 change-volume), 3 skipped (15, 26, 28). Same run note.
- Slowest feedback (feedbackMs minus floor): begin-combat step 17 981 ms (1920) and 522 ms (1366); enter-world 561/515; open-app 393/405 with layout shift 0.033 (1920) and 0.046 (1366). All other steps are under 330 ms. No scrolling was used on any step.

## Strengths
- S1. Starting combat gives instant, readable feedback: Create combat, Add selected tokens, Roll all and Advance all answer in 58-207 ms (1920 steps 8,11,13,16,18,19: 110/102/103/207/164/164 ms; 1366: 58/77/91/128/322/141). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/run.json (steps 8-19).
- S2. The "Add selected token (1)" button states the selection count and is visibly dimmed at (0), so the select-then-add rule is discoverable. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/10-select-hero-a.png (step 10) vs 08-create-combat.png (step 8).
- S3. End combat is guarded by an inline two-stage confirm: the End button becomes "Really end?" (highlighted) before ending. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/20-end-combat.png (step 20), docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/20-end-combat.png (step 20). The result is a clear empty state, "No combat running on this scene." with a full-width Create combat button (step 21).
- S4. Pausing the session is well designed: a dialog states what players lose and keep ("Chat, dice, doors and sheets keep working"), offers an optional note with example placeholder, Cancel and Pause; afterwards a bordered "The game is paused" badge appears and the toggle reads "Resume game". Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/29-pause-session.png (step 29), 30-confirm-pause.png (step 30), 31-resume-session.png (step 31). Feedback 93-165 ms.
- S5. Roll results appear both in chat and as number badges on the tokens, linking initiative to the map. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/16-roll-initiative.png (step 16).
- S6. Audio unlock is signalled: the status-bar item changes from "Enable audio" to a speaker icon after step 24, and the audio panel appears with Master/Music/Ambience/SFX channels. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png (step 24).

## Problems

### O1. Black hexagon covers the map after rolling initiative
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered.
- Observed: after Roll all, a large solid black hexagon (a die shape) stays on the canvas, covering tokens and grid. It is still there at the end of the flow, including after combat ended, audio opened and the game was paused/resumed. It looks like a 3D die that failed to render or was never dismissed.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/17-begin-combat.png (step 17), 21-confirm-end-combat.png (step 21), 31-resume-session.png (step 31); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png (step 17), 30-confirm-pause.png (step 30).
- Fix size: small if it is a missing dismiss/timeout (a missing state); big if the dice renderer must change. Rule matched: unknown shown as success / nothing stays after its job is done (polish check). Suggested change: fade the dice overlay after the result settles, and never render an opaque black body. Note: this may be a headless-GPU (WebGL) artefact of the test browser; verify on a real GPU before treating it as a product defect (inferred, unverified).

### O2. Combatants are all named "Unnamed", and the current turn is not marked
- Profiles: both. Severity: Major. Dimension: flow.
- Observed: both combatants appear as "Unnamed" buttons although the map labels them "Mock Hero A/B". After Start/Advance the rows are visually identical: the screenshots after Advance twice (steps 18, 19) show no highlight of whose turn it is; only the summary "Round 1 Current turn" (with the name missing, text ends at "Current turn") changes to "Round 2" at step 20. The GM cannot tell who acts.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/13-add-hero-b.png (step 13), 17-begin-combat.png (step 17), 18-next-turn.png (step 18), 20-end-combat.png (step 20); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png (step 17).
- Fix size: small (labels, row highlight with existing theme tokens). Rule matched: text and labels; visibility of system status (Nielsen 1).
- Suggested change: show the token name, mark the active row, and complete the sentence "Current turn: <name>".

### O3. Combat panel is unstyled and its controls are mislabelled or confusing
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: "Combat tracker" heading is flush to the panel's left edge with no padding; the status text "Not started No turn" runs straight into the buttons with no separator; all controls (Start, Pause, Advance, Rewind, Sort, End, Roll all, Settings, Delete, Roll, Defeated, Hide, Remove) are the same blue with no hierarchy, so Advance is not primary and the destructive Delete/End/Remove look like Roll. At 1920 the toolbar wraps leaving Delete orphaned on a second line (step 8), at 1366 it wraps at a different place (step 14). After Start the "Start" button stays enabled (step 17), and "Pause" in the combat toolbar sits next to the unrelated session "Pause game" in the top bar (ambiguous). The Notation input has a label but the per-row initiative field has none. The Remove button is dimmed for the active row only (step 17), with no explanation.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/08-create-combat.png (step 8), 17-begin-combat.png (step 17); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/14-select-foe.png (step 14).
- Fix size: small (spacing, label text, disabled state, colour tokens). Rule matched: spacing, text, colour. Suggested change: pad the panel, separate status from actions, make Advance the primary button and give End/Delete/Remove a danger colour, disable Start once started, rename the combat Pause to "Hold turns" or similar (or confirm which it is).

### O4. Chat roll cards get cut off by the Combat panel and show developer-style controls
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: the second roll card in chat is clipped mid-button by the Combat panel header (1920 step 16 "Reroll this die" row cut at the panel edge; 1366 step 17 the second card is hidden to a sliver of text at y~390). The chat has no visible scrolling cue. Roll cards show "Reroll this die / Remove this die / blank box / Replace this die's face" as always-visible full-size blue buttons, with an empty input box between them with no label; that is heavy for a simple initiative roll. The chat composer is lost when the log is long (the message field scrolls out in step 16, 17).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/16-roll-initiative.png (step 16); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png (step 17), 23-open-audio.png (step 23).
- Fix size: small to big. Clipping and labels are small; keeping the composer pinned or changing the card is big. Rule matched: truncation and overflow.

### O5. Audio panel: playlists are never visible; panel is cut off and its content cannot be reached
- Profiles: both (worse at 1366). Severity: Major. Dimension: flow.
- Observed: after opening Audio only "Duck gain: 1.00" and the Channels (Master/Music/Ambience/SFX) show. The playlists search field and playlist list are outside the visible panel; step 25 is blocked with "outside the visible area". At 1920 the SFX row is clipped at the bottom edge (step 24); at 1366 only Master and half of Music fit, and the Ambience slider cannot be reached (step 27 blocked). No scrollbar or other cue shows that more content exists. The panel is squeezed in under Chat and Combat, which stay open while empty ("No combat running on this scene." takes ~200 px).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png (step 24), 25-search-playlists.png (step 25); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/24-unlock-audio.png (step 24), 27-change-volume.png (step 27).
- Fix size: big (changing panel layout/default arrangement, e.g. a dock or tab for Audio) with small parts (scrollbar/overflow cue). Rule matched: moving controls between panels / panel layout. Not classed as harness: the screenshot shows the UI cause (no scroll area).
- Note: whether the panel truly does not scroll was not verified; scrolled=false on every step, so the script never tried (see Harness issues).

### O6. Channel mixer: slider and mute pairs are misaligned and unlabelled in state
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: labels (Master, Music, Ambience, SFX) are left-flush against the panel edge with no padding; sliders start at different x positions (1920: Master 1043, Music 1036, Ambience 1065, SFX 1020), so the controls do not form columns; there is no numeric volume value (only "Duck gain: 1.00" has a number); the mute buttons show an identical icon at all channels and no pressed or muted state is visible. Ambience slider moved after step 27 and nothing else confirms it.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png (step 24), 27-change-volume.png (step 27).
- Fix size: small (alignment, spacing, label width, a value readout). Rule matched: spacing and alignment.

### O7. Audio unlock is a tiny status-bar control
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: the browser autoplay unlock is a small "Enable audio" chip in the bottom-left status bar (about 80x20 px); the GM must find it in the status bar to hear anything. Opening the Audio panel (step 23) does not explain that audio is locked and the panel shows controls as if working; the lock state is visible only in the status bar. The icon swap at step 24 is the only confirmation.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/23-open-audio.png (step 23), 24-unlock-audio.png (step 24).
- Fix size: small (text, a notice in the panel). Rule matched: text and labels, missing state. Suggested change: show "Audio is locked - click to enable" in the Audio panel itself.

### O8. Pause: wrong-feeling state change and lack of persistent confirmation of effect
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the pause dialog is over a dimmed screen but the dialog is not centred on the viewport (it sits between the map and the right panels, ~740-1180 px at 1920); the "Pause game" button in the top bar is plain text with no button outline, so it looks like a label and sits right beside the "Also pause audio" checkbox; after pausing, the checkbox state (unchecked) is not reflected anywhere. The paused badge "The game is paused" is a good indicator but it is yellow text on an outlined dark chip and wraps the title, shifting the title bar (step 30 vs 31 at 1366: the world id text shifts).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/29-pause-session.png (step 29), 30-confirm-pause.png (step 30); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/30-confirm-pause.png (step 30).
- Fix size: small. Rule matched: spacing and text.

### O9. Left tool rail truncates its labels
- Profiles: both. Severity: Minor. Dimension: rendered.
- Observed: tool buttons are about 44 px wide and clip their text: "Select / Move" (cut "Selec"), "Meas", "Regio", "Temp", "Cente on my token", "Snap: cell cente", "Speak as this token". The rail runs off the bottom of the viewport with an unreachable tail (emoji at the bottom). Same on both widths, so it is not width-dependent.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/08-create-combat.png (step 8), 20-end-combat.png (step 20); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/14-select-foe.png (step 14).
- Fix size: small (widen/label/icon + tooltip). Rule matched: truncation, text. This is outside the audited panels but it is on every screen of the flow.

### O10. Begin combat is the slowest action and shows no progress
- Profiles: desktop-1920 (strong), desktop-1366 (milder). Severity: Minor. Dimension: responsiveness.
- Observed: begin-combat (step 17) took 981 ms at 1920 and 522 ms at 1366 (floor 11 ms / 8 ms), the only step near 1 s; the screenshot shows no spinner or pending state on the Start button. Advance at 1366 step 18 also took 322 ms.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/run.json step 17 (feedbackMs 981, floorMs 11.3); docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/run.json step 17 (522, floor 8.3).
- Timing: 981 - 11 = ~970 ms; at the Nielsen limit of 1 s with no indicator. Fix size: small (busy state on the button). Rule matched: missing loading state. It may be caused by dice rolls (O1) - inferred, not verified.

### O11. First paint shifts layout
- Profiles: both. Severity: Polish. Dimension: responsiveness.
- Observed: open-app layoutShift 0.033 (1920) and 0.046 (1366); enter-world 0.0003 on 1920. Small, below the common 0.1 limit.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/run.json step 1; docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/run.json step 1.
- Fix size: small. Rule matched: reserved space.

### O12. At 1366 the map is cramped and the panel stack leaves no room
- Profiles: desktop-1366. Severity: Minor. Dimension: rendered.
- Observed: the map shows only about 10 grid columns beside a right dock that is 48% of the width; the dock is split into three panels so each shows about a third of its content (chat log clipped to one card in steps 20-30, audio shows 1.5 channels). Compared to 1920 the panels do not rebalance.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/23-open-audio.png (step 23), 30-confirm-pause.png (step 30).
- Fix size: big (default arrangement). Rule matched: changing panel layout or default arrangement.

## Functional bugs
- None confirmed. Candidate, unverified: the black hexagon in O1 (no reproduction beyond Roll all in the headless test browser; steps: create combat, add two tokens, Roll all). Also "Current turn" with an empty name in O2 may be a bug (state text ends without a name; steps: Start, observe summary).

## Harness issues
- Step 14 select-foe (both profiles): script taps cell (15,7) which is outside the visible canvas. At 1920 it is covered by div.dv-void-container (the panel divider), at 1366 by button.svelte-1729roq (the Start button). Result: the foe was never added, so steps 14-15 are blocked/skipped and the combat has only two combatants. Aim at a visible cell or pan the map first.
- Step 17 begin-combat and step 21 confirm-end-combat: selectors are button.svelte-1729roq (hash class, brittle) and the same data-testid as step 20; use a testid or text.
- Step 25 search-playlists (both profiles): input[data-testid="playlists-search"] was outside the visible area, no scroll attempted (scrolled=false on all steps), so steps 26 and 28 were skipped. Not judged as a UI bug beyond O5, since the script never tried to scroll the Audio panel.
- Step 27 change-volume (desktop-1366 only): ambience slider offscreen, blocked; worked on 1920. Same cause as step 25.
- No keyboard estimate was used (keyboard null on all steps), so keyboard coverage and focus visibility were not assessed; no focus ring was visible in any screenshot except the pause-dialog input (1920 step 29), so focus visibility on the combat controls is unverified.
