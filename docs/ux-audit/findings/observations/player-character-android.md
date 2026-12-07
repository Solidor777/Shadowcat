# Observations: player-character on android

Tablet results are from Playwright Chromium touch emulation (run.json: browserName chromium, emulated true), not a real device. Viewport in the screenshots is 1024x640. The keyboard figure is an estimate, not a real on-screen keyboard.

## Run facts
- android-tablet / player-a: engine chromium (emulated), outcome complete, floorMs 6.3, 14 steps, video.webm present. (docs/ux-audit/media/before/player-character/android-tablet/player-a/run.json)
- Notes in run.json: "scroll-sheet measured: .sheet-body clientHeight 989, scrollHeight 989; .sheet clientHeight 989, scrollHeight 989". Step 10 outcome blocked (offscreen: sheet body does not scroll). All other steps ok.
- feedbackMs: open-app 226 (layoutShift 0.061), type-username 67, type-password 56, log-in 137, enter-world 382, open-launcher 63, open-actor-browser 44, search-own-actor 56, open-own-sheet 67, close-sheet 38, find-own-token 423, choose-select-tool 36, select-own-token 184. Minus the 6.3 ms floor, every step is under 0.5 s. No step passes 1 s.
- Keyboard estimate: step 8 covered true (fieldBottom 481.5, keyboardTop 371.2). Steps 2 and 3 not covered.
- Only one role folder (player-a) exists under android-tablet.

## Strengths
- S1. Fast, consistent feedback: every step answers within 0.5 s of a 6 ms floor, so no progress indicator is needed anywhere in this flow. Evidence: run.json timing entries for steps 1-14 (max 423 ms at step 12, 382 ms at step 5).
- S2. Login is clean: one centered card, labelled fields above inputs, a full-width primary button of about 42 px, and a clear blue focus ring on the active field. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/01-open-app.png (step 01), docs/ux-audit/media/before/player-character/android-tablet/player-a/02-type-username.png (step 02).
- S3. The keyboard estimate does not cover the login fields. Evidence: run.json step 2 and 3 keyboard.covered false.
- S4. The Panels launcher is discoverable: labelled "Panels" with a hamburger, and the menu lists every panel with an icon plus a word. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/06-open-launcher.png (step 06).
- S5. Tap feedback is visible. The "Open sheet" row flashes a cyan highlight, the Select / Move tool turns solid blue when active, and a selected token gets a yellow ring. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09), docs/ux-audit/media/before/player-character/android-tablet/player-a/13-choose-select-tool.png (step 13), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14).
- S6. Sheet close control is a 44 px square with a clear "x", and closing it restores the panels exactly as they were. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09); docs/ux-audit/media/before/player-character/android-tablet/player-a/11-close-sheet.png (step 11). Source ActorSheet.svelte:219 sets min 44x44 (inferred from source).
- S7. The actor search keeps its text and shows a clear "x" while filled, and the filter persists after the sheet closes. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/08-search-own-actor.png (step 08), docs/ux-audit/media/before/player-character/android-tablet/player-a/11-close-sheet.png (step 11).
- S8. Selecting a token gives contextual follow-up: a "Quick edit" strip of condition buttons appears with a one-line explanation. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14).
- S9. The scene appears with a clear grid and strongly contrasting tokens once located. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/12-find-own-token.png (step 12).

## Problems

### O1. Actor sheet window runs off the bottom of the viewport and cannot be scrolled
- Profiles: android-tablet
- Severity: Major
- Dimension: flow (tablet)
- Observed: The sheet floats at y 117 and is cut by the 640 px viewport after the "Height (cells)" label. The rest of the form cannot be reached, and the field after Height is half visible. The scroll-sheet step could not move it.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09), docs/ux-audit/media/before/player-character/android-tablet/player-a/10-scroll-sheet.png (step 10, outcome blocked)
- Timing: n/a
- Cause (inferred from source): ActorSheet.svelte:217 gives .sheet height 100% and overflow auto, but run.json says clientHeight equals scrollHeight at 989, so the window is sized to the content (about 989 px) rather than the viewport. The controller's measured fact is that the floating window clips a body that does not scroll.
- Fix size: small if the window is capped to the viewport so the existing overflow auto engages (size inside one component). Rule matched: size / missing scroll state. If it needs a window-manager change, big.
- Suggested change: cap the sheet window height to the visible area, minus the status bar, so the body scrolls. Show a visible scroll cue.

### O2. Docked Actors panel clips its list and has no scrolling
- Profiles: android-tablet
- Severity: Major
- Dimension: flow, rendered
- Observed: The Actors panel is a short strip under Chat. Only the heading, the search box, "Mock Hero A", "Open sheet" and a half-cut "Locate on scene" fit. After selecting a token (step 14) a "Quick edit" block is inserted above the list and pushes the actor rows below the edge, with "Hero" cut in half at the bottom.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/07-open-actor-browser.png (step 07), docs/ux-audit/media/before/player-character/android-tablet/player-a/08-search-own-actor.png (step 08), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14)
- Timing: n/a
- Cause (inferred from source): controller measurement that docked panels clip with overflow hidden and the content never becomes a scroll container. Not verified by me in source.
- Fix size: small to make the panel body scroll (one component); big if the default dock arrangement changes (e.g. Chat and Actors sharing the right column).
- Suggested change: make the panel body scrollable, and give the actor list a minimum visible height.

### O3. "Open sheet" and "Locate on scene" look like list items, not actions on "Mock Hero A"
- Profiles: android-tablet
- Severity: Major
- Dimension: flow
- Observed: The actor name and its two actions are three same-styled full-width rows stacked with equal weight. Nothing links the two actions to the actor above, and a list with several actors would read as a run of unrelated rows. The label "Locate on scene" is also cut at the panel edge in all shots.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/08-search-own-actor.png (step 08), docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09)
- Cause (inferred from source): ActorsPanel.svelte:553 and :560 render both as separate buttons with the same style (lines 776-787).
- Fix size: small (spacing, indentation, a shared card or row border inside the same panel). Rule matched: spacing and hierarchy.
- Suggested change: group the actor name and its two buttons in one bordered card, with the actions side by side and smaller than the name.

### O4. Keyboard estimate covers the actor search field
- Profiles: android-tablet
- Severity: Major
- Dimension: tablet
- Observed: The estimated keyboard top is at 371 px and the search field bottom at 481.5 px, so the field and its results sit under the keyboard. The shot with the overlay shows the dim region starting above the field. This is an estimate, not a real keyboard.
- Evidence: run.json step 8 keyboard {covered true, fieldBottom 481.5, keyboardTop 371.2}; docs/ux-audit/media/before/player-character/android-tablet/player-a/08-search-own-actor-keyboard.png (step 08)
- Cause (inferred from source): the Actors panel docks in the lower half of the right column.
- Fix size: big if the panel moves; small if the field scrolls into view on focus only. Pick big because the panel arrangement is the cause.
- Suggested change: scroll or lift the search field above the keyboard on focus, or dock Actors at the top on tablets.

### O5. "Center on my token" looks disabled, wraps to four lines and has no explanation
- Profiles: android-tablet
- Severity: Major
- Dimension: flow
- Observed: The toolbar button for the player's own token is greyed, wraps as "Cente / on / my / token" with the first word clipped, and stays greyed even after the token is located and selected. A player who looks for their token would tap it and nothing says why it is inactive. The flow only works through the Actors panel instead.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14)
- Cause (inferred from source): the controller's note that tokens placed through the app get no owner field, so the "mine" lookup is empty. I did not confirm the disabled state in source (a grep for it in stage found nothing).
- Fix size: small for the label, disabled reason and width; the owner assignment is a functional bug (see below).
- Suggested change: widen the button or use an icon with a tooltip or long-press label, and show a short "no token assigned to you" reason when inactive.

### O6. Tool palette is only 48 px wide, so its labels are cut off
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: "Select / Move" reads "Selec / Move", "Measure" reads "Meas", and "Ping" and "FX" fit only because they are short. The emote buttons below are bare faces with no labels, 32 px wide. The column continues past the bottom edge at y 608 with no visible way to see the rest.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/android-tablet/player-a/13-choose-select-tool.png (step 13)
- Cause (inferred from source): fixed-width toolbar. Not read.
- Fix size: small (width, text size, icons or tooltips, target size).
- Suggested change: widen the rail to about 64 px or switch to icons with labels beneath, and make every target at least 44 px.

### O7. Right dock jumps 48 px upward while the sheet opens
- Profiles: android-tablet
- Severity: Polish
- Dimension: responsiveness
- Observed: At step 8 the chat tab is at y 60 and the Actors tab at y 344. At step 9 the chat tab is gone (All/General buttons at y 58) and the Actors tab is at y 296. At step 11 everything is back. The CLS number stays 0 for step 9, so it is a scroll or shift not counted as layout shift. Visible between consecutive screenshots.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/08-search-own-actor.png (step 08), docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09), docs/ux-audit/media/before/player-character/android-tablet/player-a/11-close-sheet.png (step 11)
- Cause (inferred from source): likely the focus moving to the sheet scrolls the clipped dock. Not verified.
- Fix size: small (focus handling without scroll).
- Suggested change: open the sheet with focus preventScroll, and keep the dock still.

### O8. Blank canvas on entering the world, with no empty state
- Profiles: android-tablet
- Severity: Minor
- Dimension: responsiveness, flow
- Observed: After "enter world" the canvas is an empty dark grid with a single unlabelled cream dot and a red-pink edge along its top and left. No text says there is no scene, that it is loading, or that Locate on scene will load it. The map only appears at step 12.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/android-tablet/player-a/12-find-own-token.png (step 12)
- Timing: step 5 feedbackMs 382, step 12 423 (both under 1 s)
- Cause (inferred from source): not read.
- Fix size: small (add an empty state message inside the stage).
- Suggested change: show a "No scene shown yet" message with a hint, and explain the red-pink edge and the dot, or remove them.

### O9. After locating, nothing says which blue token is the player's
- Profiles: android-tablet
- Severity: Minor
- Dimension: flow, rendered
- Observed: Two identical blue tokens, with no name labels. The located one is centred but has no pulse or ring in the captured frame. Only after tapping (step 14) does one show a yellow ring, and its fill then turns olive, which reads like a different faction rather than "selected".
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/12-find-own-token.png (step 12), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14)
- Fix size: small (highlight, token labels, selection style kept to a ring).
- Suggested change: pulse or ring the located token and keep its fill unchanged when selected.

### O10. Native selects look unthemed and are short
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered, tablet
- Observed: In the sheet, "Faction" and "Shape" are native grey dropdowns about 18 px tall, next to 42 px themed text inputs. In chat, "Myself" and "Roll mode" are the same grey style, and the message box is a grey native-style textarea with a faint placeholder. Heights are well under the 44 px touch target.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09), docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05)
- Fix size: small (theme tokens, min-height 44).
- Suggested change: use the same input recipe (surface, border, radius, 44 px height) for selects as for text inputs.

### O11. Sheet content is token setup, not a character sheet; double header
- Profiles: android-tablet
- Severity: Minor
- Dimension: flow, rendered
- Observed: The first fields are Name, Display name, Faction, Shape, Width (cells), Height (cells). A player looking for their character would find token configuration. Above them there is an empty title strip, then a "Sheet" tab with a menu button, then the name again as a heading, so the name appears three times.
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09)
- Fix size: small (labels and order); showing character stats would be big.
- Suggested change: put the player-relevant fields first and drop the empty strip.

### O12. Small items
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: (a) The header shows the raw world id "world f3360ef8-39de-43a3-a510-54adfe470993" instead of the name (step 05). (b) The three presence chips all read "U", so nobody can be told apart (step 05). (c) Launcher uses the same sparkle icon for FX and Conditions (step 06). (d) The "Your worlds" page is a left column at x 272 while login is a centered card, and the world row has no arrow or "Enter" signifier (steps 01 and 04). (e) Placeholder text in "New world name" and "Invite code" looks faint, contrast not measured (step 04). (f) The heading "Actors" repeats the tab title (step 07). (g) Quick edit condition buttons are icons only (step 14).
- Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/android-tablet/player-a/06-open-launcher.png (step 06), docs/ux-audit/media/before/player-character/android-tablet/player-a/04-log-in.png (step 04), docs/ux-audit/media/before/player-character/android-tablet/player-a/07-open-actor-browser.png (step 07), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14)
- Fix size: small.
- Suggested change: show the world name, use initials or names on chips, give FX and Conditions different icons, add an enter signifier on the world row, add labels or tooltips for icons.

## Functional bugs
### F1. Player cannot use "Center on my token" (inferred)
- Profiles: android-tablet
- Severity: Major
- Dimension: flow
- Observed: the button is greyed at steps 5, 13 and 14 although the player's token exists. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05), docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14).
- Cause (inferred from source, from the controller): tokens placed through the app have no owner field, so there is no token the player owns.
- Fix size: big (data model behavior), not small.
- Steps to reproduce: log in as a player; enter the world; look at the tool palette; place or locate a token; the button stays greyed.
- Suggested change: assign the owner when a token is placed for an actor, or fall back to the actor the player controls.

## Harness issues
- Step 10 (scroll-sheet), android-tablet: not a script error. The sheet cannot scroll, and the step is correctly recorded as blocked from a UI cause (O1).
- Step 14 (select-own-token), android-tablet: the script taps the canvas centre; this works only because Locate centred the token. Two identical tokens exist, so success is not confirmed by a name. The step is ok and the result is shown by the ring.
- Step 4 is named "log-in" but its screenshot shows the Your worlds page, which is the result of logging in rather than a separate screen.
- Step 11 (close-sheet) and step 12 are recorded ok, but the Actors panel is the only route; no ordering problem found.

## UNREACHED
- docs/ux-audit/media/before/player-character/android-tablet/player-a/03-type-password.png and its -keyboard.png (step 03), and 02-type-username-keyboard.png, were not opened (keyboard.covered false for both). 
- 12 ActorsPanel.svelte styles beyond lines 537-787 and the stage toolbar source were not read.
- Videos were not viewed.

## Decisions
- Counted the clipped sheet and clipped Actors panel as Major, not Blocker, because the flow's goal (open the sheet, find the token) finished.
- Counted "Center on my token" greying as both a flow problem (O5) and a functional bug (F1) rather than merge them.
- Kept the keyboard problem as Big because the arrangement is the likely cause.
