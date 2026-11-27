# Observations: player-character on ipad

Tablet results here come from emulated WebKit (Playwright touch emulation), not real iPads. Role: player-a only. Reviewed: both run.json files, step screenshots 01, 04-14 on portrait; 05-09, 11, 12, 14 and 08-keyboard on landscape. Steps 02/03 screenshots (login typing) and the landscape 10 and 13 screenshots were not opened (see Harness issues / unreached note at end). Video not watched.

## Run facts
- ipad-portrait (834x1194 screenshots): engine webkit, emulated true, outcome complete, floorMs 8.5. Notes: "scroll-sheet measured: .sheet-body clientHeight 1006, scrollHeight 1006; .sheet clientHeight 1006, scrollHeight 1006". Step 10 outcome blocked; every other step ok. layoutShift 0 on all steps. Keyboard estimate covered=false on steps 2, 3, 8 (step 8 field bottom 758.5 vs keyboard top 835.8: clear by 77 px).
- ipad-landscape (1194x834 screenshots): engine webkit, emulated true, outcome complete, floorMs 11.0. Same scroll-sheet note. Step 10 blocked; others ok. layoutShift 0 throughout. Keyboard estimate covered=true on step 8 (fieldBottom 578.5, keyboardTop 483.7); false on steps 2 and 3.
- feedbackMs (portrait / landscape): open-app 328/377, type-username 300/321, type-password 423/418, log-in 179/186, enter-world 610/640, open-launcher 157/139, open-actor-browser 220/162, search 337/327, open-sheet 286/259, scroll null/null, close-sheet 94/152, find-own-token 660/582, choose-select-tool 149/152, select-own-token 315/290. Floor is about 10 ms, so every wait is the app's own. None reaches 1 s.

## Strengths
- S1. The login card is compact, labeled, with a full-width primary button of about 42 px height; fields and button are clearly grouped. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/01-open-app.png (step 01).
- S2. The "Your worlds" list shows the role tag "(player)" beside the world name, so the player knows which seat they will take. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/04-log-in.png (step 04).
- S3. The Panels launcher menu names panels with icon plus text in rows about 36 px tall; "Actors" is easy to find. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/06-open-launcher.png (step 06); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/06-open-launcher.png (step 06).
- S4. Actor rows are large full-width tap targets (about 44 px tall) with plain verbs "Open sheet" and "Locate on scene". Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07).
- S5. Live search filters instantly to the two heroes and shows a visible focus ring and a clear (backspace) button in the field. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/08-search-own-actor.png (step 08). Timing: feedbackMs 337 portrait, 327 landscape.
- S6. The sheet opens as a window over the map without a layout shift (layoutShift 0), with a 44 px close button, and closing returns exactly to the previous screen. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/11-close-sheet.png (step 11). Timing: close 94 ms portrait.
- S7. Locate on scene frames the tokens with the grid in view; the select tool turns solid blue when active, which signals the mode. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/13-choose-select-tool.png (step 13).
- S8. No layout shift and no flicker across steps (layoutShift 0 on all 14 steps both profiles). Evidence: run.json layoutShift entries.

## Problems

### O1. Most of the actor sheet is unreachable on a tablet
- Profiles: ipad-portrait, ipad-landscape. Severity: Blocker (the player cannot read or edit most of their sheet). Dimension: flow / rendered.
- Observed: the sheet window is about 520 px tall and ends mid-field; the "Height (cells)" field is cut at the bottom edge. Nothing indicates more content below and no scroll is possible. The scroll step was recorded blocked, with .sheet-body clientHeight 1006 = scrollHeight 1006.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/10-scroll-sheet.png (step 10); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/09-open-own-sheet.png (step 09); run.json step 10 notes (both profiles).
- Cause (inferred from source): ActorSheet.svelte:217 sets .sheet height 100% with overflow:auto, but the controller's measurement says the 1,006 px body is clipped by the ~520 px window rather than scrolling.
- Fix size: small (make the window body a scroll container; keeps structure). Matched rule: a change inside one component. Counter-note: if the owning window must also be taller by default, that is a panel-layout change (big).
- Suggested change: make the window content scroll (overflow-y:auto with touch scrolling), and add a bottom fade or scroll hint. Verify on a real iPad, since this tool cannot scroll WebKit.

### O2. What the sheet shows is token configuration, not a character
- Profiles: both. Severity: Major. Dimension: flow.
- Observed: the opened sheet starts with Name, Display name, Faction, Shape, Width and Height (cells). For a player locating "their character" these are token set-up fields, and nothing character-like is visible in the first 520 px.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09).
- Fix size: big (reordering sheet content is a layout change across modules). Matched rule: moving controls between panels.
- Suggested change: put player-relevant content first, or label the sections ("Token settings"). Unverified: what follows below the fold.

### O3. Docked Actors panel clips its list with no scroll
- Profiles: both. Severity: Major. Dimension: flow / rendered.
- Observed: unfiltered list shows Mock Hero B, Mock Hero A, Mock Foe and the third row's "Locate on scene" touches the status bar (portrait); landscape cuts "Open sheet" of the second/third row at the panel edge, so rows beyond the first three are unreachable without searching. With Quick edit visible (step 14), landscape shows the first "Locate on scene" half cut.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/14-select-own-token.png (step 14).
- Cause (inferred from source and the controller's measurement): the dock group clips with overflow hidden and the panel content is not a scroll container.
- Fix size: small. Suggested change: make the actor list its own scroll area.

### O4. Search is the only way past the clipped list, and it is not offered as the way
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: the player must know to type in the field; there is no result count, no "no more results" indicator. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07).
- Fix size: small. Suggested change: show a count ("2 of 3 actors") and scroll the list.

### O5. Actor rows give no ownership marker
- Profiles: both. Severity: Major. Dimension: flow.
- Observed: "Mock Hero A" and "Mock Hero B" are listed identically with identical Open sheet / Locate buttons; the player cannot tell which is theirs, and the search had to be seeded with a name. A non-owned hero (and a foe) is also listed for a player.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/08-search-own-actor.png (step 08).
- Cause (inferred from source, per controller): ownership data is not placed by the app on tokens. Unverified for actors.
- Fix size: small (a text badge "You" / "Yours" on a row, plus sorting). Matched rule: text and labels.

### O6. Each actor row is three stacked full-width bars
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: name, Open sheet and Locate on scene look like the same kind of button; the name row has the same chrome as the buttons, so hierarchy is weak and 3 rows per actor consume 136 px, which is why O3 bites. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/08-search-own-actor.png (step 08).
- Fix size: small (placing the two actions on one row is within the component).

### O7. The map is black until the player locates their token, with no empty/loading state
- Profiles: both. Severity: Major. Dimension: flow / responsiveness.
- Observed: from entering the world (step 05) through closing the sheet (step 11) the stage area is solid black with no message; the grid and tokens appear only at step 12 after "Locate on scene".
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/11-close-sheet.png (step 11); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/11-close-sheet.png (step 11). Timing: step 05 feedbackMs 610 portrait / 640 landscape.
- Cause (unverified): the camera starts off the scene, or the scene is still loading. Cannot tell which from the screenshots.
- Fix size: small if it is a missing state (loading/empty message); big if the default camera must change.
- Suggested change: show a "Loading scene" or "Nothing in view - tap Center on my token" message.

### O8. The "Center on my token" tool is dimmed with no explanation and its label is clipped
- Profiles: both. Severity: Minor. Dimension: tablet / rendered.
- Observed: in the left rail the item reads "Cente / on / my / token", greyed, unlike its neighbours. The labels "Select / Move" and "Meas" are cut at the rail edge. It is unclear whether it is disabled or just a label.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/13-choose-select-tool.png (step 13); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/12-find-own-token.png (step 12).
- Cause (inferred from source): the locale string is "Center on my tokens" (en.ts:537) and per the controller owner-less tokens leave it unenabled. Unverified.
- Fix size: small (width, wrapping, disabled reason).

### O9. The tool rail is clipped on landscape and wastes width on both
- Profiles: ipad-landscape (clipped), both (narrow). Severity: Minor. Dimension: tablet / rendered.
- Observed: at 834 px tall the rail ends at the fire emoji; the remaining emotes and "Custom" and "Send emote" are cut off with no scroll (landscape); in portrait they fit but "Cus" and "Send emote" are truncated at the rail's 48 px width.
- Evidence: docs/ux-audit/media/before/player-character/ipad-landscape/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/05-enter-world.png (step 05).
- Fix size: small (scroll container or wrap).

### O10. Selecting the token gives no visible selection on the map
- Profiles: both. Severity: Major. Dimension: flow / rendered.
- Observed: step 14 tap on the centre of the canvas changes the Actors panel (a "Quick edit" block appears) but the two blue tokens look identical to step 13; no ring or outline marks the selection, and the tokens are unlabeled so the player cannot tell which is theirs. The Quick edit block also pushes the list down about 150 px.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/14-select-own-token.png (step 14); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/13-choose-select-tool.png (step 13); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/14-select-own-token.png (step 14). Timing: feedbackMs 315 / 290.
- Fix size: small if selection styling is missing in the token view (colour/outline); unverified.
- Suggested change: highlight the selection, label tokens with names.

### O11. Locate on scene feedback is the slowest step and has no progress or marker
- Profiles: both. Severity: Minor. Dimension: responsiveness.
- Observed: feedbackMs 660 (portrait) and 582 (landscape), versus 0.1 s expected; below 1 s so no progress bar is required, but the Locate button gives no pressed state and the located token gets no highlight or pulse.
- Evidence: run.json step 12 feedbackMs; docs/ux-audit/media/before/player-character/ipad-portrait/player-a/12-find-own-token.png (step 12).
- Fix size: small. Enter-world (610/640 ms) is similar, with no loading state in the 04 to 05 transition, noted under O7.

### O12. Native selects and chat input render in a serif font
- Profiles: both. Severity: Polish. Dimension: rendered (consistency).
- Observed: "Myself", "Roll mode", the "Message #General" placeholder, and the sheet "Faction"/"Shape" selects use a serif face while all other controls are sans-serif; the chat input is only about 68 px wide in portrait and the placeholder wraps to two lines.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09).
- Fix size: small (inherit font, flex sizing).

### O13. Chat composer remains the top panel and squeezes the actors panel
- Profiles: both. Severity: Minor. Dimension: rendered / flow.
- Observed: chat takes the upper half and is empty; Actors gets the lower half, which is why the list clips. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/ipad-landscape/player-a/07-open-actor-browser.png (step 07).
- Fix size: big (default panel arrangement).

### O14. Small checkbox for "Keep selected after placing"
- Profiles: ipad-portrait. Severity: Minor. Dimension: tablet.
- Observed: a roughly 12 px checkbox appears in the player's panel after search; a placement setting that a player probably cannot use. The label is tappable only if wired with a label (unverified).
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/08-search-own-actor.png (step 08).
- Cause (inferred): actors.keepAfterPlace string exists (en.ts:283). Fix size: small (target size) or big (hide by role; behaviour).

### O15. Keyboard estimate covers the search field on landscape
- Profiles: ipad-landscape. Severity: Minor. Dimension: tablet.
- Observed: run.json step 8 keyboard.covered true, fieldBottom 578.5 against keyboardTop 483.7 (an estimate, not a real keyboard); the landscape 08-keyboard screenshot shows the field and results dimmed behind the overlay. On portrait the field is clear.
- Evidence: docs/ux-audit/media/before/player-character/ipad-landscape/player-a/08-search-own-actor-keyboard.png (step 08); run.json step 8 keyboard.
- Fix size: small (scroll the focused field into view). Needs a real device to confirm.

### O16. Sheet window has an empty title strip, no visible drag handle, overlaps the panels
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: a blank bar above the "Sheet" tab; a "1" and chevron at right with no label; window sits across both chat and the actors list, hiding the list the player came from.
- Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09).
- Fix size: small.

## Functional bugs
None observed. Both runs completed. Whether Center on my token being dimmed is a bug is unverified (see O8).

## Harness issues
- Step 10 (scroll-sheet), both profiles: recorded blocked from the measurement; the screenshot shows a UI cause (O1), so it is a problem, not a harness fault.
- Step 14 (select-own-token), both profiles: the tap targets the canvas centre "where the located token stands", but the screenshots show the two tokens not at the centre; the located token may not have been hit. No screenshot proves the hit, so the script's aim is uncertain.
- Steps 2, 3 on both profiles: not reviewed (screenshots not opened); run.json shows no covering.
- iPad swipe/scroll is a tool limit, not a UI problem; I did not count it separately.

## Unreached
Screenshots ipad-portrait 02, 03 and keyboards 02, 03, 08; ipad-landscape 01 to 04, 10, 13 and keyboards 02, 03; both video.webm files.

## Decisions
- O1 rated Blocker because the sheet content is unreachable, though the run completed.
- Combined portrait and landscape findings when screenshots were the same.
- Treated missing ownership marking as inferred-only.
