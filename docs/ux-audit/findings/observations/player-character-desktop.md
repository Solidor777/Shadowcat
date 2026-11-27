# Observations: player-character on desktop

Flow reviewed: a player logs in, opens the Actors panel, searches for their actor, opens the sheet, scrolls it, closes it, locates and selects their token. Profiles: desktop-1920 and desktop-1366 (role player-a). Screenshot paths are relative to C:\Dev\Shadowcat\. Skills applied: ui-core:ux-foundation, web-ui:web-ux-design, ui-core:ui-design-craft.

## Run facts

| Profile | Engine | Emulated | Outcome | floorMs | Notes (run.json) |
|---|---|---|---|---|---|
| desktop-1920 | chromium | no | complete | 4.14 | Step 10 scroll-sheet blocked: "the sheet body does not scroll: .sheet-body clientHeight 985, scrollHeight 985; .sheet clientHeight 985, scrollHeight 985" |
| desktop-1366 | chromium | no | complete | 5.58 | Same step 10 note, identical numbers (985/985) |

Timing (feedbackMs, minus the floor, both profiles; every step is under 1 s so no progress indicator is required by the 1 s rule): open-app 177 / 200 (layoutShift 0.033 / 0.046, under 0.1); enter-world 358 / 518; locate-on-scene (step 12) 420 / 412; select-own-token (step 14) 220 / 222; all other steps 28 to 118 ms. All other steps report layoutShift 0, scrolled false, coveredBy null. Steps 1-9 and 11-14 are outcome ok; step 10 is blocked. Keyboard estimates are null on desktop. Video: video.webm exists per profile (step 14 at video.webm @ 00:02.6 on 1920, @ 00:02.5 on 1366); I could not watch it.

Step count from the world view to an open sheet: 4 (Panels menu, Actors, type in search, Open sheet); to a selected own token: 3 more (Locate on scene, Select tool, click the token).

## Strengths

- S1. The Actors panel has a live-filter search field with a clear (x) button and a visible focus ring; typing "Hero" narrowed the list at once (67 ms, 64 ms feedback). Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/08-search-own-actor.png (step 08); docs/ux-audit/media/before/player-character/desktop-1366/player-a/08-search-own-actor.png (step 08); run.json step 8 feedbackMs 67 / 64.
- S2. The Panels launcher lists every panel with an icon and a text label, so a first-time player can find Actors without prior knowledge. Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06).
- S3. Interaction feedback is fast: every tap step is 28 to 118 ms over a floor of about 5 ms, and the slowest (locate on scene, 420 / 412 ms) is a camera pan, which reads as motion rather than lag. Evidence: run.json steps 6-9, 11-14 on both profiles.
- S4. Locate on scene brings the token into the centre of the viewport and the canvas hands the map a clearly lighter ground tint, so the player lands in a usable view. Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/desktop-1366/player-a/12-find-own-token.png (step 12).
- S5. The sheet opens as a floating window over the map without hiding the chat or the Actors list, so the player keeps context; the title (Mock Hero A) is large and clear, and the form fields have visible labels and 40+ px height. Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09).
- S6. Responsive behaviour is stable from 1920 to 1366: the layout keeps the same structure, no horizontal overflow, and the log-in and worlds screens cause very small layout shift (0.033 / 0.046). Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/01-open-app.png, docs/ux-audit/media/before/player-character/desktop-1366/player-a/05-enter-world.png; run.json step 1 layoutShift.
- S7. Choosing the Select tool gives clear state: the button turns solid blue. Selecting the token gives a visible hue change and a yellow ring. Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/13-choose-select-tool.png (step 13), docs/ux-audit/media/before/player-character/desktop-1920/player-a/14-select-own-token.png (step 14).

## Problems

### O1. The actor sheet window clips its form and the body does not scroll
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered (and flow).
- Observed: the sheet window is about 420 x 520 px. The form is cut off mid-field at "Height (cells)" (the input at the bottom edge is half visible). Fields below it, and any save control, are not reachable. The step 10 "scroll" does nothing; the screenshots of steps 9 and 10 are identical. The window shows no scrollbar, no fade and no resize handle.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09), docs/ux-audit/media/before/player-character/desktop-1920/player-a/10-scroll-sheet.png (step 10); docs/ux-audit/media/before/player-character/desktop-1366/player-a/09-open-own-sheet.png, docs/ux-audit/media/before/player-character/desktop-1366/player-a/10-scroll-sheet.png (steps 09, 10); run.json step 10 outcome blocked, note "sheet body does not scroll ... clientHeight 985, scrollHeight 985" (both profiles).
- Timing: none (step 10 has feedbackMs null).
- Cause (inferred from source and controller measurement): the floating window is about 520 px and clips a body of about 1,000 px that does not become a scroll container. I did not open the sheet source.
- Fix size: small. Rule: inside one component, keeps structure (overflow and sizing).
- Suggested change: make the sheet body the scroll container (overflow-y auto), keep the header fixed, and show a scrollbar; also allow resizing or a taller default on 1920.

### O2. The docked Actors panel clips its list and cannot scroll
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered / flow.
- Observed: the Actors panel opens in the lower half of the right dock. At 1920 the list ends with a row cut at the bottom edge ("Open sheet" of the third actor) and the "Keep selected after placing" checkbox sits at the bottom with no room. At 1366 only about two actors fit: "Mock Hero B" is the last visible row and the next row is cut off; the player cannot reach the third actor or anything below. There is no scrollbar.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/desktop-1366/player-a/14-select-own-token.png (step 14, where Quick edit pushes more rows off).
- Cause (inferred from source and controller probe): the dock group clips with overflow hidden and the panel content never becomes a scroll container (wheel changed no scrollTop at 1920 or 1366).
- Fix size: small. Rule: one component, overflow behaviour (the dock group wrapper is shared, so the fix touches every docked panel but changes no structure).
- Suggested change: give the panel content min-height 0 and overflow-y auto so the list scrolls inside the dock.

### O3. A player cannot tell which actor is theirs
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: flow.
- Observed: the list shows Mock Hero A, Mock Hero B and Mock Foe with the same plain rows. Nothing marks which character belongs to the player (no "yours" badge, no sort-to-top, no filter for my characters). The player finds their own actor only by already knowing the name.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07).
- Cause (inferred from source): the row markup in ActorsPanel.svelte (lines 540-565) renders name, Open sheet and Locate on scene with no ownership indicator for non-GM roles. The controller notes that tokens and actors placed through the app may not get an owner field, so a badge could show nothing in this data.
- Fix size: small for a text badge or sort order (labels and ordering inside one component); depends on the owner field being set. Rule: text and labels.
- Suggested change: show "(you)" or a badge on owned actors, sort owned actors first, and consider an "Only mine" toggle. See open question 1 on whether the player should see other players' actors and the foe at all.

### O4. The player's token cannot be told from the others after Locate on scene
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: flow / rendered.
- Observed: after step 12 the map shows two identical blue discs, with no name label and no own-token highlight; the pan arrives with no pulse or ring. Step 14 clicks the disc at the canvas centre. The selected token turns olive with a thin yellow ring, which is the only sign of selection and is easy to miss against the beige ground.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/desktop-1920/player-a/14-select-own-token.png (step 14); docs/ux-audit/media/before/player-character/desktop-1366/player-a/12-find-own-token.png (step 12); docs/ux-audit/media/before/player-character/desktop-1366/player-a/14-select-own-token.png (step 14).
- Timing: step 12 feedbackMs 420 (1920) / 412 (1366); no visible confirmation after the pan ends.
- Fix size: small for a short highlight or ring when Locate lands (feedback state); big for persistent name labels or an ownership ring on all tokens (a new visual convention). Rule: missing feedback state (small).
- Suggested change: pulse the located token, and show the actor name label on hover and on select.

### O5. Left toolbar labels are truncated and the "Center on my tokens" control looks disabled
- Profiles: desktop-1920, desktop-1366. Severity: Major. Dimension: rendered.
- Observed: the tool column is about 48 px wide. "Select / Move" breaks onto three lines and its edge letters are clipped ("Select", "Move" touch the border); "Meas" is cut; "Center on my tokens" renders as "Cente / on / my / token" in dim grey and reads as disabled; "Cus" and "Send emote" are clipped. At 1366 the column is cut at the bottom edge with more emote buttons below the fold and no scroll. This is the control that answers "find my token", but the player cannot read it.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-character/desktop-1366/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-character/desktop-1366/player-a/13-choose-select-tool.png (step 13).
- Cause (inferred from source): en.ts line 537 defines "Center on my tokens" as a text label; the column width does not fit text labels. I did not open the toolbar component.
- Fix size: small. Rule: text, size and contrast with existing tokens (use icons with tooltips, widen the column, raise the label colour).
- Suggested change: icon plus tooltip for tools, readable contrast on the pan-to-my-tokens control, and let the column scroll at 1366.

### O6. Each actor takes three stacked full-width rows with look-alike buttons
- Profiles: desktop-1920, desktop-1366. Severity: Minor. Dimension: rendered / flow.
- Observed: for each actor the name, "Open sheet" and "Locate on scene" are three identical full-width 44 px rows, so the name (a button that selects the actor) cannot be told from the two actions. An actor costs about 136 px, so a 1366 viewport shows about 2 actors. The action labels repeat without the actor name.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07).
- Cause (inferred from source): ActorsPanel.svelte lines 545-565 put three buttons in each li; .open-sheet and .locate-on-scene share one style (lines 776-785).
- Fix size: small if the three controls go side by side in one row inside the same component. Rule: spacing and size, no new component.
- Suggested change: name as a heading, then two compact buttons in a row, with aria-labels that include the actor name.

### O7. Selecting a token pushes the actor list down by about 100 px
- Profiles: desktop-1920, desktop-1366. Severity: Minor. Dimension: rendered / responsiveness.
- Observed: between step 13 and step 14 a "Quick edit" block appears above the list, moving "Hero", "Mock Hero A" and their buttons down; at 1366 the Open sheet and Locate buttons for Mock Hero A drop to the clipped region. run.json reports layoutShift 0 for step 14, so this shift is visible only in the screenshots (the metric is Chromium-only and may not count it).
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/13-choose-select-tool.png vs docs/ux-audit/media/before/player-character/desktop-1920/player-a/14-select-own-token.png (steps 13, 14); docs/ux-audit/media/before/player-character/desktop-1366/player-a/13-choose-select-tool.png vs docs/ux-audit/media/before/player-character/desktop-1366/player-a/14-select-own-token.png (steps 13, 14); run.json step 14 layoutShift 0.
- Fix size: small. Rule: reserve space or move the block below the list.
- Suggested change: put Quick edit below the list or in a reserved region so rows do not move under the pointer.

### O8. No direct "My character" route; the sheet is reached only via the Actors list
- Profiles: desktop-1920, desktop-1366. Severity: Minor. Dimension: flow.
- Observed: the Panels menu lists Chat, Actors, Combat, Factions, Notes, Tables, FX, Conditions, Audio, Settings; there is no Sheet or Character entry. The Actors panel is not open on entering the world (only Chat). The player needs Panels, Actors, search, then Open sheet. Nothing on the map or in the status bar says "your character is X".
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06); docs/ux-audit/media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05); run.json steps 6-9.
- Fix size: big (a new entry point, adds or removes steps). Rule: adding or removing flow steps.
- Suggested change: a "My character" button, or open the sheet on a double click of the player's own token.

### O9. The sheet window mixes token set-up fields and an unlabeled window frame
- Profiles: desktop-1920, desktop-1366. Severity: Minor. Dimension: flow / rendered.
- Observed: the window shows an empty 22 px title strip above a tab labelled "Sheet", then a heading "Mock Hero A" and a close (x) inside the content, not on the frame. The first fields are Name, Display name, Faction, Shape, Width (cells), Height (cells): these read as token set-up, not as a character sheet. The tab says "Sheet" rather than the actor's name.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09); docs/ux-audit/media/before/player-character/desktop-1366/player-a/09-open-own-sheet.png (step 09).
- Fix size: small for the title strip, tab text and close position; the field set itself is a question for the owner (open question 2).
- Suggested change: use the actor name as the tab title, put the close in the frame, and remove the empty strip.

### O10. Condition buttons in Quick edit are emoji-only
- Profiles: desktop-1920, desktop-1366. Severity: Polish. Dimension: rendered / flow.
- Observed: nine emoji buttons under "Toggle a condition on the selected token(s)." have no visible text, and several icons (a snail, a lightning bolt, a ghost) are ambiguous. I could not see whether tooltips exist.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/14-select-own-token.png (step 14); docs/ux-audit/media/before/player-character/desktop-1366/player-a/14-select-own-token.png (step 14).
- Fix size: small. Rule: labels / tooltips.
- Suggested change: add visible tooltips and accessible names; show the active state.

### O11. FX and Conditions share one icon in the Panels menu
- Profiles: desktop-1920, desktop-1366. Severity: Polish. Dimension: rendered.
- Observed: both rows use the same sparkle icon, so the two cannot be told apart by icon.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06).
- Fix size: small. Rule: icon choice, no structure change.

### O12. The top bar shows a raw world UUID instead of the world name
- Profiles: desktop-1920, desktop-1366. Severity: Polish. Dimension: rendered / flow.
- Observed: the header reads "world a80b9e1b-8ddf-408f-bda9-bbb70b9c8373" while the worlds list named it "Synthetic Test World".
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05) vs docs/ux-audit/media/before/player-character/desktop-1920/player-a/04-log-in.png (step 04); docs/ux-audit/media/before/player-character/desktop-1366/player-a/05-enter-world.png (step 05).
- Fix size: small. Rule: text and labels.
- Suggested change: show the world name, with the id as a tooltip.

### O13. The Chat panel fills half the dock with nothing in it and has no empty state
- Profiles: desktop-1920, desktop-1366. Severity: Polish. Dimension: rendered.
- Observed: an empty chat takes the full upper half of the right dock (about 500 px at 1920, 345 px at 1366) with no "no messages yet" hint, which squeezes Actors into the remainder (see O2). The composer placeholder "Message #General" is small monospace, unlike other text.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07); docs/ux-audit/media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07).
- Fix size: small for an empty-state line and font; changing the default panel arrangement would be big.

### O14. Actor order differs between runs
- Profiles: desktop-1920. Severity: Polish. Dimension: rendered.
- Observed: at 1920 the unfiltered list starts with Mock Hero B, then Mock Hero A; at 1366 it starts with Mock Hero A. After filtering at 1920 the order flips to A then B.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07) vs docs/ux-audit/media/before/player-character/desktop-1920/player-a/08-search-own-actor.png (step 08); docs/ux-audit/media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07).
- Fix size: small. Rule: ordering. Suggested change: sort by name by default.

### O15. Log-in and worlds screens: top-heavy layout and equal-weight primary buttons
- Profiles: desktop-1920 (also seen at 1366 in the same structure). Severity: Polish. Dimension: rendered.
- Observed: the log-in card sits at the top with about 650 px of empty space below. On "Your worlds" the world row has no button styling or chevron, while "Create world" and "Join with an invite code" are filled blue and outweigh the one thing a player came for. The world row also carries the "(player)" role in small grey text.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/01-open-app.png (step 01); docs/ux-audit/media/before/player-character/desktop-1920/player-a/04-log-in.png (step 04).
- Fix size: small. Rule: spacing and emphasis inside one screen.

### O16. Native select boxes clash with the styled inputs
- Profiles: desktop-1920, desktop-1366. Severity: Polish. Dimension: rendered.
- Observed: in the sheet, Faction and Shape are default-looking selects about 18 px high next to 42 px inputs; in chat, "Myself" and "Roll mode" are the same default style. Control heights and radii differ inside one window.
- Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09); docs/ux-audit/media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05).
- Fix size: small. Rule: size and colour with existing theme tokens.

## Functional bugs

None confirmed from the screenshots. The clipped, non-scrolling sheet and dock panels are reported as UI problems (O1, O2), as the controller directed. Possible functional issues that I could not confirm from the evidence are listed in the open questions.

## Harness issues

- Step 10 (scroll-sheet), both profiles: blocked because the UI does not scroll (UI cause, see O1). Not a script aim error. The flow still reports outcome complete.
- Step 12 (find-own-token), both profiles: the script uses the row button "Locate on scene" and never uses the toolbar "Center on my tokens" control, so that control (O5) is not exercised.
- Step 14 (select-own-token), both profiles: the script clicks the canvas centre and assumes the located token is there; with two identical tokens the run cannot verify that the selected token is the player's own.
- Step 8 (search-own-actor): the typed "Hero" matches both Mock Hero A and Mock Hero B; the row is chosen by script, not by ownership, so the run hides O3.
- The script never closes the Quick edit or checks the Keep-selected checkbox; no issue.
- Not applicable: tablet profiles are outside this dispatch.

## UNREACHED

- video.webm for both profiles (cannot watch video).
- Screenshots 02, 03 (typed username and password) on both profiles; steps 02-03 were not opened (run.json shows 60-72 ms, ok, layoutShift 0).
- The sheet-actor and stage source (only ActorsPanel.svelte lines 535-580 and 760-800 and the locale file were read).
- Tablet profiles (out of this dispatch).

## Open questions

1. Should a player see Mock Hero B (another player's) and Mock Foe in Actors, with Open sheet buttons? I could not tell if this is a permissions leak (possible functional bug) or intended.
2. Is the sheet's field set (Faction, Shape, Width, Height) what a player should edit? Is anything below "Height (cells)" meant to be reachable?
3. Is "Center on my tokens" meant to look disabled when no owned token exists (owner field may be missing on app-placed tokens)?

## Decisions

- Counted layout and the toolbar problems as Major since they block reading the controls the flow needs (find my token, read the sheet).
- Treated O1 and O2 as small fixes because they only add a scroll container, even though the dock wrapper is shared.
- Left the clipped sheet and panels under Problems, not Functional bugs, per the controller's note.
- Did not open the 02 and 03 screenshots or the video, since run.json shows no anomaly there.
- Did not judge focus visibility beyond the search field, because desktop screenshots do not show focus after the sheet opens.
