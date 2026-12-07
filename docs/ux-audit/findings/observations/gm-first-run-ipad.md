# Observations: gm-first-run on ipad

Scope: flow gm-first-run (first login, onboarding, world creation, invite and seat players), profiles ipad-portrait and ipad-landscape, role gm. Both are emulated WebKit touch profiles, not real iPads. Screenshot base: `docs/ux-audit/media/before/gm-first-run/<profile>/gm/` (abbreviated below as `P/` for ipad-portrait and `L/` for ipad-landscape).

## Run facts

| | ipad-portrait | ipad-landscape |
|---|---|---|
| Engine | webkit, emulated=true | webkit, emulated=true |
| Outcome | complete (run.json:outcome) | complete |
| floorMs | 6.85 | 6.97 |
| Steps | 24: 17 ok, 3 blocked (18, 19, 22), 4 skipped (20, 21, 23, 24) | same |
| Keyboard estimate | covered=false on steps 2, 3, 6, 7, 9 (keyboardTop 835.8; lowest field bottom 383.9) | covered=false (keyboardTop 483.7; lowest field bottom 383.9) |
| layoutShift | 0 on all steps. Caveat: the brief says layoutShift is Chromium only, so on WebKit 0 means "not measured", not "no shift". | same |
| Notes | "seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login" | same |

Blocked steps, both profiles: 18 and 19 "offscreen: input.svelte-sve2b5 is outside the visible area", 22 "offscreen: h3 is outside the visible area". Steps 20, 21, 23, 24 skipped because they depend on those.

Timing (feedbackMs minus floorMs, about 7 ms, is negligible). All values are under 1 s. Slowest first:
- create-world, step 10: P 764 ms, L 910 ms.
- type-password, step 7: P 387 ms.
- Everything else: 18 to 276 ms.

Screenshots viewed: all 24 for ipad-portrait; for ipad-landscape steps 1, 4, 8, 10, 12, 13, 16, 17 (see UNREACHED).

## Strengths

- S1. The pre-world entry flow is short and plain: admin create, "Your server is ready", login, "Your worlds" (steps 1 to 10). The "Your server is ready" copy tells the owner the next three actions ("sign in ... Then create a world and invite your players"). Evidence: P/04-create-admin.png (step 4), L/04-create-admin.png (step 4).
- S2. The empty "Your worlds" screen has an inline "No worlds yet." and the create-world field in one place; there is no dead end. Evidence: P/08-log-in.png (step 8), L/08-log-in.png (step 8).
- S3. Focus is visible on touch: the active field gets a bright blue ring, and password characters are masked. Evidence: P/02-type-admin-name.png (step 2), P/03-type-admin-password.png (step 3), P/09-type-world-name.png (step 9).
- S4. Feedback on this flow is fast. All entry steps give feedback in 18 to 276 ms, and the longest, create world (764 ms in portrait, 910 ms in landscape), is still under 1 s. Evidence: run.json steps 2 to 9 (both profiles) and step 10.
- S5. The input keyboard estimate never covers a field on either orientation. In portrait keyboardTop is 835.8 against a lowest field bottom of 383.9; in landscape 483.7 against 383.9. Evidence: run.json steps 2, 3, 6, 7, 9 (both profiles). This is an estimate, not a real keyboard.
- S6. The tour offer is non-blocking (a bottom-left card with three choices, including "Not Now" and "Disable Tutorials"), and the tour is short (2 steps) with Step n of 2, Skip, Back and Next, and a follow-up hint saying where to replay it. The tour card text and buttons are readable (about 44 px high buttons). Evidence: P/10-create-world.png (step 10), P/13-tour-next-1.png (step 13), P/15-dismiss-tour-hint.png (step 15), L/12-start-tour.png (step 12).
- S7. The launcher menu is a clear icon-plus-label list with no hover-only controls, and it opens in 89 to 121 ms. Evidence: P/16-open-launcher.png (step 16), L/16-open-launcher.png (step 16), run.json step 16.
- S8. Orientation: the entry cards re-center in both orientations without breaking, and the in-world layout reflows to give the chat panel a wider message input in landscape. Evidence: P/01-open-app.png vs L/01-open-app.png (step 1), P/10-create-world.png vs L/10-create-world.png (step 10).

## Problems

### O1. Invite and account tools are unreachable from the visible Settings panel on iPad
- Profiles: ipad-portrait, ipad-landscape
- Severity: Blocker (conditional: inferred; see below)
- Dimension: flow / tablet
- Observed: After opening Settings, the panel shows only Role, Language, Theme, "New custom theme" and the top of Performance, then is cut off at the status bar. In portrait the Settings panel starts at y=600 and shows about 560 px; in landscape it starts at y=420 and the Performance section is cut off mid-radio-button at y=800. There is no scrollbar, no scroll shadow and no "more below" hint. The account-creation inputs and the Members heading (steps 18 to 24) are therefore never visible, and the script reports them as offscreen. The result: the GM cannot see how to create an account or an invite on a tablet.
- Evidence: P/17-open-settings.png (step 17), L/17-open-settings.png (step 17); P/18-type-account-name.png to P/24-view-member-list.png (steps 18 to 24, all identical to step 17); run.json steps 18, 19, 22 (blocked, offscreen).
- Timing: none (no feedback recorded for steps 18 to 24).
- Cause (inferred from source): I found no overflow rule in `src/modules/settings` (only two overflow-wrap lines, BackupManager.svelte:403, TrashManager.svelte:243), and PanelHost.svelte:495-515 sets no overflow on `.panel-host` or `.engine-host`. Layout.svelte:60 sets overflow-y: auto on one region, so some region scrolls; I did not trace which. Whether this panel scrolls is unverified because WebKit cannot scroll in this tool. If it does scroll, the problem reduces to Major (no scroll affordance, and the first-run invite path is below the fold); if it does not, it is a Blocker.
- Fix size: small if only scroll and affordance are missing (a missing state inside one component; rule: "a missing loading, empty, error or confirmation state"/overflow behavior of one panel). Big if the invite controls must move (rule: "moving controls between screens or panels").
- Suggested change: make the Settings panel body a scroll container with a visible scroll indicator, and put the invite/members section first or add a "Invite players" shortcut. Re-run the walk with a scroll step on a real scroll-capable engine.

### O2. Seating players is not discoverable after world creation
- Profiles: both
- Severity: Major
- Dimension: flow
- Observed: "Your server is ready" promises "create a world and invite your players", but after the world is created the screen offers a tour about the stage and vision mode only. The invite path is Launcher, then Settings (a tools-sounding wrench), then a Members section below the fold. The launcher lists both "Game settings" and "Settings" with different icons and no hint which holds players. The run note says there is no seat-existing-account control; invite codes are redeemed by the player.
- Evidence: P/11-see-tour-offer.png (step 11), P/16-open-launcher.png (step 16), L/16-open-launcher.png (step 16), run.json notes ("seat-existing-account: no such control ...").
- Cause (inferred from source): the tour definitions covering only the stage and vision mode (the two tour titles seen on screen) have no step for invites.
- Fix size: small to add a tour step or a launcher label (text and labels); big to add an invite-players call to action on the world screen (rule: adding flow steps / new component).
- Suggested change: rename "Settings" and "Game settings" so the difference is clear ("My settings", "World settings"), and add a third tour step that points at where invites live.

### O3. Tour copy and spotlight do not fit a touch device
- Profiles: both
- Severity: Minor
- Dimension: tablet / flow
- Observed: Tour step 1 says "Drag the empty background to pan and use the mouse wheel to zoom." An iPad has no mouse wheel (pinch is the gesture). In step 2 ("Vision mode") the spotlight does not frame the vision control: in portrait it still outlines the whole stage (same frame as step 1) and in landscape it outlines an unlabelled box x 396 to 623, y 40 to 150 that overlaps "Ghost other levels" and only partly includes the "See all" select.
- Evidence: P/13-tour-next-1.png (step 13), P/14-finish-tour.png (step 14), L/13-tour-next-1.png (step 13); run.json steps 13, 14.
- Cause (inferred from source): the string `stage.tour.canvas.body` in `src/client/ui-kit/src/locales/en.ts:1326` is fixed text and not input-aware. The spotlight target for step 2 was not traced.
- Fix size: small (text, label; spotlight target of one tour).
- Suggested change: "Drag to pan, pinch or use the wheel to zoom"; frame the "See all" select in step 2.

### O4. Left tool rail truncates labels and clips the last tools
- Profiles: both
- Severity: Major
- Dimension: rendered / tablet
- Observed: The rail is about 52 px wide, so text is cut at the edge: "Selec / Move", "Place token", "Temp", "Meas", "Regio", "Snap: cell cente", "Cente on my token". The "Center on my token" button is greyed (disabled) with no reason given. The rail runs past the bottom: in landscape it ends at "Cen" behind the status bar, with no scroll cue; in portrait the emoji reaction buttons fill the lower half. Labels wrap at four lines ("Snap / to / grid"). Tool buttons are about 43 px wide by 43 to 90 px tall (near the 44 px touch guidance horizontally, but the text is not readable in full).
- Evidence: P/16-open-launcher.png (step 16), L/10-create-world.png (step 10), L/17-open-settings.png (step 17), P/10-create-world.png (step 10).
- Fix size: small (width, text and truncation inside one component: icon-only buttons with tooltips/labels, a tooltip-free full name on press); big if the rail is restructured into a collapsible palette.
- Suggested change: use icons with an accessible name, give the rail a width that fits the longest label or truncate with an ellipsis, explain the disabled "Center on my token" (no token yet).

### O5. Top bar is crowded and clips in portrait; world id shown as a raw UUID
- Profiles: ipad-portrait (clipping), both (UUID)
- Severity: Minor
- Dimension: rendered
- Observed: In portrait the "Pause game" button wraps to two lines and its first line touches the top edge ("Pause" cut at y=0); the world id ("world 0727f018-755b-4e58-91a3-a29aef5...") is truncated with an ellipsis. In landscape the full UUID is shown. The world's name ("First Run World", typed at step 9) appears nowhere in the bar; the bar says "shadowcat world <uuid>".
- Evidence: P/10-create-world.png (step 10), L/10-create-world.png (step 10).
- Fix size: small (text, wrapping and truncation of one component).
- Suggested change: show the world name instead of the UUID; keep "Pause game" on one line (nowrap, shorter label or icon at narrow width).

### O6. The empty stage has no empty state
- Profiles: both
- Severity: Minor
- Dimension: rendered / flow
- Observed: After creating the world, the stage is a solid black rectangle with only two overlay controls ("Ghost other levels", "See all"). The chat panel is also blank. Nothing tells the GM to add a scene or token. The tour card says "The scene is drawn here" over a black box.
- Evidence: P/10-create-world.png (step 10), P/15-dismiss-tour-hint.png (step 15), L/10-create-world.png (step 10).
- Fix size: small (a missing empty state inside one screen).
- Suggested change: add an empty-state message and one primary action ("Create a scene").

### O7. Mixed control styling: default serif selects and unstyled radios
- Profiles: both
- Severity: Minor
- Dimension: rendered (consistency)
- Observed: The selects ("Myself", "Roll mode", "See all", "Language en", "Theme Slate (dark)", "Frame-rate cap Uncapped") use a small serif browser font, while labels and buttons use the sans UI font. The message placeholder ("Message #General") is also serif and in portrait the field is squeezed to about 68 px wide. The Performance radios (Auto, Mobile, Balanced, Quality) render as 44 px large white circles, unlike the rest of the theme, and wrap onto two lines in portrait. The two blue button families (chat tab filters All/General/GM and the settings button) are large filled blue and compete with the primary "Send", which is the dim one.
- Evidence: P/10-create-world.png (step 10), P/17-open-settings.png (step 17), L/17-open-settings.png (step 17).
- Cause (inferred from source): native form controls without a shared font/appearance rule; not traced.
- Fix size: small (spacing, color and type with existing theme tokens).
- Suggested change: inherit font-family on form controls and style radios with the theme tokens.

### O8. Admin form, entry cards: wasted space, vague optional field, large heading leading
- Profiles: both
- Severity: Polish
- Dimension: rendered / flow
- Observed: The card is about 350 px wide and the lower 55 percent of the screen is empty on both orientations, as is the area right of the "Your worlds" form. The heading "Create the admin account" wraps to two lines with a line height of about 48 px, leaving a large gap above the first label. "Setup token (if required)" is shown to every admin with no explanation of where the token comes from. The login heading is the lowercase product name "shadowcat" with no hint that this is the admin account just created. "Your worlds" form: the two rows (create, join with code) have unequal button widths and the join action shares visual weight with create (both solid blue).
- Evidence: P/01-open-app.png (step 1), L/01-open-app.png (step 1), P/05-continue-from-welcome.png (step 5), P/08-log-in.png (step 8), L/08-log-in.png (step 8).
- Fix size: small (spacing, text, labels).
- Suggested change: tighten heading leading, add helper text for the setup token, make "Join with an invite code" a secondary button.

### O9. Input targets are near the lower bound
- Profiles: both
- Severity: Polish
- Dimension: tablet
- Observed: Text fields measure about 39 px high (e.g. Username y 269 to 308) and the launcher rows about 36 px apart; buttons are about 42 px high. These exceed the WCAG 2.2 minimum (24 px) but are below the 44 pt Apple guidance for touch. The "Create world" and "Join" buttons are 42 px high.
- Evidence: P/02-type-admin-name.png (step 2), P/08-log-in.png (step 8), P/16-open-launcher.png (step 16).
- Fix size: small (touch target size).
- Suggested change: raise control height to 44 px on touch (coarse pointer).

### O10. Tour hint and tour card rely on the pointer for the "Replay tours" path; the tour hint overlaps the tool rail
- Profiles: both
- Severity: Polish
- Dimension: rendered
- Observed: The offer and hint cards sit over the left tool rail and hide the lower tools while shown. This is temporary; the page behind is not dimmed.
- Evidence: P/11-see-tour-offer.png (step 11), P/15-dismiss-tour-hint.png (step 15), L/10-create-world.png (step 10).
- Fix size: small.
- Suggested change: position the cards clear of the rail (bottom-center or right) or accept as is.

## Functional bugs

None observed from the screenshots. No error, crash or wrong result appears in either profile. (Steps 18 to 24 are covered in O1 and the harness section; whether the Settings panel scrolls is unverified, and if it does not, O1 becomes a functional defect: the invite controls are unreachable on a tablet. Steps to reproduce if it is: log in as the first admin, create a world, open Launcher, Settings, then look for the account and Members sections.)

## Harness issues

- Steps 18, 19, 22 (both profiles): the script tried to type into and tap controls that the page never brought into view and reported "offscreen". It did not try a scroll (iPad WebKit cannot scroll in this tool), so these outcomes are a tool limit unless O1's UI cause is confirmed. Steps 20, 21, 23, 24 were skipped as dependents.
- Step 11 (both profiles): see-tour-offer takes a second screenshot identical to step 10 (the offer was already visible in 10).
- Step 21 "create-second-account": a second account is created for seating, but note says there is no control to seat an existing account; the script cannot exercise the seating outcome.
- layoutShift is recorded as 0 on WebKit, which does not measure it; treat as unknown.
- Keyboard pngs (`*-keyboard.png`) were not opened: every step reported covered=false, so none were required.

## UNREACHED

- Landscape screenshots not viewed: steps 2, 3, 5, 6, 7, 9, 11, 14, 15, 18 to 24 (steps 18 to 24 are inferred identical to step 17 from the portrait set, where they are pixel-identical in appearance; unverified for landscape).
- Videos not watched (cannot); no video timestamps cited.
- Source: only PanelHost.svelte, Layout.svelte grep results, settings overflow grep and locale strings read. The Settings panel component and the tool rail components (stage/scene-tools) were not opened; the tour spotlight code was not opened.

## Open questions

- Does the Settings panel scroll on a real iPad (touch)? This decides whether O1 is a Blocker or Major.
- Is the invite path supposed to live in Settings or in Game settings?

## Decisions

- Treated the blocked steps 18, 19, 22 as a UI problem (O1) only because the screenshot shows the panel clipped with no scroll affordance, and also listed them as harness issues.
- Rated O1 conditional Blocker rather than a functional bug, since scrolling is unverified.
- Used the 44 px Apple guideline and the WCAG 2.2 24 px minimum as target-size references.
- Counted the Fix size from the brief's rules, assuming "text, spacing, size, token colour" as small.
- Did not open the keyboard pngs because covered=false everywhere.
