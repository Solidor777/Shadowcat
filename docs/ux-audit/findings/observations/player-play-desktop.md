# Observations: player-play on desktop

Scope: flow player-play, profiles desktop-1920 and desktop-1366, roles gm and player-a. Both profiles are real Chromium (not emulated); no tablet result is claimed here. Screenshot paths below are relative to `docs/ux-audit/media/before/player-play/`; "p" means `<profile>/player-a/`, "g" means `<profile>/gm/`. The GM role is judged as GM screens that drive the player's experience.

## Run facts

| Profile | Role | Engine | Outcome | floorMs | Steps ok / blocked / skipped / no-feedback | run.json notes |
|---|---|---|---|---|---|---|
| desktop-1920 | gm | chromium, emulated=false | complete | 3.31 | 12 / 3 / 6 / 0 (blocked: 10 select-hero-a, 12 select-hero-b, 14 select-foe) | "start-combat-with-scene-tokens: recorded as create-combat, then one select and one add step per token, then roll-initiative and begin-combat" |
| desktop-1920 | player-a | chromium, emulated=false | complete | 3.16 | 15 / 1 blocked (12 roll-from-sheet) / 0 / 1 no-feedback (8 drag-own-token) | drag-own-token: stage answered "No route to that point." and the token did not move; chat panel already open; see-my-turn and end-my-turn not run because the GM's begin-combat did not complete |
| desktop-1366 | gm | chromium, emulated=false | complete | 4.36 | same as 1920 gm (blocked 10, 12, 14) | same note as 1920 gm |
| desktop-1366 | player-a | chromium, emulated=false | complete | 5.66 | same as 1920 player (blocked 12, no-feedback 8) | same notes as 1920 player |

Every ok step has feedbackMs 28-500 ms; feedbackMs minus floorMs is therefore about the feedbackMs itself. Slowest: enter-world 453 ms (1920 gm), 500 ms (1366 gm), 320-333 ms (players); select-own-token 425 ms (1920) / 437 ms (1366); open-app 196-314 ms. Nothing exceeds 1 s on an ok step. The drag step waited the full 15,000 ms with no counted feedback. The keyboard field is null on every step (no keyboard estimate; no *-keyboard.png files exist for this flow). layoutShift: open-app 0.033 (1920) and 0.046 (1366) on both roles; open-launcher 0.005 / 0.009 (gm); read-presented-note 0.008 (1920) / 0.022 (1366) on the player; all others 0.

## Strengths

- S1. Login and world list are short and clear: one card, two labelled fields, one primary button; the world row shows the role ("(player)"). Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/01-open-app.png (step 01), docs/ux-audit/media/before/player-play/desktop-1920/player-a/04-log-in.png (step 04).
- S2. Feedback is fast everywhere it works: every ok step is under 0.5 s, most under 0.15 s (e.g. send-roll 59 ms at 1920, 44 ms at 1366; present-briefing 136 / 103 ms). Evidence: run.json steps 15 and 22 in desktop-1920/player-a, desktop-1366/player-a and the gm files.
- S3. The player's own token is clearly marked on selection (olive fill, yellow ring) and differs from the other token (blue). Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/07-select-own-token.png (step 07).
- S4. The roll card reads well: formula in monospace, large bold total (11), the individual die below, author name and time above. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/15-send-roll.png (step 15), docs/ux-audit/media/before/player-play/desktop-1366/player-a/15-send-roll.png (step 15).
- S5. The composer shows a strong, visible focus ring (white outline) when active. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/14-type-roll.png (step 14), docs/ux-audit/media/before/player-play/desktop-1366/player-a/15-send-roll.png (step 15).
- S6. The presented-note arrival is announced by a toast naming the note ("The GM is presenting: Mock Briefing"), so the player knows why a window appeared; feedbackMs 29 / 28 ms. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/16-read-presented-note.png (step 16).
- S7. The combat tracker has a real empty state with one full-width call to action ("No combat running on this scene." / "Create combat"). Evidence: docs/ux-audit/media/before/player-play/desktop-1920/gm/07-open-combat-tracker.png (step 07).
- S8. The GM's present dialog offers default access, per-user access checkboxes and one clear primary "Present to players" button. Evidence: docs/ux-audit/media/before/player-play/desktop-1366/gm/21-open-briefing.png (step 21).
- S9. The Actors panel has a hint under Quick edit ("Toggle a condition on the selected token(s).") and a search field. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/10-open-actor-browser.png (step 10).
- S10. A move the server refuses is not silent: the player gets a toast. (The wording is a problem, see O4.) Evidence: docs/ux-audit/media/before/player-play/desktop-1366/player-a/08-drag-own-token.png (step 08).

## Problems

### O1. Floating actor sheet clips its body and cannot scroll, so "roll from sheet" cannot be reached
- Profiles: desktop-1920, desktop-1366
- Severity: Blocker
- Dimension: flow / rendered
- Observed: The sheet window (about 520 px tall) shows Name, Display name, Faction, Shape, Width, and the Height field is cut off at the window's bottom edge; nothing below is visible and no scrollbar or scroll affordance exists. The scripted tap on the roll button was recorded "offscreen: button.svelte-cbc1b3 is outside the visible area". The player cannot see or reach any roll control from the sheet; they fall back to typing /roll in chat.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/11-open-own-sheet.png (step 11), docs/ux-audit/media/before/player-play/desktop-1920/player-a/12-roll-from-sheet.png (step 12, outcome blocked), docs/ux-audit/media/before/player-play/desktop-1366/player-a/11-open-own-sheet.png and 12-roll-from-sheet.png (steps 11, 12). video.webm @ 00:18 (1920 player, step 12 videoOffsetMs 18646).
- Timing: none (blocked).
- Cause (inferred from source): controller probe found the ~1,000 px body is not a scroll container inside the ~520 px window; I did not re-verify in source.
- Fix size: small (a scroll container inside one component; rule: missing overflow/scroll state, no structure change).
- Suggested change: make the sheet body `overflow:auto` with a bounded height, or size the window to content up to the viewport; put roll controls at the top of the sheet.

### O2. 3D dice overlay stays over the stage after a roll, darkening it and blocking taps
- Profiles: desktop-1920, desktop-1366 (both roles)
- Severity: Blocker (for the GM's combat setup, which is the prerequisite to the player's turn)
- Dimension: flow / rendered
- Observed: After the roll the whole stage goes near black for the player (tokens barely visible) and stays that way through the note and its close; a large black hexagon remains at the centre. For the GM the hexagon sits over the stage; selecting the two hero tokens was blocked by `button.dice3d-dismiss` and every dependent step (add tokens, roll initiative, begin combat, advance) was skipped, so the player never reached their combat turn. No visible dismiss control or timeout is evident in the screenshots.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/15-send-roll.png (step 15), docs/ux-audit/media/before/player-play/desktop-1920/player-a/17-close-presented-note.png (step 17), docs/ux-audit/media/before/player-play/desktop-1920/gm/10-select-hero-a.png (step 10, blocked by button.dice3d-dismiss), 12-select-hero-b (step 12), docs/ux-audit/media/before/player-play/desktop-1366/gm/10-select-hero-a.png (step 10); run.json steps 10-18 in desktop-1920/gm and desktop-1366/gm. video.webm @ 00:20 (1920 gm, step 10).
- Fix size: small if it is a dismiss/auto-fade of the existing overlay (feedback only; rule: missing state); big if the dice view must be redesigned.
- Suggested change: auto-fade the overlay when the roll settles, make the overlay non-blocking (pointer-events none outside its dismiss button), and give the dismiss button a visible label.

### O3. The stage is half the window and the foe token lies behind the dock
- Profiles: desktop-1920, desktop-1366
- Severity: Major
- Dimension: flow / rendered
- Observed: At 1920 the stage is about 935 px wide (x 55-987) and the dock occupies the right half, mostly an empty chat panel for a player (large dead area under the composer, step 05). The scripted tap on the foe cell (15,7) was blocked: covered by `div.dv-void-container` at 1920 and by `button.svelte-1729roq` at 1366. The GM cannot reach tokens that lie under the dock.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-play/desktop-1920/gm/14-select-foe.png (step 14, blocked), docs/ux-audit/media/before/player-play/desktop-1366/gm/14-select-foe.png (step 14, blocked).
- Fix size: big (changes default panel arrangement).
- Suggested change: default the dock narrower (about 30 percent) so the stage keeps most of the window; let the player's first-load view fit the whole scene.

### O4. "No route to that point." is unexplained and offers no recovery
- Profiles: desktop-1920, desktop-1366 (player)
- Severity: Major
- Dimension: flow
- Observed: Dragging the own token produced only the toast "No route to that point." and the token stayed; the walls on the map are visible (dark vertical bars) but nothing marks the blocked target, shows the path tried, or says whether the cause is a wall, the movement budget or a permission. run.json also records "no feedback within 15000 ms" for the step.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/08-drag-own-token.png (step 08), docs/ux-audit/media/before/player-play/desktop-1366/player-a/08-drag-own-token.png (step 08); run.json step 8 outcome no-feedback. video.webm @ 00:03 (1920 player, step 8 videoOffsetMs 3143).
- Fix size: small (text and a feedback state).
- Suggested change: say why ("A wall blocks that route") and flash the target cell; keep the token's ghost at the refused target for a moment.

### O5. Toasts do not clear, stack, and cover the top bar
- Profiles: desktop-1920, desktop-1366 (player)
- Severity: Minor
- Dimension: rendered
- Observed: The "No route" toast from step 08 is still on screen at steps 10, 11, 12, 15, 16 and 17 (about 15 s of video), then a second toast stacks under it. The toasts sit over the presence avatars and the settings (wrench) button at the top right, partly hiding them.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/16-read-presented-note.png (step 16), docs/ux-audit/media/before/player-play/desktop-1366/player-a/17-close-presented-note.png (step 17), docs/ux-audit/media/before/player-play/desktop-1920/player-a/10-open-actor-browser.png (step 10).
- Fix size: small.
- Suggested change: auto-dismiss errors after about 5-8 s and offset the stack below the top bar.

### O6. Chat composer is not pinned; it jumps down when the first message arrives
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered / responsiveness
- Observed: Before any message the composer row is at y 136-180 (1920), directly under the tabs; after the roll it is at y 322-366 under the message and Edit/Delete buttons, so the input the player is typing in moves. The messages push the composer down rather than the composer staying at the panel bottom. layoutShift recorded 0 for this step, so the move is visible in screenshots but not counted by the metric.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/14-type-roll.png vs 15-send-roll.png (steps 14, 15); docs/ux-audit/media/before/player-play/desktop-1366/player-a/14-type-roll.png vs 15-send-roll.png.
- Fix size: small (reorder inside the chat component, composer pinned at bottom with the list scrolling above it).
- Suggested change: pin the composer to the bottom of the chat panel, scroll the message list above it, follow-the-bottom.

### O7. GM chat composer is cut off by the neighbouring panel
- Profiles: desktop-1366 (clear), desktop-1920 (after the Notes panel opens)
- Severity: Major
- Dimension: rendered / flow
- Observed: With a roll card in chat and the Combat panel docked below, the composer (Myself / Roll mode / message / Send) is visible only as a 10 px sliver above the Combat header; the GM cannot type in chat. At 1920 the same sliver shows once Notes opens and the Combat panel moves up. Controller measured that chat pushes its tab header and composer off the top as messages arrive.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1366/gm/10-select-hero-a.png (step 10), docs/ux-audit/media/before/player-play/desktop-1366/gm/20-open-notes.png (step 20), docs/ux-audit/media/before/player-play/desktop-1920/gm/20-open-notes.png (step 20).
- Fix size: big (panel layout / min-heights; a minimum height for the chat panel).
- Suggested change: enforce a chat minimum height that always includes the composer, or collapse other panels first.

### O8. Tool rail labels are truncated and the rail runs off the window with no scroll
- Profiles: desktop-1920, desktop-1366
- Severity: Major
- Dimension: rendered
- Observed: The 48 px rail clips its text: "Select / Move" is cut at the right edge ("Select"), "Meas", "Cente / on / my / token" over four lines, "Cus", "Send emot", and for GM "Regio", "Snap: cell cente". Some tools ("Center on my token", "Cus", "Send emote") look disabled (grey) without a reason. At 1366 the list is cut off after the first emote (about 7 emote buttons then the window edge); at 1920 the GM rail runs off the bottom. No scrolling.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-play/desktop-1366/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-play/desktop-1920/gm/08-create-combat.png (step 08).
- Fix size: small (widen the rail or use icons plus tooltips, allow the rail to scroll).
- Suggested change: icon buttons with accessible names and tooltips; make the rail a scrolling column; state why a tool is disabled.

### O9. A presented note opens as an editor-style window titled "Sheet"
- Profiles: desktop-1920, desktop-1366 (player)
- Severity: Major
- Dimension: flow / rendered
- Observed: What the player reads is a window with the tab "Sheet", a heading "Mock Briefing", then a labelled field "Note" containing the title, a second box labelled "Note" with the body, and "Sort order 0" (an author-side field). Reading content is framed as a form; the body is small and sits in a bordered box with a blank area below; the window tab does not say it is a note or from the GM. The window opens over the stage with a white 1 px border (focus ring).
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/16-read-presented-note.png (step 16), docs/ux-audit/media/before/player-play/desktop-1366/player-a/16-read-presented-note.png (step 16). video.webm @ 00:23 (1920 player, step 16 videoOffsetMs 23367).
- Cause (inferred from source): src/modules/sheet-note/src/NoteSheet.svelte renders the note through the form (fieldset, canEditSource/canEditKind guards at lines 133-134, 349, 376); the player view is the same component with fields gated by permission.
- Fix size: big (a reading view is a new component or mode).
- Suggested change: a read-only reader for players: title as heading, body as text, tab named "Note", no Sort order; keep the editor for the GM.

### O10. Present-to-players gives the GM no confirmation and changes access silently
- Profiles: desktop-1920, desktop-1366 (GM)
- Severity: Major
- Dimension: flow
- Observed: Step 21 shows Default access "No access" (1920); after tapping "Present to players" the field reads "Can view" and the button turns pale, but nothing says who received the note, whether it worked, or that the access setting was changed as a side effect. The only confirmation is the toast on the player's screen. At 1366 step 21 already reads "Can view".
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/gm/21-open-briefing.png vs 22-present-briefing.png (steps 21, 22), docs/ux-audit/media/before/player-play/desktop-1366/gm/22-present-briefing.png (step 22).
- Timing: present-briefing feedbackMs 136 / 103 ms (fast, but no visible result in the GM window).
- Fix size: small (confirmation state in the same dialog).
- Suggested change: show "Presented to 2 players" inline or as a toast, and say that default access was raised.

### O11. Combat tracker toolbar is crowded and hard to read
- Profiles: desktop-1920, desktop-1366 (GM)
- Severity: Minor
- Dimension: rendered
- Observed: The status "Not started No turn" runs together with no separator; Pause, Advance, Sort and End are active before combat starts; the heading "Combat tracker" and rows sit flush at the panel's left edge (no inner padding, x about 987 at 1920); the toolbar wraps differently per width (Delete orphaned on its own line at 1920); "Notation 1d20", "Roll all" and "Settings..." sit in one line with the group controls below. "Add selected tokens (0)" is disabled with no reason shown. The controller also measured that combatant rows read "Unnamed" (not reached in screenshots because add-token was blocked, see F2).
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/gm/08-create-combat.png (step 08), docs/ux-audit/media/before/player-play/desktop-1366/gm/10-select-hero-a.png (step 10).
- Fix size: small.
- Suggested change: add panel padding, separate state from turn ("Not started - no turn"), disable controls that cannot apply, and group actions into rows by purpose.

### O12. Roll card action buttons: an empty button and an all-blue button row
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: The GM sees "Reroll this die", "Remove this die", an empty dark button, and "Replace this die's face" beside a lone "9"; all in saturated blue like primary buttons. The player sees "Edit" and "Delete" in the same blue directly under their own roll with no distinction for the destructive one.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/gm/08-create-combat.png (step 08), docs/ux-audit/media/before/player-play/desktop-1920/player-a/15-send-roll.png (step 15), docs/ux-audit/media/before/player-play/desktop-1366/gm/10-select-hero-a.png (step 10).
- Fix size: small.
- Suggested change: remove or label the empty control; use secondary or icon styling for per-message actions and a danger style for Delete.

### O13. Chat tabs and most buttons share the same blue, so the active tab is not obvious
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: "All", "General", "GM" are all filled blue; only a bolder "All" signals the active one. The same blue is used for @doc, Send (dimmed), Edit, Delete and the tool-state buttons, so primary and secondary actions cannot be told apart.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-play/desktop-1366/player-a/05-enter-world.png (step 05).
- Fix size: small (theme tokens; no new component).
- Suggested change: active tab filled, inactive tabs outlined or text-only; reserve the filled blue for the one primary action.

### O14. Actors list rows: actions look like separate actors
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: "Mock Hero A", "Open sheet", "Locate on scene" each fill a full-width row of equal weight, then "Mock Foe", "Open sheet"; nothing groups the actions with their actor. The list is clipped at the panel bottom (partially visible row "L...") with no scroll (controller measured the dock does not scroll). The player also sees "Mock Foe" in their actor list (step 10); whether that is intended visibility could not be determined from the screenshot.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/10-open-actor-browser.png (step 10), docs/ux-audit/media/before/player-play/desktop-1366/player-a/10-open-actor-browser.png (step 10).
- Fix size: small for the grouping; the visibility question is open.
- Suggested change: one card per actor with name and two compact action buttons on the right.

### O15. Actor sheet controls are inconsistent in height and style
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: Text inputs are about 40 px tall with a filled dark background; the Faction and Shape selects are about 18 px tall with the browser's default grey look and small text. Labels sit tight against their fields. The window's top 22 px bar is blank (no title) above the "Sheet" tab, and the title tab says only "Sheet" for actors and notes alike.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/11-open-own-sheet.png (step 11), docs/ux-audit/media/before/player-play/desktop-1366/player-a/11-open-own-sheet.png (step 11).
- Fix size: small.
- Suggested change: use one control height and the form's input recipe for selects; show the document name in the window title.

### O16. Entering the world shows an empty, unlabelled stage; no loading state
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: responsiveness
- Observed: Right after enter-world (320-500 ms) the stage is a dark grid with one small dot and no map or tokens, no spinner or "loading scene" text; the map appears later. The login card also shifts (layoutShift 0.033 / 0.046 on open-app). Token selection takes 425-437 ms (above the 0.1 s feel) with no intermediate state.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05) vs 06-choose-select-tool.png; run.json steps 1, 5, 7 (desktop-1920/player-a, desktop-1366/player-a).
- Timing: enter-world 320-333 ms player / 453-500 ms GM, floor 3-6 ms; select-own-token 425 / 437 ms.
- Fix size: small (a loading state).
- Suggested change: show "Loading scene..." and a skeleton until the scene art is ready; add a hover/press state to token selection.

### O17. Top bar shows a raw world ID and identical avatars; the world row does not look clickable
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: The top bar shows "world 22b74e54-d009-4b7d-8203-9597c3cdf2ea" instead of "Synthetic Test World". The three presence avatars all show "U" with only a small coloured dot to tell them apart. On the world list, the world row is styled like a text field and gives no hover or arrow, so it does not look like the control that enters the world.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-play/desktop-1920/player-a/04-log-in.png (step 04).
- Fix size: small.
- Suggested change: show the world name; use usernames or initials in avatars with a tooltip; style the world row as a button.

### O18. Notes panel rows put Delete next to the note name; fields clip at the bottom
- Profiles: desktop-1920, desktop-1366 (GM)
- Severity: Minor
- Dimension: rendered / flow
- Observed: "Mock Briefing", "Delete", "Move to" are equal-weight buttons in one row; no confirmation is visible. At 1366 the "Note name / Create" row is cut off at the window bottom (step 20) with no scrolling.
- Evidence: docs/ux-audit/media/before/player-play/desktop-1366/gm/20-open-notes.png (step 20), docs/ux-audit/media/before/player-play/desktop-1920/gm/20-open-notes.png (step 20).
- Fix size: small.
- Suggested change: put Delete and Move in a row menu, confirm or offer undo on delete.

## Functional bugs

### F1. A token placed through the app has no owner, so a player cannot end their turn or use "See as"
- Profiles: both. Severity: Major (turn flow unreachable). Dimension: flow.
- Observed: not seen on screen; the walk could not reach it because the GM's begin-combat was blocked (run.json notes: "see-my-turn, end-my-turn: not run; the GM's begin-combat did not complete"). Reported by the controller (inferred from source by two reviewers): both depend on an owner field that tokens and combatants placed through the app do not get.
- Evidence: run.json notes in desktop-1920/player-a and desktop-1366/player-a; docs/ux-audit/media/before/player-play/desktop-1920/gm/10-select-hero-a.png (step 10) shows the blocked setup.
- Steps to reproduce: (1) GM places tokens with the place tool; (2) GM creates combat and adds the tokens; (3) begin combat; (4) as the player, look for the turn indicator and the end-my-turn control.
- Fix size: big (data model: owner assignment on place).
- Suggested change: set owner on placement or assign via the token's actor ownership.

### F2. Combat tracker rows read "Unnamed"
- Profiles: both (GM). Severity: Major. Not seen in screenshots (no combatants were added, steps 11, 13, 15 skipped); reported by the controller's measurement.
- Steps to reproduce: add selected tokens to a combat, read the tracker rows.
- Evidence: controller measurement; run.json steps 11-15 skipped in desktop-1920/gm.
- Fix size: small if the name is read from the token or actor; unverified.

### F3. Present changes the note's Default access (possible)
- Profiles: both (GM). Severity: Minor. Possibly intended.
- Observed: Default access reads "No access" before and "Can view" after pressing "Present to players" (desktop-1920 gm steps 21 and 22). See O10.
- Steps to reproduce: open the note, leave Default access at No access, press Present to players, re-read the field.

## Harness issues

- Step 8 drag-own-token (both profiles, player-a): the script dragged the token and got "No route to that point."; the target cell and path are not recorded, and the walls make a bad target plausible. Record the target cell and choose one with an open route, then wait for the toast instead of 15,000 ms.
- Step 12 roll-from-sheet (both profiles, player-a): the target is an unscoped hashed class (`button.svelte-cbc1b3`); the script should locate the roll control by role or name. The offscreen outcome is also a real UI problem (O1).
- Steps 10, 12, 14 select-hero-a / select-hero-b / select-foe (both profiles, gm): the GM script selects tokens by canvas cell while the player's roll overlay is on screen; step 14's cell (15,7) is outside the visible stage. The script should dismiss the dice overlay (`button.dice3d-dismiss`) and use token or actor panel "Locate on scene" instead of cell coordinates. The block is also a real UI problem (O2, O3).
- Steps 11, 13, 15-18 (gm) were skipped by dependency; steps see-my-turn and end-my-turn (player) did not run. The combat-turn part of the flow is therefore unobserved.
- The two roles ran concurrently and the GM's steps 6-9 start 18 s after step 5 (videoOffsetMs 840 to 19443); the GM's 3D dice overlay came from the player's roll, so ordering the roll before the GM's token steps caused the block.
- No keyboard estimates (keyboard null) were recorded for any step; keyboard reach and focus visibility were judged only from S5.

## UNREACHED

- Combat turn steps (add tokens, roll initiative, begin combat, advance, see my turn, end my turn): never executed (blocked or not run).
- Screenshots not opened: 02, 03 (login typing) in all runs; player 06, 09, 13 in desktop-1366; most gm steps 01-06, 09, 11, 13, 15-19, 21 at 1366. Judged from run.json (outcome ok) only.
- Source files in stage, sheet-actor, chat-composer, chat-card, combat-tracker, notes: not read (greps for "Unnamed" in combat-tracker and "No route" in stage returned nothing); only NoteSheet.svelte lines surfaced by grep were used.
- Video: not watched; offsets computed only from videoOffsetMs.

## Decisions

- Treated the drag "No route" as both a UI problem (O4, unclear message) and a harness issue (aim).
- Classified the dice overlay as Blocker because the GM's combat setup, which the player's turn depends on, stopped on it.
- Classified the "reader view for notes" as big (new component) and the dice overlay fix as small (feedback only).
- Counted the Actors "Mock Foe" visibility only as an open question inside O14.
- Gave F1 and F2 no screenshot evidence; they rest on the controller's measurements and run.json notes.
