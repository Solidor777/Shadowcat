# Observations: player-play on android

Scope: flow player-play (move token, roll from sheet and chat, combat turn, read presented notes), profile android-tablet, roles gm and player-a. All screenshots are 1024x640 landscape. The tablet is emulated (Playwright Chromium touch emulation), not a real device: touch-target and keyboard results are estimates, and the dice overlay renders as a black silhouette that may be a software-WebGL artifact of the emulated run. Portrait orientation was not captured and is unchecked. I viewed every player-a screenshot except the near-duplicates of steps 11, 12 and 13 (step 11 matches 10; 12 and 13 are skipped steps), and GM steps 5-10, 12, 14, 19-22. Keyboard estimate images were not viewed because no step has keyboard.covered true.

Media root: `C:\Dev\Shadowcat\docs\ux-audit\media\before\player-play\android-tablet\` (abbreviated below as gm/NN and player-a/NN, e.g. player-a/08-drag-own-token.png).

## Run facts

| Profile / role | Engine | Outcome | floorMs | Notes from run.json |
|---|---|---|---|---|
| android-tablet / player-a | chromium (emulated) | complete | 3.39 | drag-own-token: the stage answered "No route to that point." and the token did not move; chat panel already open, launcher not used; see-my-turn and end-my-turn not run because the GM's begin-combat did not complete. Steps 8 no-feedback, 11 blocked (offscreen button.open-sheet), 12-13 skipped. No step has keyboard.covered true. Layout shift: step 1 = 0.061, step 16 = 0.048. |
| android-tablet / gm | chromium (emulated) | complete | 5.14 | start-combat recorded as create-combat, then select and add per token, roll-initiative, begin-combat. Steps 10 (covered by button.dice3d-dismiss) and 12 (covered by footer.statusbar) and 14 (cell offscreen) blocked; steps 11, 13, 15-18 skipped as dependents. Steps 19-22 (launcher, notes, briefing, present) ok. |

Feedback times (feedbackMs, floor about 3-5 ms) are all under 0.25 s except player-a step 7 (483 ms) and gm step 5 (426 ms, enter world). No step passes 1 s except the 15 s no-feedback wait in player-a step 8.

## Strengths

- S1. Login is a compact, clearly labelled form: two labelled fields, one full-width primary button, strong focus ring on the active field. Evidence: player-a/02-type-username.png (step 02), player-a/03-type-password.png (step 03); feedbackMs 49 and 46 in run.json steps 2-3.
- S2. Chat roll works in one step with immediate feedback: typing "/roll 1d20+2" and pressing Enter produced a result card in 59 ms (floor 3.4 ms), showing formula, large total (14) and the die value. Evidence: player-a/15-send-roll.png (step 15), run.json step 15 feedbackMs 59.
- S3. Own-token selection gives a clear state change: the token turns from blue to a yellow-outlined green and the Select / Move tool is highlighted. Evidence: player-a/07-select-own-token.png (step 07) against player-a/06-choose-select-tool.png (step 06).
- S4. The presented note arrives with an unmissable toast naming what the GM is presenting ("The GM is presenting: Mock Briefing") and opens the note in a window without the player asking; closing it takes one tap and returns cleanly in 86 ms. Evidence: player-a/16-read-presented-note.png (step 16), player-a/17-close-presented-note.png (step 17), run.json step 17.
- S5. The Panels launcher is a labelled list with icons, one tap from anywhere, with the player's menu showing only the panels that role needs (Chat, Actors, Combat, Factions, Notes, Tables, FX, Conditions, Audio, Settings) while the GM sees more (Assets, Game settings, Scenes). Evidence: player-a/09-open-launcher.png (step 09), gm/06-open-launcher.png (step 06).
- S6. Button feedback across the flow is fast: launcher 81 ms, actor panel 78 ms, tool select 40 ms, GM create-combat 228 ms, all within 0.25 s of the floor. Evidence: run.json player-a steps 6, 9, 10; gm step 8.
- S7. The GM's Present to players button, the note's access controls (Default access, Per-user access) and the GM's chat roll tools (Reroll this die, Change audience) are discoverable on the note and chat card themselves. Evidence: gm/21-open-briefing.png (step 21), gm/06-open-launcher.png (step 06 background chat card).

## Problems

### O1. Own character sheet cannot be opened from the Actors panel (docked panel does not scroll)
- Profiles: android-tablet (player-a; GM Actors panel likewise)
- Severity: Blocker (opening the sheet and rolling from it cannot be done; the chat roll is a workaround, so the roll task still completes)
- Dimension: flow
- Observed: Actors opens in the lower half of the dock showing only the heading, "Quick edit" condition icons and a search field cut off at the bottom edge; the actor list and its open-sheet button are below the visible area and the run could not reach them. Steps 12-13 (roll from sheet, close sheet) were skipped as a result.
- Evidence: player-a/10-open-actor-browser.png (step 10), player-a/11-open-own-sheet.png (step 11, outcome blocked, note "offscreen: button.open-sheet is outside the visible area"); video.webm @ 0:18.
- Timing: not applicable (no feedback because the control is unreachable).
- Cause (inferred from source): controller measurement says docked panels clip with overflow hidden and never become scroll containers; I did not open the source myself.
- Fix size: small (give the panel body an overflow rule, no structural change). Rule matched: "a missing ... state ... inside one screen or component". Judgement: the dock group is shared, so this may need a shell change; if the owner treats the dock as a theme-wide/panel-layout change it becomes big.
- Suggested change: make the panel content scroll; put the actor list above Quick edit (the player's first job here is to open their sheet), or show a pinned "Open my sheet" row.

### O2. Chat composer and tab header are pushed out of reach after a message arrives
- Profiles: android-tablet (player-a and gm)
- Severity: Major
- Dimension: flow
- Observed: with one roll in the log the chat panel shows the message card but the composer row is cut at the lower edge, only slivers of its controls remain visible, and the chat tab header scrolls off the top; a second roll cannot be typed without closing the Actors panel. For the GM the card plus its die tools (Reroll, Remove, Replace) consume the whole chat pane and the composer is gone.
- Evidence: player-a/15-send-roll.png (step 15), player-a/16-read-presented-note.png (step 16); gm/07-open-combat-tracker.png (step 07), gm/08-create-combat.png (step 08), gm/20-open-notes.png (step 20); compare the intact composer in player-a/14-type-roll.png (step 14).
- Timing: not applicable.
- Cause (inferred from source): controller measurement: chat pushes its tab header and composer off the top after messages arrive.
- Fix size: small. Rule matched: layout inside one component (message list as the scroll container, composer pinned).
- Suggested change: pin the composer to the panel bottom and scroll only the message list; follow-the-bottom behaviour.

### O3. "No route to that point." gives no reason or next step, and token movement fails
- Profiles: android-tablet (player-a)
- Severity: Major
- Dimension: flow
- Observed: dragging the selected token produced only a toast "No route to that point." and the token stayed put. The message does not say whether the point is blocked, out of range, out of the visible map, or not permitted for this player, and offers no suggestion.
- Evidence: player-a/08-drag-own-token.png (step 08); video.webm @ 0:02; run.json step 8 notes.
- Timing: run.json records no-feedback within 15000 ms although the screenshot shows the toast (see Harness issues). Video gap 0:02 to 0:18 is the script's wait.
- Cause (inferred from source): controller notes the player's end-turn and the See-as picker depend on an owner field that app-placed tokens do not get; the same missing ownership may be behind the failure. Not verified.
- Fix size: small (message text). Rule matched: "text and labels".
- Suggested change: name the cause ("A wall blocks that path", "You cannot move this token", "Out of movement range") and show a ghost path or red cell before drop.

### O4. 3D dice overlay darkens the player's stage and, for the GM, blocks the map
- Profiles: android-tablet (player-a, gm)
- Severity: Major
- Dimension: rendered / flow
- Observed: after the roll the player's stage goes near black and, after 17, a dark hexagon silhouette stays on the stage; the GM's stage keeps a large black hexagon from step 9 onward, and the select-hero steps were blocked by button.dice3d-dismiss. The die shows no face or number. No visible dismiss control appears in any screenshot.
- Evidence: player-a/15-send-roll.png (step 15), player-a/17-close-presented-note.png (step 17); gm/09-choose-select-tool.png (step 09), gm/10-select-hero-a.png (step 10, outcome blocked, coveredBy button.dice3d-dismiss).
- Timing: persists from video.webm @ 0:18 (player) to the end of the run; GM from about 0:19.
- Cause (inferred from source): controller measurement says a dice3d overlay with a dismiss button stays over the stage after a roll. The black silhouette may be a software-WebGL artifact of the emulated run (inferred).
- Fix size: small if it is a lifetime/auto-dismiss change; the result is already in chat. Rule matched: feedback state.
- Suggested change: auto-fade the overlay after the roll settles; make it non-blocking to pointer input; visible dismiss affordance.

### O5. Stage framing: grid is cut by the status bar and only part of the map is visible
- Profiles: android-tablet (gm, player-a)
- Severity: Major (GM could not place combatants, 3 blocked steps)
- Dimension: tablet
- Observed: the stage gets about half the width (about 485 px of 1024) and shows roughly 7 columns by 8 rows; tokens at the bottom are cut by the status bar (second token half hidden) and cell (4,8) is under the status bar, cell (15,7) is off-screen. No pan, zoom or fit control is visible in the tool rail.
- Evidence: gm/12-select-hero-b step (outcome blocked, coveredBy footer.statusbar; screenshot gm/ step 12 file named in run.json), gm step 14 (offscreen cell (15,7)); player-a/07-select-own-token.png (step 07) shows the token at the lower edge.
- Timing: not applicable.
- Cause (inferred from source): not read; default dock arrangement gives chat and stage equal width at 1024 px.
- Fix size: big (changing default panel arrangement) for the width; small for fit-to-scene on open.
- Suggested change: fit the scene on entry; leave a pan gesture or recentre button; reduce chat default width on tablets.

### O6. Combat tracker (GM) is cramped, run-together and clipped
- Profiles: android-tablet (gm)
- Severity: Major (for the combat steps the player depends on)
- Dimension: rendered
- Observed: the status reads "Not started No turn" with no separator, Pause / Advance / Sort / End are shown before combat has begun and no Begin control is visible, "Delete" wraps onto its own row, "Hide Group" label is jammed against a native select, "Add selected tokens (0)" is a dim button cut at the bottom edge, and the combatant list is not visible at all. Controller measurement: rows read "Unnamed" (not seen in my screenshots because the list is below the fold).
- Evidence: gm/08-create-combat.png (step 08, see gm/09-choose-select-tool.png step 09), gm/20-open-notes.png (step 20 shows the tracker squeezed to two rows).
- Timing: create-combat 228 ms.
- Cause (inferred from source): controller measurement on non-scrolling panels; markup not read.
- Fix size: small. Rule matched: text, spacing and states inside one component.
- Suggested change: separate "Not started" from "No turn"; hide End and Advance before start and show a primary "Begin combat"; give each row a name fallback from the actor or token.

### O7. Presented note shows editor internals to the player
- Profiles: android-tablet (player-a)
- Severity: Minor
- Dimension: rendered
- Observed: the presented note opens as a window headed "Sheet" with the title repeated three times (large heading, a "Note" field, a "Note" fieldset) plus a "Sort order 0" input: it reads as an edit form, and the window runs past the lower viewport edge with its end not visible.
- Evidence: player-a/16-read-presented-note.png (step 16).
- Timing: 20 ms feedback; layout shift 0.048 (run.json step 16).
- Cause (inferred from source): sheet-note module not read; the controller listed it as an input.
- Fix size: small to hide Sort order and duplicate title for non-owners; big if a separate read-only view is built.
- Suggested change: for presentation, show title and body only; make the window fit the viewport and scroll its body.

### O8. Presenting a note gives the GM no confirmation, and its access state is confusing
- Profiles: android-tablet (gm)
- Severity: Minor
- Dimension: flow
- Observed: after tapping "Present to players" the button only lightens; no toast or message confirms who received it. Default access reads "No access" yet the note is being shown to players; the Per-user access checkboxes are all empty.
- Evidence: gm/21-open-briefing.png (step 21) and gm/22-present-briefing.png (step 22); run.json gm step 22 feedbackMs 110.
- Timing: 110 ms.
- Cause (inferred from source): not read.
- Fix size: small. Rule matched: missing confirmation state.
- Suggested change: toast "Presented to 2 players"; clarify that presenting grants view for the session.

### O9. Tool rail labels are truncated
- Profiles: android-tablet (player-a, gm)
- Severity: Minor
- Dimension: rendered
- Observed: the rail is about 48 px wide, so "Select / Move" wraps and clips to "Selec / Move", "Meas" and "Cente on my token"; "Center on my token" is grey and reads as disabled. Rail buttons are about 43 x 45 px, borderline for touch.
- Evidence: player-a/05-enter-world.png (step 05), player-a/06-choose-select-tool.png (step 06), gm/05-enter-world.png (step 05).
- Timing: not applicable.
- Fix size: small. Rule matched: text, size.
- Suggested change: icon plus tooltip-free short labels, widen the rail, give Center-on-my-token an enabled look and a minimum 44 px target.

### O10. Small touch targets and small text
- Profiles: android-tablet
- Severity: Minor
- Dimension: tablet
- Observed: estimated from screenshots (approximate): launcher rows 36 px pitch; toast close X about 24 px; status-bar "Enable audio" about 20 px tall; login inputs 38 px; the Myself and Roll mode selects use about 12 px text.
- Evidence: player-a/09-open-launcher.png (step 09), player-a/08-drag-own-token.png (step 08), player-a/05-enter-world.png (step 05), player-a/02-type-username.png (step 02).
- Fix size: small. Rule matched: touch target size.
- Suggested change: 44 px minimum for tablet pointers; 16 px input text.

### O11. Chat controls: blue everywhere, unclear selects, bright message actions
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: All, General and GM tabs are all filled blue (the active one is only bolder); Edit and Delete under the player's roll are as loud as primary actions; two selects "Myself" and "Roll mode" give no label for what they set; the GM's roll card has an unlabelled empty input between "Remove this die" and "Replace this die's face"; the textarea placeholder is dim monospace. The native selects and textarea look unlike the rest of the buttons.
- Evidence: player-a/05-enter-world.png (step 05), player-a/15-send-roll.png (step 15), gm/06-open-launcher.png (step 06).
- Fix size: small. Rule matched: color and contrast with existing tokens.
- Suggested change: secondary styling for tabs and message actions, labels for the selects, hide the empty field.

### O12. The error toast stays and covers top-bar controls
- Profiles: android-tablet (player-a)
- Severity: Minor
- Dimension: rendered / flow
- Observed: the "No route" toast is still on screen at step 17, about 19 seconds after step 8 (offsets 2761 ms and 22286 ms), where it stacks with the presenting toast and covers the user avatars and settings wrench.
- Evidence: player-a/08-drag-own-token.png (step 08), player-a/17-close-presented-note.png (step 17); run.json videoOffsetMs.
- Fix size: small. Rule matched: feedback state.
- Suggested change: auto-dismiss after a few seconds, or move toasts below the top bar.

### O13. Player must choose the Select / Move tool first, with no hint
- Profiles: android-tablet (player-a)
- Severity: Minor
- Dimension: flow
- Observed: after entering the world no tool is active; the player has to tap Select / Move (step 6) before a token can be selected (step 7) and then drag (step 8). That is three steps for one move on a touch device, with no tap-to-move alternative visible.
- Evidence: player-a/05-enter-world.png (step 05), player-a/06-choose-select-tool.png (step 06).
- Fix size: big if the default tool changes behaviour; small if a hint is added.
- Suggested change: default players to Select / Move.

### O14. Token selection lag
- Profiles: android-tablet (player-a)
- Severity: Minor
- Dimension: responsiveness
- Observed: selecting the token took 483 ms; this is about five times the 0.1 s instant threshold but under 1 s, so no progress indicator is needed.
- Evidence: run.json player-a step 7 feedbackMs 483 against floorMs 3.39 (net about 480 ms); player-a/07-select-own-token.png (step 07).
- Timing: 483 ms.
- Fix size: small. Suggested change: show a pressed-state on the token immediately.

### O15. Roll card is terse
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: card shows "1d20+2", 14 and a boxed "12" with no word saying it is the die; the timestamp reads "22:00" without a date and the "general" pill duplicates the tab.
- Evidence: player-a/15-send-roll.png (step 15).
- Fix size: small. Suggested change: label the die faces and the modifier.

### O16. Top bar shows a raw world id and identical "U" avatars
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: the title reads "world e9039e2c-9f9a-44c1-9e75-ec8382d32fa7" instead of the world name; three presence avatars all show "U".
- Evidence: player-a/05-enter-world.png (step 05); the entry list shows the name "Synthetic Test World" (player-a/04-log-in.png, step 04).
- Fix size: small. Suggested change: use the world name and the user's initial.

### O17. Layout shift on open and when the note arrives
- Profiles: android-tablet
- Severity: Polish
- Dimension: responsiveness
- Observed: layout shift 0.061 at open-app and 0.048 at the note arrival (the gm launcher step 0.015); both are below the 0.1 "good" CLS limit.
- Evidence: run.json player-a steps 1 and 16; gm steps 1 and 6.
- Fix size: small. Suggested change: reserve space for the login card and the presented-note window.

## Functional bugs

- F1. Candidate: dragging the player's own selected token returns "No route to that point." and does not move it.
  - Profiles: android-tablet (player-a)
  - Severity: Major (movement is the first task of the flow; cause unverified)
  - Dimension: flow
  - Observed: player-a/08-drag-own-token.png (step 08).
  - Steps to reproduce: log in as the player, enter the world, choose Select / Move, tap own token (turns green), drag it to another cell, observe the toast. The script's drag target may have been unroutable (see Harness issues), so this is a candidate, not confirmed.
  - Cause (inferred from source): controller: owner field missing for app-placed tokens.
  - Fix size: small if permissions, big if an owner picker is needed.
  - Suggested change: see O3.
- F2. After a roll the dice overlay keeps intercepting taps on the GM stage.
  - Profiles: android-tablet (gm)
  - Severity: Major
  - Evidence: gm/10-select-hero-a.png (step 10, coveredBy button.dice3d-dismiss); gm/09-choose-select-tool.png (step 09).
  - Steps to reproduce: as the GM with a roll card in chat, choose the Select tool, tap a token under the overlay.
- F3. Combatant rows read "Unnamed" (controller measurement; not visible in my screenshots).
  - Profiles: android-tablet (gm)
  - Severity: Minor
  - Evidence: none from screenshots; the list is below the fold in gm/08-create-combat.png (step 08).

## Harness issues

- player-a step 8 (drag-own-token): marked no-feedback after 15000 ms although the screenshot shows the "No route to that point." toast; the toast was not counted as feedback. It also wasted 15 s of the run (video 0:02 to 0:18).
- player-a step 8: the drag target may have been an unroutable point (aimed at a cell outside the walkable area, or the script lacked ownership); the message cannot distinguish.
- player-a step 11 (open-own-sheet): blocked because the button is offscreen; a UI cause is visible in step 10 (O1), so it is a UI problem, not a script error.
- gm steps 10, 12, 14 (select-hero-a, select-hero-b, select-foe): the script aims at grid cell coordinates without scrolling the stage; step 10 has a UI cause (dice overlay), steps 12 and 14 have a UI cause (status bar, cell off-screen), but the script could have used the tracker or token list. Steps 11, 13, 15-18 were skipped as dependents, and player see-my-turn and end-my-turn never ran, so the combat-turn part of the flow is entirely unevaluated on this profile.
- player-a step 6: the chat panel was already open so the launcher was not used for it (recorded note).
- Both roles: keyboard.covered was false everywhere, so no keyboard images were reviewed.

## UNREACHED

- Combat turn for the player (see-my-turn, end-my-turn): not run.
- Roll from the sheet and the sheet window itself: steps blocked.
- Portrait orientation: not captured.
- Source files (stage, sheet-actor, chat-composer, chat-card, combat-tracker, notes, sheet-note): not read; every cause is marked as from controller measurements.
- Screenshots not viewed: player-a steps 11-13 (duplicates or skipped), GM steps 1-4, 11, 13, 15-18; keyboard images.

## Decisions

- Rated the sheet-access block a Blocker even though a chat roll completes the roll.
- Labelled the drag failure a candidate functional bug because the script's aim is unverified.
- Counted the black dice silhouette as a possible emulation artifact.
- Treated the GM's tracker and note screens as GM screens, as instructed.
