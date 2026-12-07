# Observations: player-play on ipad

Scope: flow player-play (move token, roll from sheet and chat, take a combat turn, read presented notes), profiles ipad-portrait (834x1194) and ipad-landscape (1194x834). Role folders: `gm` (drives the player's experience, judged as GM screens) and `player-a`. Both profiles ran in Playwright WebKit with touch emulation (`emulated: true`), not on real iPads: touch behaviour, keyboard height, scroll and WebGL rendering may differ on a device. WebKit cannot do touch-drag or scroll in this tool, and `layoutShift` is Chromium only, so layout shift was judged by comparing consecutive screenshots only.

Path shorthand: `PP/` = `C:\Dev\Shadowcat\docs\ux-audit\media\before\player-play\`; `P/` = `PP/ipad-portrait/`, `L/` = `PP/ipad-landscape/`; `gm` and `player-a` are the role folders. Step numbers are run.json `index`. Quotes of numbers come from run.json.

## Run facts

| Profile / role | Engine | Outcome | floorMs | Notes (run.json) |
|---|---|---|---|---|
| ipad-portrait / gm | webkit, emulated | complete | 12.9 | start-combat recorded as create-combat, then select+add per token, roll-initiative, begin-combat. Steps 10 blocked (covered by `button.dice3d-dismiss`), 14 blocked (cell (15,7) offscreen); 11, 15, 16, 17, 18 skipped (dependency chain). |
| ipad-portrait / player-a | webkit, emulated | complete | 73.4 | chat panel already open, launcher not used. "see-my-turn, end-my-turn: not run; the GM's begin-combat did not complete". Step 8 skipped (touch-drag not available on webkit), 11 blocked (`button.open-sheet` offscreen), 12 and 13 skipped (dependency). |
| ipad-landscape / gm | webkit, emulated | complete | 8.0 | step 14 blocked (cell (15,7) covered by `header.svelte-1729roq`), 15 skipped, 18 no-feedback ("Mock Hero A was not found as the current row; the current row reads 'Unnamed ...'"). |
| ipad-landscape / player-a | webkit, emulated | complete | 109.1 | chat already open. "the turn was not confirmed to be Mock Hero A's, so whether end-my-turn is offered could not be judged". Step 8 skipped (touch-drag), 11 blocked (`button.open-sheet` offscreen), 12 and 13 skipped. |

Keyboard estimate: every `keyboard.covered` is false (portrait: field bottoms 180 to 335.9 vs keyboard top 835.8; landscape: field bottoms 180 to 335.9 vs keyboard top 483.7). No `*-keyboard.png` was needed. This is an estimate, not a real iPad keyboard.

Feedback minus floor (ms), player-a, portrait / landscape: launcher 356 / 336, actor browser 443 / 471, select token 1420 / 1604, type-roll 1494 / 1477 (includes typing), send-roll 445 / 472, read presented note 164 / 279 (passive), close note 612 / 825. GM (floor ~8 to 13): launcher ~746 to 825, combat tracker 785 to 806, create combat 756 to 837, select token 1257 to 1326, add combatants 853 to 922, present 805 to 810.

Not seen in any run: dragging a token (skipped), the actor sheet and roll-from-sheet (blocked), the player's end-my-turn, the "See as" picker.

## Strengths

- **S1** A chat roll reads clearly: the total (21 / 5) is the largest element, the formula `1d20+2` sits above it, author and time ("ux-player-a 21:58", "general" tag) head the card. Evidence: `P/player-a/15-send-roll.png` (step 15); `L/player-a/15-send-roll.png` (step 15). Timing: send-roll feedbackMs 518 / 581.
- **S2** The presented note reaches the player fast and announces itself: a toast "The GM is presenting: Mock Briefing" and the note window open without the player doing anything. Evidence: `P/player-a/16-read-presented-note.png` (step 16, feedbackMs 237); `L/player-a/18-read-presented-note.png` (step 18, feedbackMs 388). The close button is a clear 44 px "x" at the window's top right (`P/player-a/16-read-presented-note.png`).
- **S3** The Send button is visibly disabled when the box is empty and bright when there is text; the field shows a focus ring. Evidence: `P/player-a/05-enter-world.png` (step 5) vs `P/player-a/14-type-roll.png` (step 14); `L/player-a/14-type-roll.png`.
- **S4** The active tool is unmistakable (blue "Select / Move"). Evidence: `P/player-a/07-select-own-token.png` (step 7).
- **S5** GM token selection has a strong state: selected token turns olive with a yellow ring and a name label, and "Add selected tokens (0)" changes to "(1)". Evidence: `P/gm/12-select-hero-b.png` (step 12) vs `P/gm/10-select-hero-a.png` (step 10).
- **S6** The launcher is a short, icon-plus-word list of every panel. Evidence: `L/player-a/16-open-launcher.png` (step 16, feedbackMs 784).
- **S7** The chat field sits at the top of its panel, so the keyboard estimate never covers it. Evidence: run.json steps 2, 3 and 14 (`keyboard.covered` false, both profiles). Estimate only.
- **S8** Initiative values are visible and editable after "Roll all" (15 and 5). Evidence: `L/gm/16-roll-initiative.png` (step 16).

## Problems

### O1 Own sheet cannot be reached: the Actors panel does not scroll
- Profiles: ipad-portrait, ipad-landscape. Severity: Blocker. Dimension: flow, tablet.
- Observed: after the Actors panel opens, the list shows "Mock Hero B / Open sheet / Locate on scene / Mock Foe / Open sheet / Locate on scene" and is cut at the bottom edge mid-row. The run targeted `button.open-sheet` and found it offscreen, so the player never opens a sheet and never rolls from it. The step 10 and step 11 screenshots are identical (nothing changed). The player's own actor is not visible in the list in either profile (portrait starts at "Mock Hero B", landscape at "Mock Foe").
- Evidence: `P/player-a/10-open-actor-browser.png`, `P/player-a/11-open-own-sheet.png` (steps 10, 11); `L/player-a/10-open-actor-browser.png`, `L/player-a/11-open-own-sheet.png`; run.json steps 11 to 13 (blocked, skipped, skipped).
- Timing: step 10 feedbackMs 516 / 580.
- Cause (inferred from source): controller-measured fact that the docked panel content never becomes a scroll container (dock group clips with overflow hidden). I did not read the dock code.
- Fix size: small. Rule: missing overflow behaviour inside one panel container, structure unchanged (if the fix has to live in the shared dock group, treat as big: a shared-shell change).
- Suggested change: make each docked panel body a scroll container; list the player's own character first with one labelled "Open my sheet" action; the list rows "Open sheet" / "Locate on scene" repeat per actor and could be one tappable row.

### O2 The 3D dice overlay stays on the stage, renders as a black shape, and blocks taps
- Profiles: both. Severity: Major. Dimension: rendered, flow.
- Observed: after the roll, a solid black polygon about 150 to 230 px wide covers the centre of the stage, hiding the player's token (portrait step 15: a yellow ring peeks out from behind it). It is still there, dimmed, in later steps. On the GM screen it persists through the combat steps, and in portrait it covered cell (3,7) so GM step 10 was blocked by `button.dice3d-dismiss`. The black fill has no visible faces or numerals (could be an emulated-WebGL artefact; unverified). No dismiss control is visible in the screenshots.
- Evidence: `P/player-a/15-send-roll.png` (step 15), `P/player-a/17-close-presented-note.png` (step 17); `L/player-a/15-send-roll.png`; `P/gm/07-open-combat-tracker.png` (step 7), `P/gm/10-select-hero-a.png` (step 10); `L/gm/14-select-foe.png` (step 14). run.json portrait gm step 10: `coveredBy: "button.dice3d-dismiss"`.
- Cause (inferred from source): not read (dice-3d module is outside the listed sources); controller measured that the overlay blocks taps.
- Fix size: small if the overlay becomes click-through and fades on its own; big if the dice rendering itself changes. Rule: overlay feedback state inside one component.
- Suggested change: auto-fade after the result settles, `pointer-events: none` outside the dismiss button, a visible dismiss control sized 44 px, and a lit/numbered die.

### O3 Chat message field is tiny in portrait
- Profiles: ipad-portrait. Severity: Major. Dimension: rendered, tablet.
- Observed: the composer row packs two selects ("Myself", "Roll mode"), a blue "@doc" button, "Send", and a message field only about 68 px wide. The typed text "/roll 1d20+2" wraps to two lines in the box, and the placeholder "Message #General" wraps too. In landscape the field is about 250 px wide and reads fine. As GM (extra "Reroll / Remove" buttons) the field shrinks to "Me / ssa".
- Evidence: `P/player-a/05-enter-world.png` (step 5), `P/player-a/14-type-roll.png` (step 14); `P/gm/07-open-combat-tracker.png` (step 7); compare `L/player-a/14-type-roll.png`.
- Cause (inferred from source): `Composer.svelte` lines 534 to 548 give the buttons and selects `flex: 0 0 auto` (select `max-width: 8em`) and the textarea `flex: 1 1 auto`, so it takes only what is left.
- Fix size: small. Rule: spacing and size inside one component.
- Suggested change: wrap the controls onto a second row below the field in narrow panels so the field gets the full panel width; move "@doc" and the two selects under it.

### O4 Chat composer jumps down after sending; chat panel clips its own header and composer
- Profiles: both. Severity: Major. Dimension: responsiveness, flow.
- Observed: before the roll the composer sits just under the tabs (y about 159); after sending it sits at y about 344 below the message card, a jump of about 185 px in one frame pair, and it keeps moving down as messages accumulate. In landscape step 17 the chat panel is squeezed to a strip where the Edit/Delete buttons are cut in half and the composer is gone from view. Controller measured: chat pushes its tab header and composer off the top after messages arrive.
- Evidence: `P/player-a/14-type-roll.png` (step 14) vs `P/player-a/15-send-roll.png` (step 15); `L/player-a/14-type-roll.png` vs `L/player-a/15-send-roll.png`; `L/player-a/17-open-combat-tracker.png` (step 17).
- Cause (inferred from source): the message list is above a composer in normal flow with no scrolling log; not confirmed in `Composer.svelte`.
- Fix size: big. Rule: moving controls inside a panel and changing its layout (pin composer at the bottom, scrolling log above).
- Suggested change: scrolling message log with the composer pinned at the panel bottom, newest message in view.

### O5 Map is half hidden under the docked panels; GM cannot reach the foe token
- Profiles: both. Severity: Major. Dimension: tablet, flow.
- Observed: the map grid keeps going underneath the chat panel, so only about 6 columns (portrait, to x 444) or 11 columns (landscape, to x 624) are visible. Run.json cell (15,7), where the foe stands, is "offscreen" in portrait and "covered by header" in landscape, so the GM could not add the foe; the combat started with two combatants. Dragging the token across the map would also have to happen in the visible half.
- Evidence: `P/player-a/07-select-own-token.png` (step 7); `L/gm/14-select-foe.png` (step 14); `P/gm/14-select-foe.png` (step 14); run.json portrait gm step 14, landscape gm step 14.
- Cause (inferred from source): not read; the stage canvas is full width under the dock.
- Fix size: big. Rule: changes the default panel arrangement.
- Suggested change: size the stage to the space beside the dock and fit the scene to it, or start tablet sessions with the dock collapsed and the chat as an overlay sheet.

### O6 Combat tracker: rows read "Unnamed" and nobody can tell whose turn it is
- Profiles: both. Severity: Major. Dimension: flow, rendered.
- Observed: every combatant row reads "Unnamed". The header reads "Round 1 Current turn" and then nothing (no name after "Current turn"); no row is highlighted. After one Advance it reads "Round 2" with still no highlighted row. For the player the rows are full-width blue bars with the initiative number floating to their right, so they look like buttons, and nothing marks the player's own row.
- Evidence: `L/player-a/17-open-combat-tracker.png` (step 17), `L/player-a/18-read-presented-note.png` (step 18); `L/gm/17-begin-combat.png`, `L/gm/18-advance-to-hero-a.png` (steps 17, 18).
- Cause (inferred from source): `CombatantRow.svelte:185` renders `row.name ?? ctx.t("combatTracker.unnamed")`; `model.ts:24` says the name is `null` for a redacted or unnamed document. A turn highlight exists (`class:turn={isTurn}`, `CombatantRow.svelte:178`) but no turn was set.
- Fix size: small for the label and highlight (text/colour in one component); the data side is in F1.
- Suggested change: show the token or actor name; show the current combatant's name in the header; give the player's own row a "You" tag; style rows as list items, not blue buttons.

### O7 Docked panels are short slabs that clip their content
- Profiles: ipad-landscape (clearest), ipad-portrait. Severity: Major. Dimension: rendered, tablet.
- Observed: with Chat, Actors and Combat open together, each panel gets about 130 to 250 px and is cut off mid-content: Actors ends at "Search actors", the Combat tracker ends after two rows, the GM's chat card is cut ("1d20" half visible). The second combatant row is not reachable on the GM screen once Notes opens.
- Evidence: `L/player-a/17-open-combat-tracker.png` (step 17); `L/gm/22-present-briefing.png` (step 22); `L/player-a/16-open-launcher.png` (step 16).
- Cause (inferred from source): controller measurement: dock group clips with overflow hidden.
- Fix size: big (default panel arrangement) together with O1.
- Suggested change: tabbed dock on tablets (one panel at a time), or scrolling panels with a minimum height.

### O8 Token selection takes about 1.5 s with no visible response
- Profiles: both (player). Severity: Major. Dimension: responsiveness.
- Observed: tapping the player's token (cell 3,7) took feedbackMs 1493 (portrait) and 1713 (landscape), floors 73 and 109. In the step 7 screenshots both tokens look identical (blue, white ring), with no selection ring or label; GM taps on tokens showed the olive ring and name (S5) and took 1270 to 1334 ms. By step 15 the token is olive.
- Evidence: `P/player-a/07-select-own-token.png` (step 7); `L/player-a/07-select-own-token.png` (step 7); `P/gm/12-select-hero-b.png` (step 12, GM comparison). Timing: run.json player-a step 7.
- Cause (inferred from source): not read.
- Fix size: small. Rule: missing feedback state (immediate local selection ring).
- Suggested change: show the ring at touch-down; if the wait can still pass 1 s, a small progress indicator.

### O9 Left tool strip clips its labels, and in landscape its bottom
- Profiles: both. Severity: Minor. Dimension: rendered, tablet.
- Observed: the 52 px strip cuts "Select / Move" and "Meas" at the edge; "Center on my token" is faint grey text that looks like a disabled label and wraps over four lines, clipped; "Cus" and "Send emote" are cut. In landscape the strip runs off the bottom (emote buttons end at the flame; the rest is unreachable). Several buttons are about 44 px tall.
- Evidence: `P/player-a/05-enter-world.png` (step 5); `L/player-a/05-enter-world.png` (step 5); `P/gm/07-open-combat-tracker.png` (GM strip, "Snap: cell cente").
- Cause (inferred from source): not read.
- Fix size: small. Rule: text, spacing and size inside one component.
- Suggested change: icons with accessible names plus a wider strip or a scrolling strip; use tooltips only as extras.

### O10 Presented note shows form fields, not a readable note
- Profiles: both. Severity: Minor. Dimension: rendered, flow.
- Observed: the window is titled "Sheet". The note title appears twice (heading "Mock Briefing" and an input labelled "Note"), the body sits in a box whose legend also says "Note" in small type, and a "Sort order" spinner with value 0 is shown to the player. The lower third of the window is empty.
- Evidence: `P/player-a/16-read-presented-note.png` (step 16); `L/player-a/18-read-presented-note.png` (step 18).
- Cause (inferred from source): `NoteSheet.svelte:319` renders `<h2>` with the name, `:367-368` a fieldset with legend `sheetNote.title`, `:392-393` the sort input.
- Fix size: small. Rule: text/labels/layout inside one component.
- Suggested change: window title = note title; show body as readable text at body size; hide Sort order for readers.

### O11 Combat tracker shows GM controls to the player
- Profiles: ipad-landscape. Severity: Minor. Dimension: flow.
- Observed: the player's tracker shows "Notation [1d20]" and a "Roll all" button next to the round line. Whether they work for a player is not tested.
- Evidence: `L/player-a/17-open-combat-tracker.png` (step 17).
- Cause (inferred from source): `CombatTrackerPanel.svelte:41` has a role check (`owner === selfId && role !== "gm"`) for part of the UI; not traced further.
- Fix size: small (hide or disable for non-GM).
- Suggested change: hide GM-only controls from players.

### O12 Composer and chat controls use a different font and an unclear tab state
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the two selects, the placeholder "Message #General" and typed text render in a serif default font about 11 px; the rest of the app is sans. The tabs "All / General / GM" are all the same bright blue; only "All" is bold, so the active tab is hard to see.
- Evidence: `P/player-a/14-type-roll.png` (step 14); `L/player-a/05-enter-world.png` (step 5).
- Cause (inferred from source): not read.
- Fix size: small (font inheritance, colour tokens).
- Suggested change: inherit the app font and size on form controls; give inactive tabs a muted fill.

### O13 Roll card: unlabeled "19" chip, always-on Edit and Delete
- Profiles: both. Severity: Minor. Dimension: rendered, tablet.
- Observed: under the total there is a bare "19" (or "3") chip with no label; the formula text is small grey monospace. Edit and Delete sit right below as two bright blue 44 px buttons about 4 px apart, with no separation between a safe and a destructive action. No confirmation or undo was exercised (unverified).
- Evidence: `P/player-a/15-send-roll.png` (step 15); `L/player-a/15-send-roll.png`.
- Fix size: small. Rule: labels, spacing, colour.
- Suggested change: label the chip as the die result, lighten Edit/Delete or move to an overflow, add spacing and confirm or undo on Delete.

### O14 Black stage with no loading state on entry
- Profiles: both. Severity: Minor. Dimension: responsiveness.
- Observed: on entering the world the stage is a black rectangle while chat and tools are already drawn; no spinner or message. enter-world took feedbackMs 888 / 755 (player) and 1028 / 1172 (GM).
- Evidence: `P/player-a/05-enter-world.png` (step 5); `L/player-a/05-enter-world.png`.
- Fix size: small. Rule: missing loading state.
- Suggested change: a "Loading scene" placeholder until the grid draws.

### O15 Present action changes access silently and gives the GM no confirmation
- Profiles: both (GM). Severity: Minor. Dimension: flow.
- Observed: between step 21 and 22 the "Default access" select changes from "No access" to "Can view" and the "Present to players" button only lightens; nothing says the note was presented. The window also clips its body: a "Note" label peeks out under the button.
- Evidence: `P/gm/21-open-briefing.png` (step 21) vs `P/gm/22-present-briefing.png` (step 22); `L/gm/22-present-briefing.png`.
- Cause (inferred from source): not read.
- Fix size: small. Rule: missing confirmation state.
- Suggested change: a visible "Presented to N players" message; say that presenting grants view access.

### O16 Top bar wraps and truncates; world shown as a raw id
- Profiles: ipad-portrait (GM wrap), both (id). Severity: Polish. Dimension: rendered.
- Observed: GM "Pause game" wraps onto two lines clipped at the top, "Also pause audio" overlaps the user avatars. The world name is "world 7e9d7cbc-829e-4c03-b14b-ede9a6e72fdb" (cut with an ellipsis on GM). The "U" avatars have no names.
- Evidence: `P/gm/07-open-combat-tracker.png` (step 7); `P/player-a/05-enter-world.png`.
- Fix size: small.
- Suggested change: show the world title, icon-only pause on narrow widths.

### O17 Small checkboxes and menu rows on touch
- Profiles: both. Severity: Minor. Dimension: tablet.
- Observed: GM checkboxes ("Ghost other levels", "Also pause audio", "Hide Group") are about 12 to 16 px; launcher rows are about 36 px tall. The primary buttons and tabs are 44 px or more.
- Evidence: `P/gm/13-add-hero-b.png` (step 13); `L/player-a/16-open-launcher.png` (step 16).
- Fix size: small. Rule: touch target size.
- Suggested change: 44 px rows and checkbox hit areas.

### O18 Presenting toast overlaps the top bar and outlives the note
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the toast covers the user avatars and the wrench button and is still present after the note is closed (step 17 portrait, step 19 landscape).
- Evidence: `P/player-a/17-close-presented-note.png` (step 17); `L/player-a/19-close-presented-note.png` (step 19). Timing: close feedbackMs 685 / 934.
- Fix size: small.
- Suggested change: place toasts below the top bar, give an "Open again" action, auto-dismiss.

### O19 Tap-to-open feedback of 0.4 to 0.9 s on menus and panels
- Profiles: both. Severity: Minor. Dimension: responsiveness.
- Observed: launcher, panel and note taps need 429 to 858 ms (floors 8 to 109 ms), close-note 685 / 934 ms. Not past 1 s, but well above the 0.1 s instant mark with no pressed state visible; emulation overhead is a possible cause (unverified).
- Evidence: run.json steps 9, 10, 16, 17 (player), 6, 7, 19 to 22 (GM); `P/player-a/09-open-launcher.png`.
- Fix size: small (pressed state).

## Functional bugs

- **F1 Combatants display as "Unnamed".** Profiles: both. Severity: Major. Steps: GM creates a combat, selects a token, taps "Add selected tokens"; the row reads "Unnamed" for the GM and the player. Observed: `L/gm/16-roll-initiative.png`, `L/player-a/17-open-combat-tracker.png`. Cause (inferred from source): `CombatantRow.svelte:185`; name is null (see O6). Controller notes that tokens placed through the app lack an owner field, which also affects the player's end-my-turn and the "See as" picker (not seen).
- **F2 The dice overlay blocks taps on tokens.** Profiles: ipad-portrait (blocked), landscape (overlay present). Steps: a player sends `/roll 1d20+2`; the GM taps cell (3,7). Observed: run.json portrait gm step 10 (`coveredBy: button.dice3d-dismiss`), `P/gm/10-select-hero-a.png`. See O2.

## Harness issues

- Portrait gm step 10 select-hero-a: the script tapped a cell while the dice overlay was still up; it should dismiss `button.dice3d-dismiss` first. The block itself is the UI problem in O2. Steps 11, 15 to 18 (portrait gm) skipped only because of this chain.
- Portrait and landscape gm step 14 select-foe: the script aimed at cell (15,7), which lies under the dock. UI cause in O5, but the script should pan or use the actor list instead.
- Landscape gm step 18 advance-to-hero-a: marked no-feedback because the script waited for "Mock Hero A" in the current row; rows read "Unnamed", and the screenshot shows the tracker went from Round 1 to Round 2 (`L/gm/17-begin-combat.png` vs `L/gm/18-advance-to-hero-a.png`). The tap worked; the check failed.
- Player step 8 drag-own-token (both profiles): skipped, "touch-drag not available on webkit". Tool limit, not a UI problem; token movement was never observed on a tablet.
- Player step 11 open-own-sheet (both): the script tried `button.open-sheet`, found offscreen. I could not tell from the screenshot whether it was the player's own actor (the visible list does not show the player's own actor). UI cause in O1.
- Player combat turn (see-my-turn, end-my-turn): not run in portrait (GM combat did not start), not confirmed in landscape. The "take a combat turn" part is unjudged.
- Portrait player-a folder holds stale files `16-open-launcher.png` to `19-close-presented-note.png` that run.json does not list; I ignored them. Landscape player-a has stale `16-read-presented-note.png` and `17-close-presented-note.png` likewise.

## UNREACHED

- Screenshots not opened: steps 1 to 4 (login) for all runs, portrait player step 6, 9, 13, 14-keyboard etc., `*-keyboard.png` files (none required: all `covered` false), GM steps 1 to 6, 9, 11, 15 to 20 on both profiles apart from those cited, `video.webm` (not viewable).
- Source not read: stage, sheet-actor, chat-card, dock/panel container, dice-3d. Only combat-tracker (CombatantRow, CombatTrackerPanel), NoteSheet and Composer were grepped.
- Roll from the actor sheet, the sheet window clipping (controller measurement only), token movement, end-my-turn, "See as".

## Open questions

- Is the player-facing "Roll all" meant to be visible? Does the dock group's clipping apply on desktop only by design?
- Was the black die a headless WebGL artefact? A real iPad run would say.

## Decisions

- Treated GM steps blocked by the dice overlay and the off-stage foe as UI problems (per controller), also noted under Harness issues.
- Counted portrait and landscape together when the same screen showed the same problem; listed profiles per item.
- Rated the unreachable own sheet Blocker because the sheet roll path cannot be finished.
- Rated O1 fix "small" with a caveat that a shared-dock fix may be big.
- Used feedbackMs minus floorMs as given; typing steps include typing time and were not judged as lag.
- Gave the dice overlay fix size as small/unverified because the dice module was not read.
