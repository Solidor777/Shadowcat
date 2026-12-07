# Observations: gm-session-table on desktop

Scope: gm role only (the only role folder under desktop-1920 and desktop-1366). Both profiles are real Chromium (emulated: false), so no tablet caveat applies. No step has keyboard.covered true, so no *-keyboard.png was read. Screenshots read: 1920 steps 1, 5, 7, 8, 10, 11, 12, 15, 17, 19; 1366 steps 5, 8, 11, 15, 19. Other steps were judged from run.json only.

## Run facts
- desktop-1920 (docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/run.json): chromium, emulated false, floorMs 3.32, video.webm. 19 steps: 17 ok, 1 blocked (12 view-as-hero-a: no option "See as ux-player-a" within 3000 ms), 1 skipped (13 clear-vision-view, depends on 12). No scroll, no coveredBy. Layout shift 0.033 on step 1 only.
- desktop-1366 (docs/ux-audit/media/before/gm-session-table/desktop-1366/gm/run.json): chromium, emulated false, floorMs 5.34, video.webm. 19 steps: 16 ok, 2 blocked (12 view-as-hero-a: "the select offers no option \"\""; 15 ping-stage: cell (10,7) covered by button.create), 1 skipped (13). Layout shift 0.046 on step 1 only.
- feedbackMs, 1920 / 1366: login 107/120; enter-world 375/453; open-launcher 55/63; open-scene-browser 45/57; activate-keep 61/67; choose-select-tool 41/48; select-hero-a 225/225; drag-hero-a 637/631; choose-ping 63/70; ping-stage 280/blocked; send-message 56/59; send-roll 46/60. Floors are 3-5 ms, so feedbackMs minus floor is about equal to feedbackMs.

## Strengths
- S1: Scene activation gives clear state change on the row. The "Viewing" badge becomes "Active" and the Activate button greys out, so the action is visibly done and cannot be repeated. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/07-open-scene-browser.png (step 07) vs 08-activate-keep.png (step 08); 1366 08-activate-keep.png; feedback 61 ms (run.json step 8).
- S2: The scene panel explains the "Viewing a scene other than the active one." state and offers a "Follow active" button next to it. Evidence: desktop-1920/gm/07-open-scene-browser.png (step 07).
- S3: Moving a token is direct (select, drag) and the result is unambiguous: the token moves 3 cells, a name label "Mock Hero A" and a yellow selection ring appear. Evidence: desktop-1920/gm/10-select-hero-a.png and 11-drag-hero-a.png (steps 10, 11); desktop-1366 same steps.
- S4: Tool rail shows the active tool with a filled blue button (Select / Move, then Ping). Evidence: desktop-1920/gm/10-select-hero-a.png (step 10), 15-ping-stage.png (step 15).
- S5: Chat send, dice send and tool switching feel instant (41-63 ms, run.json steps 9, 14, 17, 19 on both profiles). The roll result card shows the formula, the total and the individual die. Evidence: desktop-1920/gm/19-send-roll.png (step 19).
- S6: Ping gives visible feedback on the stage: a small dot at step 15 that grows to a ring by steps 17 and 19, which fits a short pulse. Evidence: desktop-1920/gm/15-ping-stage.png (step 15), 17-send-message.png (step 17).
- S7: Grid, walls and tokens are high contrast against the tan map and the dark chrome stays out of the way; the grid is legible at both sizes. Evidence: desktop-1366/gm/08-activate-keep.png (step 08).

## Problems

### O1: Chat composer is clipped by the panel below it once messages arrive
- Profiles: desktop-1366 (clearly), desktop-1920 (mild)
- Severity: Major
- Dimension: rendered
- Observed: At 1366 after the roll, the roll card ends at the Scenes panel edge, so the composer (select, input, Send) is cut in half or hidden; the user cannot see the field they just typed in. At 1920 step 19 the composer row is also cut at the boundary ("Myself", "Roll mode" half visible, Send cut off) with the Scenes panel directly below. In step 17 the composer sits under the last message instead of at the bottom of the panel, and moves down (y 136 at step 5, y 276 at step 17) as messages are added.
- Evidence: desktop-1920/gm/19-send-roll.png (step 19); desktop-1366/gm/19-send-roll.png (step 19); desktop-1920/gm/17-send-message.png (step 17) vs 05-enter-world.png (step 05).
- Timing: send-message 56/59 ms, send-roll 46/60 ms (fast; the problem is layout, not speed).
- Cause (inferred from source): ChatPanel.svelte:515-527 shows a flex messages region (overflow-y auto) and a flex 0 0 auto block; the docked panel height (about 500 px at 1920, 350 px at 1366) may be smaller than the sum. Not verified.
- Fix size: small if the composer is pinned to the bottom of the chat panel and the message list scrolls (a change inside one component, "layout inside one component"); big if the default panel arrangement has to change.
- Suggested change: pin the composer under a scrolling message list, and give the default Chat panel more of the right column than the Scenes panel.

### O2: Tool rail labels are truncated and the rail overflows the viewport
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: The rail is about 48 px wide. Labels are clipped or wrapped to 3 lines: "Select / Move" (clipped to "Select"), "Regio", "Temp", "Meas", "Snap: cell cente", "Cente on my token". Items run off the bottom; at 1366 the rail is cut at "Snap: cell cente" (no visible scroll cue), and at 1920 the emote buttons are cut at the bottom edge. Not every tool is reachable by eye. Different row heights make the rail uneven.
- Evidence: desktop-1920/gm/05-enter-world.png (step 05); desktop-1366/gm/05-enter-world.png (step 05); desktop-1920/gm/10-select-hero-a.png (step 10, shows the extra "Speak as this token" entry added).
- Cause (inferred from source): ToolRail.svelte:1453-1506 uses a column with min-width and overflow-wrap: anywhere; the text is not given an icon-only or tooltip treatment.
- Fix size: small (labels, spacing, width; rule: "text and labels, spacing, size").
- Suggested change: widen the rail or use icons with tooltips and accessible names, and make the rail scroll with an edge fade.

### O3: Selecting a token inserts a new rail item and shifts the lower rail
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: Selecting Mock Hero A adds "Speak as this token" above the emote buttons and pushes them down about 110 px, so a user aiming at an emote can hit the wrong one. layoutShift reports 0 for step 10 (the metric does not see canvas or shifted rail items inside the measured area).
- Evidence: desktop-1920/gm/08-activate-keep.png (step 08) vs 10-select-hero-a.png (step 10).
- Fix size: small (reserve space or a disabled state; rule: "a missing state").
- Suggested change: keep the item in place disabled when no token is selected.

### O4: Chat buttons all use the same bright blue, so there is no hierarchy
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: The channel tabs All / General / GM, the settings gear, @doc, and per-message Edit / Delete / Change audience / Reroll / Remove / Replace die buttons are all the same filled blue. The active channel "All" differs only by bold text. Delete looks the same as Edit. The destructive action has no confirmation or undo visible.
- Evidence: desktop-1920/gm/17-send-message.png (step 17); desktop-1920/gm/19-send-roll.png (step 19).
- Fix size: small (color with existing theme tokens, a confirmation state). Rule: "color and contrast with existing theme tokens".
- Suggested change: make message actions secondary or hover/focus reveal with a keyboard path, show the selected tab with an underline or filled pill and other tabs as plain, mark Delete as destructive and confirm or undo it.

### O5: Roll result card is cluttered and has an empty button slot
- Profiles: desktop-1920
- Severity: Minor
- Dimension: rendered
- Observed: A 1d20+3 roll shows the formula, "6" large, a boxed "3", then "3" again beside three buttons ("Reroll this die", "Remove this die", an empty dark box, "Replace this die's face"), then three more message buttons. The empty button slot has no label. The total 6 does not equal 3 + 3 visibly, so the relation between the numbers is unclear.
- Evidence: desktop-1920/gm/19-send-roll.png (step 19).
- Fix size: small (labels, empty slot, spacing).
- Suggested change: hide per-die edit tools behind a menu, fix the empty control, and show "3 + 3 = 6" or the breakdown.

### O6: Stage is half the window and the right column is mostly empty
- Profiles: desktop-1920 (strongest), desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: At 1920 the stage spans x 55-987 and the right column is 930 px wide, mostly empty dark space below the chat inputs (y 190-540) and below the scenes list. At 1366 the stage is only about 655 px wide, which hides grid cells the walk script wanted (O9 ping blocked at cell (10,7)). The Chat and Scenes panels use the width for single-line rows.
- Evidence: desktop-1920/gm/08-activate-keep.png (step 08); desktop-1366/gm/08-activate-keep.png (step 08); desktop-1366/gm/15-ping-stage.png (step 15, blocked).
- Fix size: big (changes the default panel layout).
- Suggested change: default the stage to a larger share and the chat to a narrower column.

### O7: Stage is blank with no loading or empty state on enter
- Profiles: desktop-1366 (visible), desktop-1920 (scene already drawn)
- Severity: Minor
- Dimension: responsiveness
- Observed: After "Enter world" at 1366 the stage shows only a dark grid and one dot, with no spinner or "loading scene" text; the map and tokens appear later (by step 8). The Chat panel shows an empty region with no "No messages yet" text.
- Evidence: desktop-1366/gm/05-enter-world.png (step 05); desktop-1920/gm/05-enter-world.png (step 05 chat empty).
- Timing: enter-world feedbackMs 375 (1920) and 453 (1366), floor 3-5 ms (run.json step 5): over about 0.1 s but under 1 s, so a progress indicator is optional; the empty text matters more.
- Fix size: small (missing loading or empty state).
- Suggested change: show a loading line on the stage and an empty hint in the chat.

### O8: Drag and select take longer than the instant threshold with no in-progress feedback
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: responsiveness
- Observed: Selecting a token takes 225 ms and a drag 631-637 ms to show a result (both more than 0.1 s). The screenshots show only the end state: no path, distance, or ghost is visible, and I cannot tell from stills whether the token follows the pointer.
- Evidence: run.json step 10 (225 ms on both) and step 11 (637 ms, 631 ms); desktop-1920/gm/11-drag-hero-a.png (step 11).
- Fix size: small (feedback only).
- Suggested change: show an immediate selection ring and a drag ghost; verify in video (video.webm @ 00:02 for 1920, offset 2006 ms) whether the token tracks the pointer.

### O9: Stage ping is hidden or narrow at 1366, and ping has no discoverable hint
- Profiles: desktop-1366
- Severity: Minor
- Dimension: flow
- Observed: With Ping selected there is no hint about how to ping ("click the map"), and at 1366 the cell the script chose is under the Scenes panel (see Harness issues). After pinging at 1920 the ping marker is a tiny 6 px dot at 280 ms (step 15), which is easy to miss.
- Evidence: desktop-1920/gm/15-ping-stage.png (step 15); desktop-1366/gm/15-ping-stage.png (step 15).
- Timing: ping-stage feedbackMs 280 (1920).
- Fix size: small (feedback and label).
- Suggested change: a tool hint line and a larger initial ping marker.

### O10: Header shows a raw world id and ambiguous presence chips
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: The top bar reads "world c74be99b-48f6-4804-ae99-4686b27b3a66" (a UUID) instead of a name; three "U" avatar chips with a green or grey dot cannot be told apart, and the dot colour alone carries online state. "Pause game" and "Also pause audio" sit together with no label on what pausing does.
- Evidence: desktop-1920/gm/05-enter-world.png (step 05); desktop-1366/gm/05-enter-world.png (step 05).
- Fix size: small (labels).
- Suggested change: show the world name, a tooltip or initials per user, and a text or shape cue for presence.

### O11: Chat input placeholder and field labels are low contrast and use a monospace face
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: "Message #General" is tiny grey monospace text on a grey field; the "Myself" and "Roll mode" native selects use a different look from the buttons next to them; the scene row's disabled "Activate" is dim grey on dark. The input focus ring at step 17 is a strong white outline (good), but the other controls have no visible focus state in the stills.
- Evidence: desktop-1920/gm/05-enter-world.png (step 05); desktop-1920/gm/17-send-message.png (step 17, focus ring on input).
- Fix size: small (contrast with theme tokens).
- Suggested change: use the body face and an AA-contrast placeholder; put a visible label on "Myself" (audience) and "Roll mode".

### O12: Duplicate headings and an unclear view-as control
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: flow
- Observed: The Scenes panel tab reads "Scenes" and the body repeats a "Scenes" heading. On the stage, the unlabelled select showing "See all" (options "See all" and "Preview fog") has no label saying it is the GM view-as control; "Ghost other levels" sits beside it with no explanation. In my run the select offers no player to preview as (see Harness issues), so fog and vision were not seen.
- Evidence: desktop-1920/gm/12-view-as-hero-a.png (step 12, open dropdown shows two options); desktop-1920/gm/07-open-scene-browser.png (step 07).
- Fix size: small (labels).
- Suggested change: label the select ("View as") and remove the duplicate heading.

### O13: Opening a scene requires a launcher detour
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: flow
- Observed: Activating a scene took 4 steps (open launcher, open Scenes, then Activate; steps 6-8), and the Scenes panel is not open by default for a GM, so the main task has no visible entry. Not a blocker; the panels menu works.
- Evidence: desktop-1920/gm/05-enter-world.png (step 05, no scenes panel) vs 07-open-scene-browser.png (step 07); run.json steps 6-8.
- Fix size: big (changes default panel arrangement).
- Suggested change: open Scenes by default for a GM with no active scene.

## Functional bugs
None confirmed from the screenshots. Unverified: on both profiles the chat card after the roll shows total 6 with dice values 3 and 3 (1920, step 19). With 1d20+3 a die value of 3 gives 6 which is consistent, so no bug. At 1366 step 19 the total 11 is also plausible. No wrong results were seen.

## Harness issues
- Step 12 view-as-hero-a, desktop-1920: script requested the option "See as ux-player-a" but the select lists only "See all" and "Preview fog" (desktop-1920/gm/12-view-as-hero-a.png). The seed world probably has no player seat or the script names the wrong option. Fog and vision were therefore not exercised on either profile. Step 13 skipped as a result.
- Step 12 view-as-hero-a, desktop-1366: the note reads "no option \"\"" so the script found the select but no usable option; same cause as above.
- Step 15 ping-stage, desktop-1366: the script targeted cell (10,7) at about x 760, which lies right of the 710 px wide stage and under the Scenes panel's "New scene" button (button.create). The script should pick a cell inside the visible stage. Judged from the screenshot, the target is off the stage, so not a UI blocker (the narrow stage is O6).
- Steps 17 and 19 on 1366: the script's screenshots cannot show the typed text or sent state because the composer is scrolled out of view (see O1); the feedback timing is still recorded.
- Chat messages carry time stamps 19:54 and 20:05 on the two runs, from the real clock; not a problem.

## UNREACHED
- Screenshots not opened: 1920 steps 2, 3, 4, 6, 9, 13, 14, 16, 18; 1366 steps 1-4, 6, 7, 9, 10, 12, 13, 14, 16-18. Judged from run.json only.
- Video not watched. Source read only by grep (ToolRail, ChatPanel, Composer styles); stage and chat-card source not read.
- Fog, vision and the GM view-as flow were not seen because step 12 was blocked.

## Decisions
- Treated step 12 and the 1366 step 15 block as Harness issues because the screenshot shows no UI cause for 12 and the target for 15 lies outside the stage.
- Counted a narrow default stage (O6) as a UI problem separately from the harness issue.
- Judged O1 Major on the 1366 evidence even though the 1920 clipping is milder.
- Listed no tablet findings; the task covers desktop only.
