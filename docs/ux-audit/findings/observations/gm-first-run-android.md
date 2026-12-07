# Observations: gm-first-run on android

All android results are from an emulated tablet (Playwright Chromium touch emulation, 1024x640 viewport per screenshots), not a real device. Paths below are relative to `C:\Dev\Shadowcat\docs\ux-audit\media\before\gm-first-run\android-tablet\gm\` (call it M/).

## Run facts
- Profile android-tablet, role gm: engine chromium, emulated true, outcome "complete", floorMs 7.3 (M/run.json).
- 24 steps: 17 ok; steps 18, 19, 22 blocked ("offscreen: input.svelte-sve2b5 is outside the visible area", twice; "offscreen: h3 is outside the visible area"); steps 20, 21, 23, 24 skipped (dependency on blocked steps).
- Run note: "seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login".
- Only one profile folder exists under android-tablet (gm). Keyboard covered=true only at step 3 (fieldBottom 383.9 vs keyboardTop 371.2). Keyboard is an estimate.
- feedbackMs: slowest are step 1 open-app 305 and step 10 create-world 441; all others 9 to 120. Minus floor 7 ms none exceeds 1 s.
- Layout shift: step 1 = 0.061; all others 0.

## Strengths
- S1: Auth and onboarding cards are short, single-column, one primary action each, with labelled fields and visible blue focus ring on the active field. Evidence: M/02-type-admin-name.png (step 02), M/07-type-password.png (step 07).
- S2: Onboarding copy "Next, sign in with the admin account you just made. Then create a world and invite your players." sets the next steps explicitly. Evidence: M/05-continue-from-welcome.png (step 04 screenshot of the welcome card; file 04-create-admin.png is the file run.json lists for step 04, and 05-continue-from-welcome.png for step 05).
- S3: Fast feedback everywhere on the happy path (9 to 120 ms except 305 ms first load and 441 ms world creation, both under 1 s). Evidence: run.json steps 2-17 feedbackMs.
- S4: Empty state on the worlds screen says "No worlds yet." with the create and join inputs right below it. Evidence: M/08-log-in.png (step 08 file is 08-log-in.png; the worlds screen is shown in M/09-type-world-name.png, step 09).
- S5: The tour is skippable at every point (Skip, Not Now, Disable Tutorials), shows "Step 1 of 2", and a closing hint says where to replay it. Evidence: M/11-see-tour-offer.png (step 11), M/13-tour-next-1.png (step 13), M/15-dismiss-tour-hint.png (step 15).
- S6: The Panels launcher lists every panel with an icon and a text label in generously spaced rows (about 36 px). Evidence: M/16-open-launcher.png (step 16).
- S7: Layout stable: zero layout shift across steps 2-24. Evidence: run.json layoutShift.

## Problems

### O1 Settings panel content is cut off and cannot be reached (the invite flow is blocked)
- Profiles: android-tablet
- Severity: Blocker (on this viewport the user cannot reach Create account, Members or Invite)
- Dimension: tablet
- Observed: After opening Settings the panel gets only about 280 px of height; its heading, role, Language, Theme and "New custom theme" button show and the rest is cut at the status bar with no scrollbar or scroll cue. The account and Members sections the flow needs are below the cut. Steps 18, 19 and 22 were blocked as offscreen and 20, 21, 23, 24 were skipped, and the screenshots for 18 and 22 are identical to step 17.
- Evidence: M/17-open-settings.png (step 17), M/18-type-account-name.png (step 18), M/22-open-members.png (step 22); run.json steps 18, 19, 22 outcome blocked.
- Cause (inferred from source, unverified at runtime): Layout.svelte region cells use overflow hidden (src/modules/core-ui/src/Layout.svelte:67, 82); no overflow-y auto was found in the settings panel components by grep. The controller also notes several panels do not scroll.
- Fix size: small (add a scrolling container inside the panel body; rule: missing scroll inside one component). A stacked default arrangement that gives Settings more height would be big.
- Suggested change: make every panel body scroll vertically; give Settings a scroll cue.

### O2 Default panel arrangement leaves the working panel tiny on a tablet
- Profiles: android-tablet; Severity: Major; Dimension: tablet
- Observed: Opening Settings splits the right column with Chat; Chat keeps about half the height with an empty message area while Settings is squeezed (Settings header at y 344, visible content ends at 608). Opening a panel does not replace or enlarge the right-hand panel.
- Evidence: M/17-open-settings.png (step 17).
- Fix size: big (changing default panel arrangement).
- Suggested change: when height is below about 700 px, open a new panel as a tab in the same group, or full height, instead of splitting.

### O3 The left tool strip is clipped, with truncated labels and no scroll cue
- Profiles: android-tablet; Severity: Major; Dimension: rendered
- Observed: Labels are cut: "Select / Move" wraps over three lines and clips, "Temp" (Template), "Meas" (Measure) and "Place token" is truncated at the 48 px strip edge. The strip continues past the bottom: "Snap" is cut by the status bar and further tools are not reachable. Bottom items are also overlapped by the tour offer in steps 11 and 12.
- Evidence: M/10-create-world.png (step 10), M/15-dismiss-tour-hint.png (step 15).
- Cause (inferred from source): fixed narrow strip width with text-only buttons.
- Fix size: small (labels or icons, strip scroll); big if the tool set is reorganised.
- Suggested change: icon plus tooltip or short labels, a scrolling strip with a fade at the end.

### O4 Small and low-contrast touch controls in Chat and Settings
- Profiles: android-tablet; Severity: Minor; Dimension: tablet
- Observed: The Language select ("en") is about 18 px tall and the Theme select about 18 px; the chat "Myself" and "Roll mode" selects use browser-default styling with tiny text and arrows; the message box is a narrow 44 px field with a faint "Message #General" placeholder; the disabled Send button is low contrast. Native-looking selects differ from the app's styled buttons.
- Evidence: M/17-open-settings.png (step 17), M/15-dismiss-tour-hint.png (step 15).
- Fix size: small (target size, contrast with existing tokens). Rule: touch target size.
- Suggested change: min 44 px height for selects, use themed select styling, give the composer more width.

### O5 Admin-creation password field is covered by the estimated keyboard
- Profiles: android-tablet; Severity: Minor; Dimension: tablet
- Observed: At step 3 the keyboard estimate starts at y 371 and the focused password field (bottom 383.9) is partly under it, and the Setup token field and Create admin button are fully under it. The page did not scroll (scrolled false). The estimate is not a real keyboard.
- Evidence: M/03-type-admin-password-keyboard.png (step 03); run.json step 3 keyboard.covered true.
- Fix size: small (scroll focused field into view, or reduce top padding of the card; card starts at y 65 with a two-line heading).
- Suggested change: scrollIntoView the focused field; shorten the heading line-height.

### O6 The worlds screen does not match the card layout of the auth screens
- Profiles: android-tablet; Severity: Polish; Dimension: rendered
- Observed: Login, welcome and admin screens are centred 352 px cards; "Your worlds" is a bare left-aligned layout at x 272 with no card, a large gap between heading and "No worlds yet.", and two stacked input-plus-button rows whose widths differ (Create world vs Join with an invite code). The two blue primary buttons carry equal weight, so the primary action (create) is not distinguished from join.
- Evidence: M/09-type-world-name.png (step 09).
- Fix size: small (spacing and button variant).
- Suggested change: same card, secondary style on Join, align buttons.

### O7 Auth card spacing and wording
- Profiles: android-tablet; Severity: Polish; Dimension: rendered
- Observed: The heading "Create the admin account" wraps to two lines with very large leading, with a big gap above the first label (heading to label about 70 px) while labels sit 8 px above fields; "Setup token (if required)" gives no hint where to find a token; label text and placeholders are low contrast grey on dark. The Continue step on the welcome card adds a click with no extra information beyond the line of text. 
- Evidence: M/01-open-app.png (step 01), M/04-create-admin.png (step 04).
- Fix size: small (text and spacing).
- Suggested change: tighten heading leading, add a helper line for the token, raise label contrast.

### O8 No visible confirmation or progress for world creation, and an opaque world title
- Profiles: android-tablet; Severity: Polish; Dimension: responsiveness
- Observed: Tapping Create world takes 441 ms (below the 1 s threshold) and the next screen simply appears, with no loading state in between visible in the screenshots; the topbar then shows the raw world id "ea64d19e-22be-44b1-a4b5-8b3ffd1d2867" instead of the name "First Run World" the user typed.
- Evidence: M/10-create-world.png (step 10); run.json step 10 feedbackMs 441.
- Fix size: small (text).
- Suggested change: show the world name in the topbar.

### O9 Tour copy assumes a mouse
- Profiles: android-tablet; Severity: Minor; Dimension: tablet
- Observed: Tour step 1 says "Drag the empty background to pan and use the mouse wheel to zoom", which does not apply on a touch tablet (pinch). The tour has two steps and skips the invite flow it is meant to introduce; its "Done" button looks lighter than the Next button in step 13.
- Evidence: M/13-tour-next-1.png (step 13), M/14-finish-tour.png (step 14).
- Fix size: small (text); big if tour steps are added.
- Suggested change: input-aware wording (pinch to zoom on touch); add an invite step.

### O10 Invite and seating are not discoverable from the first-run path
- Profiles: android-tablet; Severity: Major; Dimension: flow
- Observed: The welcome card says to "invite your players", but after world creation nothing points to it: the tour covers only the stage and vision mode, the hint points to Settings for "Replay tours", and the invite control lives under Settings (Members), reachable only via Panels then Settings then scrolling (not reachable here, O1). The run note says there is no way to seat an existing account.
- Evidence: M/15-dismiss-tour-hint.png (step 15), M/17-open-settings.png (step 17); run.json run note.
- Fix size: big (adding a flow step or entry point).
- Suggested change: add an "Invite players" prompt after world creation.

### O11 Tour offer card and hint cover the tool strip
- Profiles: android-tablet; Severity: Polish; Dimension: rendered
- Observed: The "Take a quick tour?" card sits at the bottom left over the tool buttons (Light, FX, Snap) and the hint "You can take a tour any time" does the same; the buttons are 40 px tall, fine for touch.
- Evidence: M/11-see-tour-offer.png (step 11), M/15-dismiss-tour-hint.png (step 15).
- Fix size: small.

## Functional bugs
- None confirmed. Blocked steps 18, 19, 22 are covered by O1 (a layout problem shown in the screenshot, not a crash).

## Harness issues
- Step 5, profile android-tablet: the target is recorded as a generated class "button.svelte-18qulo5"; works but fragile.
- Steps 18, 19, 22: the script has no scroll path (scrolled false) so blocked; the cause is a UI cause (O1), but the harness could also scroll inside the panel.
- Step 12/13/14 screenshots lag one tour state versus the step names (step 12 "start-tour" already shows stage step 1 of 2; step 14 "finish-tour" shows the vision step and step 15 shows the hint); labels are shifted by one.
- Step 10 screenshot (create-world) already shows the world page with tour offer, same as step 11, so step 11 adds no information.
- Keyboard estimate only (not a real keyboard).

## UNREACHED
- Videos not watched. No other role folders under android-tablet. Source in entry and onboarding was not read (only Layout.svelte grep and a settings grep). The *-keyboard.png files for steps 2, 6, 7, 9 (covered false) were not opened.

## Decisions
- Treated blocked steps 18, 19, 22 as a UI problem because step 17 screenshot shows the clip.
- Severity of O1 set as Blocker for this viewport only.
