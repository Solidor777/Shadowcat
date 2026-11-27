# Observations: gm-first-run on desktop

Reviewed: desktop-1920 and desktop-1366, role gm. Screenshots viewed (Read): 1920 steps 1, 4, 5, 8, 10, 11, 12, 14, 16, 17, 18, 22; 1366 steps 8, 10, 11, 17. Steps not viewed are listed in the closing "Coverage" note. Paths below are relative to C:\Dev\Shadowcat\. Screenshot names are `docs/ux-audit/media/before/gm-first-run/<profile>/gm/<file>`.

## Run facts

| Profile | Engine | Emulated | Outcome | floorMs | Notes (run.json) |
|---|---|---|---|---|---|
| desktop-1920 | chromium | no | complete | 4.35 | seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login |
| desktop-1366 | chromium | no | complete | 3.70 | same note |

Both runs: steps 1-17 ok. Steps 18, 19 and 22 are `blocked` ("offscreen: input.svelte-sve2b5 is outside the visible area" / "offscreen: h3 is outside the visible area"). Steps 20, 21, 23, 24 are `skipped` (dependency on a blocked step). No step has coveredBy, keyboard or scrolled set. Video: video.webm in each role folder; no video timestamps are cited here.

Timing (feedbackMs minus floorMs, floor about 4 ms, so about equal to feedbackMs): every ok step is 10-244 ms. Slowest: open-app 182 ms (1920) / 244 ms (1366), create-world 424 ms (1920) / 623 ms (1366), log-in 115 / 100 ms. Layout shift: open-app 0.033 (1920) / 0.046 (1366); create-world 0 (1920) / 0.0023 (1366); all others 0.

## Strengths

- S1. The entry forms are minimal: one heading, labelled fields above their inputs, one full-width primary button, centred card. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/01-open-app.png (step 01); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/05-continue-from-welcome.png (step 05).
- S2. "Your server is ready" tells the new admin the whole path (sign in, create a world, invite players) and links the hosting guide, with one Continue button. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/04-create-admin.png (step 04).
- S3. Feedback is fast everywhere it was measured: typing and taps respond in 25-71 ms, log-in 115 / 100 ms (run.json steps 2-8, both profiles). Nothing exceeds 1 s, so no progress indicator is required by the Nielsen threshold.
- S4. The tour offer has three clear choices (Take Tour / Not Now / Disable Tutorials), the primary one is visually distinct, and after finishing a hint says where to replay ("open Settings and choose Replay tours") with a Got it button. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/11-see-tour-offer.png (step 11); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/14-finish-tour.png (step 14).
- S5. The tour spotlight highlights the stage and shows "Step 1 of 2" with Skip / Back / Next. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/12-start-tour.png (step 12).
- S6. The Panels launcher is a labelled, icon-led list, so panel names are readable and Settings is findable. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/16-open-launcher.png (step 16).
- S7. Layout shift is small (0.033 and 0.046, below the common 0.1 "good" bound) and the shell renders in the same arrangement on both widths. Evidence: run.json step 1 (both profiles); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).

## Problems

### O1. Account, member and invite controls sit below the fold of the Settings panel, which shows no way to scroll
- Profiles: desktop-1920, desktop-1366
- Severity: Blocker (the invite step cannot be reached in this run; see caveat)
- Dimension: flow
- Observed: Settings opens in the lower half of the right dock. It shows Role, Language, Theme, New custom theme, then Performance, and the last visible row ("Antialiasing") is cut by the status bar. No scrollbar is visible. The script's controls for creating an account (step 18/19, input.svelte-sve2b5) and the Members heading (step 22, h3) were reported outside the visible area, so no player could be invited. At 1366 only the Performance fieldset heading is visible.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png (step 17); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/18-type-account-name.png (step 18); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/22-open-members.png (step 22); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/17-open-settings.png (step 17); run.json steps 18, 19, 22 (blocked, scrolled false, both profiles).
- Caveat: I only have still screenshots. I cannot confirm from them that wheel scrolling does nothing; the controller context says several panels do not scroll, and no scrollbar shows. Treat as Blocker unless a manual wheel test shows the panel scrolls (then Major: discoverability, see O2).
- Cause (inferred from source): not located. src/client/shell/**/*Panel*.svelte has no overflow rule; src/modules/core-ui/src/Layout.svelte:59-60 sets overflow-x hidden / overflow-y auto on a grid region, which did not make this panel scrollable in the run.
- Fix size: small (make the panel body scroll or fit its content; one component, keeps structure). Rule: missing scroll/overflow inside one panel.
- Suggested change: give the panel body `overflow-y: auto` with a visible scrollbar, and verify the Members and Invite sections are reachable at 1366x768.

### O2. Inviting players is hard to discover and the onboarding does not say where it lives
- Profiles: desktop-1920, desktop-1366
- Severity: Major
- Dimension: flow
- Observed: the ready screen promises "create a world and invite your players" but names no place. The world list offers "Join with an invite code" (for players) and no GM invite control. The tour is two steps and covers the stage only ("Step 1 of 2"). The invite and member controls turn out to be inside Settings, under Role, Language, Theme and Performance; the run note says there is no seat-existing-account control. Count: login to first invite is at least create world, tour (4 taps or Skip), Panels, Settings, scroll, Members, Create invite.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/04-create-admin.png (step 04); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/08-log-in.png (step 08); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/12-start-tour.png (step 12); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png (step 17); run.json note "seat-existing-account".
- Fix size: small for copy ("Invite players from Panels > Settings > Members") and a tour step; big if the invite control is moved to its own panel or a topbar button (moving controls between panels). Rule: text and labels = small; moving controls = big.
- Suggested change: name the location in the ready screen and add a third tour step pointing at it; consider a topbar "Invite" entry later.

### O3. The world is shown by id in the top bar
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: the top bar reads "shadowcat world 6c712c8f-c0c4-4499-84db-32f4c3e9fdbd" (1920) and "world 793a1f83-4115-4705-a276-57f2d71b4c2a" (1366). The name typed at step 09 is not visible anywhere (I did not view the step 09 screenshot; the claim is only that the top bar shows an id).
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png (step 10); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).
- Cause (inferred from source): src/modules/topbar/src/TopBar.svelte:89 has a `.world` element; not read further.
- Fix size: small (text). Rule: label content.
- Suggested change: show the world name, with the id as a tooltip or secondary text.

### O4. Left tool rail truncates its labels
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: the rail is about 50 px wide. "Select / Move" wraps over three lines and is clipped ("Select"), "Regio", "Temp", "Meas", "Cente / on / my / token", "Snap: cell cente" are cut off at the right. At 1366 the rail runs past the bottom, so the lower tools are not visible (only down to "Snap: cell cente", no emotes).
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png (step 10); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).
- Fix size: small (width, labels or icons with tooltips, and a scroll). Rule: size/text inside one component.
- Suggested change: widen the rail or use icons with accessible names and tooltips; let the rail scroll when it overflows.

### O5. Empty chat takes half the screen and the empty stage has no guidance
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: flow
- Observed: on first arrival the right dock is a blank Chat panel under the composer, and the stage is an empty grid with controls but no "add a scene" message or next step. At 1366 the Chat panel (about 650 px wide) is wider than the stage's visible work area share.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png (step 10); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).
- Fix size: small for an empty-state message ("No scene yet. Open Panels > Scenes"); big for changing the default panel arrangement.
- Suggested change: add empty states to Stage and Chat that point at the next GM task.

### O6. Default arrangement splits the dock evenly between a mostly empty Chat and a clipped Settings
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: after opening Settings the dock splits Chat (upper) and Settings (lower). The Chat half is empty, the Settings half is cut off (O1). At 1366 the Settings half starts at y=388 of 768 and shows about 350 px.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png (step 17); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/17-open-settings.png (step 17).
- Fix size: big (changes the default panel arrangement). Rule: changing panel layout.
- Suggested change: new panels from the launcher could open in the larger share, or collapse an empty Chat.

### O7. Tour offer and hint toasts cover the tool rail
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: the "Take a quick tour?" card sits at the lower left over the tool rail (hides "Snap to grid", "Snap: cell center", emotes). The step-1 tour card overlaps the stage border at its lower right and the dim overlay darkens the chat controls.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/11-see-tour-offer.png (step 11); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/11-see-tour-offer.png (step 11); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/12-start-tour.png (step 12).
- Fix size: small (position). Rule: spacing/position inside one component.
- Suggested change: anchor the offer to the centre or the bottom of the stage, away from the rail.

### O8. Chat controls use primary blue for every control, weakening hierarchy
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: All, General, GM tabs, the gear, and @doc share the same filled blue as primary buttons; the active tab "All" is distinguished only by bolder text. Message placeholder is tiny dim monospace. Send is disabled with low contrast on blue.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png (step 10); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).
- Fix size: small (existing theme tokens). Rule: color and contrast with existing tokens.
- Suggested change: use a neutral fill for inactive filter chips and the accent only for the selected one.

### O9. Settings form controls look unstyled and inconsistent with the entry forms
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: native small selects ("en", "Slate (dark)", "Uncapped"), the language shown as code "en", inline label+control rows with ragged alignment, whereas the entry screens use full-width styled inputs.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png (step 17); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/01-open-app.png (step 01).
- Fix size: small (shared control recipe in one module). Rule: styling inside one screen.
- Suggested change: show language names, align the label column, reuse the entry-form control styling.

### O10. Entry screens use two different layouts
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: admin setup, welcome and login are a centred card (x 785-1135 at 1920). "Your worlds" is a left-aligned bare column starting at x=720 with no card. On the world page the "Create world" and "Join with an invite code" buttons are the same blue and size; the inputs have only placeholders as labels. The setup form also shows "Setup token (if required)" to everyone, and the admin heading wraps to two lines.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/01-open-app.png (step 01); docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/08-log-in.png (step 08); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/08-log-in.png (step 08).
- Fix size: small. Rule: spacing and labels inside one screen.
- Suggested change: reuse the card; give the GM action primary weight and the join action secondary weight; add labels instead of placeholder-only inputs.

### O11. Create-world gives no visible wait state
- Profiles: desktop-1920 (424 ms), desktop-1366 (623 ms)
- Severity: Polish
- Dimension: responsiveness
- Observed: run.json records 424 and 623 ms between the tap and the shell appearing. This is above 0.1 s but below 1 s. I did not see an intermediate screenshot, so I cannot say whether a busy state shows.
- Evidence: run.json step 10 (feedbackMs 424 / 623, floorMs 4.35 / 3.70); docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png (step 10).
- Timing: 424 ms and 623 ms minus floor.
- Fix size: small (disable the button and show "Creating...").
- Suggested change: add a pressed/busy state on the button.

## Functional bugs

None found in the viewed screenshots. The O1 behaviour could be a functional bug (a panel that cannot scroll) if a manual wheel test confirms it; steps to reproduce: complete the flow to step 17 at 1366x768 or 1920x1080, open Panels > Settings, try to reach "Members".

## Harness issues

- seat-existing-account (both profiles): the flow expects a control that does not exist; the run note says seating happens only through an invite code. Flow definition, not a UI cause.
- Steps 18, 19, 22 (both profiles): the script tried to act without first scrolling the panel (scrolled false) and reported "outside the visible area". Whether this is a UI or harness issue depends on O1; the harness did not try the wheel or keyboard scroll, so it cannot say.
- Steps 20, 21, 23, 24 (both profiles): skipped as dependents of blocked steps; the flow's later steps (second account, invite creation, member list) therefore have no evidence.
- Steps 18 and 22 screenshots are identical to step 17 (no UI change), as expected from a blocked step.

## Coverage

Not viewed: screenshots of steps 2, 3, 6, 7, 9, 13, 15, 19-21, 23, 24 on 1920 and steps 1-7, 9, 12-16, 18-24 on 1366. No keyboard files (no step has keyboard.covered). Video not watched. Source read only by search (TopBar.svelte, Layout.svelte, InviteManager.svelte header). No tablet profile in scope.
