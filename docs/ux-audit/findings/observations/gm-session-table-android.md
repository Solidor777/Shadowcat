# Observations: gm-session-table on android

Scope: one profile (android-tablet) and one role folder (gm) exist under docs/ux-audit/media/before/gm-session-table/. All screenshots are 1024x640. The tablet is emulated (Playwright Chromium touch emulation), not a real device; the keyboard figure is an estimate. I viewed all 19 step screenshots. No step has keyboard.covered true, so no *-keyboard.png was opened. Video not watched.

## Run facts
- android-tablet / gm (docs/ux-audit/media/before/gm-session-table/android-tablet/gm/run.json): engine chromium, emulated true, outcome "complete", floorMs 4.74, label "before", video.webm.
- Steps: 19. ok 16, blocked 2 (12 view-as-hero-a, 15 ping-stage), skipped 1 (13 clear-vision-view, depends on 12).
- Slowest feedback: step 11 drag-hero-a 1206 ms; step 5 enter-world 492 ms; step 10 select-hero-a 219 ms; step 1 open-app 216 ms. All other steps 42-139 ms. Feedback minus floor is about feedbackMs (floor 4.7 ms).
- layoutShift: 0.0613 at step 1 (login), 0 elsewhere. Keyboard estimate: never covered (field bottoms 189-336 px vs keyboard top 371 px).
- Notes from run.json: "move-with-keys: no such control; no arrow-key handler moves a token"; "the chat:panel panel was already open; the launcher was not used"; "open-roll-details: no such control; the roll card has no details button".
- Fog and vision were not exercised (steps 12-13 failed to run), and the ping was never placed (step 15). Those parts of the flow are unjudged.

## Strengths
- S1. Every tap gave feedback within 140 ms apart from the drag and the world entry (Nielsen 0.1 s rule met for tool, panel and chat actions). Evidence: run.json steps 6-10, 14, 16-19 (54-139 ms; step 19 send-roll 42 ms).
- S2. The tool rail shows a clear selected state: filled blue on Select/Move and on Ping. Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/09-choose-select-tool.png (step 9), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/14-choose-ping.png (step 14).
- S3. Scene activation is clear: the row changes from a "Viewing" badge to an "Active" badge, Activate is disabled once active, and the map appears at once. A banner explains "Viewing a scene other than the active one." with a Follow active button. Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/07-open-scene-browser.png (step 7), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/08-activate-keep.png (step 8; feedbackMs 71).
- S4. The selected token is unmistakable: yellow ring plus name label "Mock Hero A". The token visibly moved after the drag (x about 297 to about 507). Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/10-select-hero-a.png (step 10), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/11-drag-hero-a.png (step 11).
- S5. Login and world-list screens are clean: single column, labelled fields, visible focus ring (blue outline) on the active field, password masked, one primary button. Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/02-type-username.png (step 2), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/03-type-password.png (step 3), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/04-log-in.png (step 4).
- S6. The composer keeps a strong white focus ring after sending, and Send is visibly dimmed while the field is empty. Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/17-send-message.png (step 17), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/18-type-roll.png (step 18).
- S7. The Panels launcher is a readable list with icon plus label, rows about 36 px apart. Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/06-open-launcher.png (step 6).
- S8. The keyboard estimate never covers a field; the composer sits in the upper half so a soft keyboard would not hide it. Evidence: run.json steps 2, 3, 16, 18 (keyboard.covered false).

## Problems

### O1. Roll result and composer are clipped after sending a roll
- Profiles: android-tablet. Severity: Major. Dimension: rendered / flow.
- Observed: after sending "/roll 1d20+3" the chat panel shows the first message and the roll's header, but the roll card is cut off after about one line ("1d20+3" half visible) at the Scenes panel boundary. The composer, which was visible in step 18, is gone and no scroll cue is shown. The GM cannot read the result or send the next message without finding a scroll gesture.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/19-send-roll.png (step 19) vs docs/ux-audit/media/before/gm-session-table/android-tablet/gm/18-type-roll.png (step 18). Also step 17 shows the composer pushed to the panel's bottom edge (y 276-320 of a panel ending at about 324).
- Timing: none (send-roll 42 ms).
- Cause (inferred from source): ChatPanel.svelte sets the list to flex 1 1 auto, overflow-y auto, min-height 0 (lines 515-517) and the composer to flex 0 0 auto (line 527), so it should scroll; the clipping in the render suggests the chat panel body is taller than its dock cell. Not confirmed.
- Fix size: small (keep the composer pinned and the list scrolling inside the panel; scroll the list to the newest message) matched rule: loading/state fix inside one component. If the real cause is panel sizing it becomes big (changing default panel arrangement).
- Suggested change: pin the composer at the bottom of the chat panel, auto-scroll the list to the new roll, and make the scroll area visibly scrollable.

### O2. Drag feedback measured at 1206 ms with no visible progress
- Profiles: android-tablet. Severity: Major (low confidence). Dimension: responsiveness.
- Observed: the token ended in the new position in the screenshot, but the step took 1206 ms against a 4.7 ms floor, 5 to 10 times the next slowest tool step.
- Evidence: run.json step 11 drag-hero-a feedbackMs 1206; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/11-drag-hero-a.png (step 11); video.webm @ 00:02.346 (videoOffsetMs 2346).
- Cause: unknown. The figure may include the script's drag duration (a CDP drag), so it may not be pure UI latency. I cannot see from one screenshot whether a progress or ghost indicator was shown.
- Fix size: small (a drag ghost or pending-move indicator is a missing loading state) if the latency is real. Verify with the other profiles' step 11 before acting.
- Suggested change: show a ghost token at the drop cell while the move is confirmed; compare against desktop timings.

### O3. Tool rail truncates labels and is cut off at the bottom
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / flow.
- Observed: rail labels are clipped to the 48 px column: "Selec / Move", "Place token", "Temp", "Meas", "Regio". The rail runs past the status bar: the last visible button "Snap" is cut at the bottom, with no scroll cue, so further tools (fog and light tools, if any) are not discoverable from this screen. The tool for fog and vision is not visible at all.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/05-enter-world.png (step 5), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/09-choose-select-tool.png (step 9).
- Cause (inferred from source): ToolRail.svelte sets min-width var(--input-height-coarse) and max-width 100% on buttons (lines 1461-1463), so labels wrap or clip in a narrow column.
- Fix size: small (icons plus short labels, tooltips, a scroll shadow) matched rule: text/labels, size.
- Suggested change: use icons with accessible names, or widen the rail by a few px; add a fade or scroll cue at the bottom.

### O4. Chat composer position is unstable and its message field is tiny
- Profiles: android-tablet. Severity: Minor. Dimension: rendered.
- Observed: with an empty chat the composer sits directly under the filter tabs (y about 136-180); after one message it jumps to y about 276-320 below the message. The message field is only about 125 px wide, beside two selects of about 100 px each, so "Synthetic session message." wraps to three lines in a 52 px box and "/roll 1d20+3" fills it. The row also has no label for what "Myself" or "Roll mode" mean.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/16-type-chat-message.png (step 16), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/17-send-message.png (step 17), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/18-type-roll.png (step 18). run.json layoutShift is 0 for step 17, so the shift is not captured by the metric.
- Cause (inferred from source): the composer sits after the list in flow, and the list is content-sized.
- Fix size: small (field flex-grow, label text, spacing) matched rule: size/spacing/labels.
- Suggested change: give the message field the remaining width (put the selects on a second row or behind a menu), and keep the composer at a stable position.

### O5. Message actions Edit / Delete / Change audience are always visible and heavy
- Profiles: android-tablet. Severity: Minor. Dimension: flow / tablet.
- Observed: three large solid-blue buttons sit under the GM's own message; Delete is adjacent to Edit (about 4 px gap) with the same colour as Edit, so a mistouch is easy. Whether Delete asks for confirmation or offers undo was not exercised.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/17-send-message.png (step 17).
- Fix size: small (destructive styling, confirmation or undo toast) matched rule: missing confirmation state. Moving these into a menu would be big.
- Suggested change: give Delete a danger style and a confirm or undo toast; make the other two secondary buttons.

### O6. Stage shows a small slice of the map; tokens and labels cut off
- Profiles: android-tablet. Severity: Minor. Dimension: rendered / tablet.
- Observed: the stage is about 485 px wide beside chat and scenes panels, so about 7 of the grid's columns show; the second token is cut off by the bottom edge, and after the drag the hero's label "Mock Hero A" is clipped at the right edge. The harness's ping target (cell 10,7) was outside the visible area (see Harness issues).
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/08-activate-keep.png (step 8), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/11-drag-hero-a.png (step 11), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/15-ping-stage.png (step 15).
- Cause (inferred from source): not read; the layout is the default dock arrangement.
- Fix size: big (changing default panel arrangement for tablets, or fit-to-view on activation).
- Suggested change: on tablet widths, default to stage-wide layout with the side panels collapsed, or fit the scene to the stage when it is activated.

### O7. View-as / fog control is an unlabeled native select, about 36 px tall
- Profiles: android-tablet. Severity: Minor. Dimension: flow / tablet.
- Observed: the control reads "See all" with options "See all" and "Preview fog". Nothing says what it does ("view as"), and height is about 36 px, under the 44 px used by the rail and chat buttons. The "Ghost other levels" checkbox is about 13 px with its label next to it.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/12-view-as-hero-a.png (step 12, dropdown open), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/05-enter-world.png (step 5).
- Fix size: small (label, 44 px height, larger checkbox hit area) matched rule: labels, size.
- Suggested change: add a visible label such as "View as", raise the control to the coarse height, and make the checkbox row a 44 px target.

### O8. Activating a scene has no confirmation or undo
- Profiles: android-tablet. Severity: Minor. Dimension: flow.
- Observed: one tap on Activate changes the scene for every player immediately (Active badge appears in 71 ms) with no confirmation, toast or undo. In a one-scene test it is harmless, but on a live table the GM cannot see what changed for players.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/08-activate-keep.png (step 8); run.json step 8 feedbackMs 71.
- Cause (inferred from source): SceneBrowserPanel.svelte line 248 calls activate directly; the doc comment says Activate sets the scene every player renders (lines 112-123).
- Fix size: small (a toast with Undo) matched rule: missing confirmation state.
- Suggested change: show a toast "Scene 1 is now active for players" with an Undo.

### O9. Topbar shows a raw world UUID and unexplained "U" chips
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: "world fcd731a1-7ee4-4761-8c27-8eed82385a48" next to the name, and three round "U" chips with differently coloured dots that have no label.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/05-enter-world.png (step 5).
- Fix size: small (text) matched rule: text/labels.
- Suggested change: show the world's name, move the id to a details view, and label presence chips with names.

### O10. Chat panel styling flattens hierarchy
- Profiles: android-tablet. Severity: Polish. Dimension: rendered.
- Observed: filter tabs (All, General, GM), the @doc button, the gear and Send all use the same solid blue as primary actions; the selected tab differs only by bold text. The composer selects are grey native controls that look unlike the buttons.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/05-enter-world.png (step 5), docs/ux-audit/media/before/gm-session-table/android-tablet/gm/16-type-chat-message.png (step 16).
- Fix size: small (existing theme tokens) matched rule: color with theme tokens.
- Suggested change: render the filter tabs as a segmented control and reserve solid blue for Send.

### O11. Duplicate "Scenes" heading and small panel menu
- Profiles: android-tablet. Severity: Polish. Dimension: rendered / tablet.
- Observed: panel tab "Scenes" and an h2 "Scenes" a few px below. The panel's kebab (vertical dots) is about 20 px wide.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/07-open-scene-browser.png (step 7).
- Fix size: small matched rule: text, touch target size.
- Suggested change: remove the h2 and enlarge the kebab to 44 px.

### O12. World list: Delete sits beside the world entry
- Profiles: android-tablet. Severity: Polish. Dimension: tablet.
- Observed: a red-outlined "Delete" button is about 8 px from the world row that is tapped to enter; delete confirmation not exercised. The entry also takes two screens (login, world list) before the table.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/04-log-in.png (step 4).
- Fix size: small matched rule: spacing, confirmation state.
- Suggested change: add more space and ensure a confirmation.

### O13. Small layout shift on first paint of login
- Profiles: android-tablet. Severity: Polish. Dimension: responsiveness.
- Observed: layoutShift 0.0613 at step 1 (under the usual 0.1 threshold); I could not identify what moved from the screenshot.
- Evidence: run.json step 1 layoutShift 0.061328125, feedbackMs 216.
- Fix size: small.
- Suggested change: reserve space for the login card.

## Functional bugs
None confirmed from the screenshots. O1 (the composer vanishing after a roll) may turn out to be one if the chat panel does not scroll; steps to reproduce from the flow: log in as ux-gm, enter the world, send "Synthetic session message.", then send "/roll 1d20+3" in the chat panel on a 1024x640 viewport and check whether the composer and roll card remain reachable.

## Harness issues
- Step 12, android-tablet: view-as-hero-a was blocked with "no-option: the select offers no option \"\"" (the script looked up an option with an empty name; the select only offers "See all" and "Preview fog"). It also left the native picker open: the picker is still shown in step 13's screenshot (13-clear-vision-view.png), and the video offset jumps from 3648 to 7811 ms. Fog and vision were therefore not covered.
- Step 13, android-tablet: skipped because it depends on step 12.
- Step 15, android-tablet: ping-stage targeted cell (10,7), which lies beyond the visible 485 px stage ("covered by div.sc-dockview-panel-content"). That is the script's aim (it should pick a visible cell); see O6 for the related UI finding. No ping was observed.
- Step 11 timing (1206 ms) may include the CDP drag duration (O2).

## Decisions
- Rated O2 Major although the cause is uncertain, because the measured lag exceeds 1 s; it is flagged low confidence.
- Treated Android tablet touch target sizes as estimates measured by eye from the 1024x640 screenshots.
- Did not read keyboard screenshots because no step had keyboard.covered true.
- Read only ChatPanel.svelte, ToolRail.svelte and SceneBrowserPanel.svelte matches via grep, not the stage module or chat-card.

## UNREACHED
- stage, chat-composer and chat-card sources (not read). Video not watched. Other profiles (ipad, desktop) out of this dispatch.
