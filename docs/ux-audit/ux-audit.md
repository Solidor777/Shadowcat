# Shadowcat UX audit

Tablet results come from emulation (Playwright WebKit with touch, or Chromium touch emulation where noted), not real devices. On-screen keyboard results are geometric estimates. Touch drags and long presses are not exercised on the iPad profiles.

Re-run any flow: `UX_WALK_LABEL=<label> pnpm --filter @shadowcat/shell ux:walk <flowId>`. Videos and full step screenshots are regenerated under `media/`, which is not committed.

## Summary

Every finding has a status: fixed (built), approved (the owner approved it; it is not built and is logged in [docs/TODO.md](../TODO.md)), proposed (waiting for an owner answer) or skipped (declined, not a defect, or ruled out by the owner). The 210 findings of the audit are decided: none is open. The final walk added 21 findings: 19 fixed by commits 3a047b2a..HEAD and 2 skipped (see [Final walk: new findings](#final-walk-new-findings)). A fixed finding that the final walk did not verify says so in its Resolution line.

| Severity | Fixed | Approved | Proposed | Skipped | Total |
|---|---|---|---|---|---|
| Blocker | 10 | 1 | 0 | 0 | 11 |
| Major | 39 | 1 | 0 | 0 | 40 |
| Minor | 112 | 3 | 0 | 7 | 122 |
| Polish | 55 | 1 | 0 | 2 | 58 |
| All | 216 | 6 | 0 | 9 | 231 |

Functional bugs (separate from the table): 10 (9 fixed, 1 skipped), tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md); none of those 10 is open. The two defects the final walk added (the stale own-turn notice and the asset sort order) are fixed and logged in CLOSED_BUGS.md.

### Top issues

The 11 Blockers come first; the list shows 10 of them, the approved one first, and the eleventh (rest-backups-01) is in the table above. No Major is listed because Blockers fill the ten places.

- [gm-session-combat-audio-01](#gm-session-combat-audio-01-the-audio-panel-does-not-show-or-scroll-to-the-playlist-search-playlists-or-the-lower-volume-sliders) (Blocker, approved): The Audio panel does not show or scroll to the playlist search, playlists, or the lower volume sliders.
- [gm-first-run-01](#gm-first-run-01-settings-panel-is-clipped-and-does-not-scroll-so-account-members-and-invite-controls-are-unreachable) (Blocker, fixed): Settings panel is clipped and does not scroll, so account, Members and invite controls are unreachable.
- [gm-scene-prep-01](#gm-scene-prep-01-docked-panels-stack-in-squeezed-slots-clip-their-content-without-scrolling-and-hide-the-background-picker-grid-size-and-actor-list) (Blocker, fixed): Docked panels stack in squeezed slots, clip their content without scrolling, and hide the background picker, grid size and actor list.
- [player-character-01](#player-character-01-the-actor-sheet-window-clips-its-form-and-the-body-does-not-scroll) (Blocker, fixed): The actor sheet window clips its form and the body does not scroll.
- [player-play-01](#player-play-01-the-docked-actors-panel-clips-and-does-not-scroll-so-the-players-own-open-sheet-is-unreachable) (Blocker, fixed): The docked Actors panel clips and does not scroll, so the player's own "Open sheet" is unreachable.
- [player-play-02](#player-play-02-the-floating-actor-sheet-clips-its-body-and-does-not-scroll-so-roll-from-sheet-cannot-be-reached) (Blocker, fixed): The floating actor sheet clips its body and does not scroll, so roll-from-sheet cannot be reached.
- [rest-notes-tables-01](#rest-notes-tables-01-note-sheet-clips-its-body-the-edit-button-cannot-be-reached) (Blocker, fixed): Note sheet clips its body; the Edit button cannot be reached.
- [rest-notes-tables-02](#rest-notes-tables-02-docked-notes-and-tables-panels-push-their-create-controls-and-lists-off-screen) (Blocker, fixed): Docked Notes and Tables panels push their create controls and lists off-screen.
- [rest-assets-01](#rest-assets-01-asset-panel-content-is-clipped-and-does-not-scroll-so-the-previews-delete-control-cannot-be-reached) (Blocker, fixed): Asset panel content is clipped and does not scroll, so the preview's delete control cannot be reached.
- [rest-settings-keys-01](#rest-settings-keys-01-settings-and-game-settings-content-is-clipped-with-no-scroll-so-save-profile-game-settings-and-keybindings-are-unreachable) (Blocker, fixed): Settings and Game settings content is clipped with no scroll, so Save profile, game settings and keybindings are unreachable.

### Coverage notes

**Engines.** All 55 runs of the audit (2026-11-26, `media/before`) and all 55 runs of the after walk (2026-12-04, `media/after`) used the same engines, read from each run's `run.json` (`browserName`, `emulated`):

| Profile | Engine | Emulated | Runs per walk |
|---|---|---|---|
| desktop-1920 | Chromium | no | 14 |
| desktop-1366 | Chromium | no | 9 |
| android-tablet | Chromium (touch emulation) | yes | 9 |
| ipad-portrait | Playwright WebKit (touch emulation) | yes | 9 |
| ipad-landscape | Playwright WebKit (touch emulation) | yes | 14 |

Both iPad profiles ran in Playwright WebKit on Windows, not a real iPad. In that build a WebGL canvas screenshot turns blank after any resize of its bitmap (a 15-line page with no Shadowcat code shows it; the drawing buffer is correct). Walk steps that read the stage by screenshot can therefore show a blank stage on the iPad profiles. A real-iPad check is logged in docs/TODO.md.

**Steps skipped as unavailable on a profile** (audit runs, outcome `skipped`, note "not available on webkit"; these gestures cannot be driven in Playwright WebKit, so they ran only on the Chromium profiles):

- Touch drag, ipad-portrait and ipad-landscape: gm-scene-prep draw-wall-1, draw-wall-2, draw-region; gm-session-table drag-hero-a; player-play drag-own-token.
- Touch drag, ipad-landscape only: rest-assets move-asset-to-folder; rest-panels drag-tab-to-other-dock, move-floating-panel, resize-split.
- Swipe, ipad-portrait and ipad-landscape: gm-scene-prep configure-region, pick-token-art.
- Swipe, ipad-landscape only: gm-scene-prep set-light-radius.
- rest-settings-keys rebind-action: desktop only, so not run on ipad-landscape.

The after walk skips more steps for the same reason (42 such skips, adding the account, invite, grid-size, playlist-search, sheet-scroll and settings steps on the iPad profiles).

**Steps blocked, not skipped.** The audit runs record 103 blocked steps (an offscreen or covered control) and 142 skipped steps; of the skipped steps, 123 depend on a blocked step and 19 are the WebKit gestures above. Most blocked steps are the clipped, non-scrolling panels (gm-first-run-01, gm-scene-prep-01 and the related findings); the after walk records 18 blocked steps.

**Steps left out because the control did not exist** (each is a note in the run's `run.json`, recorded instead of a step; the findings above cite the ones that mattered):

- gm-first-run: seat-existing-account (a player is seated only through an invite code).
- gm-scene-prep: name-scene (gm-scene-prep-07), save-scene-config (each setting saves on change), drag-actor-to-stage and drag-asset-to-stage (the place tool stands in).
- gm-session-table: move-with-keys (no arrow-key token move), open-roll-details (the roll card shows details inline).
- player-join: open-invite-entry (the invite form is always on the world list).
- rest-notes-tables: format-bold (a plain markdown textarea), create-folder and move-note-to-folder (rest-notes-tables-11).
- rest-assets: close-preview (rest-assets-04; since built).
- rest-settings-keys: open-profile-section, type-display-name, open-combat-settings, open-keybindings (each is a section of one panel, not a view), and no save confirmation (rest-settings-keys-03; since built).
- rest-backups: open-backups (always shown inside Settings).
- rest-panels: reset-layout (built since; the after walk notes the launcher's Reset layout item).

**Not run.** player-play see-my-turn and end-my-turn did not run in the audit because the GM's begin-combat did not complete; the after walk ran them except on android-tablet. Keyboard heights are geometric estimates, so the three keyboard findings (player-join-14, player-character-14, rest-notes-tables-09) are fixed without device verification.

**Final walk (2026-12-05, run label `final`, `media/final`).** It ran after the merge, over the 81 fixed findings whose Resolution said they were not re-walked. The second run passed 81 tests and skipped 14 (checks that skip by design on some profiles). The seven gm and player flows ran on all five profiles; the five rest-* flows ran only on desktop-1920 and ipad-landscape, so no rest-* picture exists for desktop-1366, ipad-portrait or android-tablet. The WebKit iPad engine skipped every swipe and touch-drag step again. Pictures were opened one by one for the verdicts; what a picture cannot show (contrast, timing, layout shift, keyboard fit, hover, Escape) was measured live in the page with Playwright on the same five profiles (runs `final-live`, `final-live2`, `final-fix3`; data in the campaign folder, not committed). WebKit emits no layout-shift entries, so iPad shifts are unmeasured, not zero; the on-screen keyboard was emulated by a viewport shrink, not a device. Result for the 81: 59 confirmed, 11 fixed after the walk (commits cited in each Resolution line), 10 partly confirmed (each says what is not) and 1 not walk-verified (player-play-08). The new problems are in [Final walk: new findings](#final-walk-new-findings); each `verification-*.md` file has a Final walk section with the verdict per finding. The first run failed rest-assets on ipad-landscape for two walk-script causes (fixed in `a2935ba8`); the walk's `aimAt` waits with no timeout, which is why that step hung for the 900 s test timeout.

## gm-first-run: First login, onboarding, world creation, invite and seat players

### Strengths

- Entry forms are minimal: one heading, labelled fields, one full-width primary button, centred card; focus ring is visible on touch. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/01-open-app.png
- "Your server is ready" names the whole path (sign in, create a world, invite players) and links the hosting guide. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/04-create-admin.png
- Feedback is fast on every profile: taps 9-276 ms; only create-world (424-910 ms) and first load (up to 305 ms) are slower, all under 1 s. Evidence: run.json steps 2-17 (all profiles).
- The empty "Your worlds" screen says "No worlds yet." with create and join inputs beside it, so there is no dead end. Evidence: docs/ux-audit/media/before/gm-first-run/ipad-portrait/gm/08-log-in.png
- The tour offer is non-blocking with three choices (Take Tour / Not Now / Disable Tutorials), shows "Step 1 of 2" with Skip/Back/Next, and a closing hint says where to replay it. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/11-see-tour-offer.png; docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/14-finish-tour.png
- The Panels launcher is a labelled, icon-led list with generous rows, so panel names are readable. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/16-open-launcher.png
- Layout shift is small (Chromium: 0.033-0.061 on first load, 0 elsewhere); entry cards re-centre in both iPad orientations. Evidence: run.json step 1 (desktop-1920, desktop-1366, android-tablet); docs/ux-audit/media/before/gm-first-run/ipad-landscape/gm/01-open-app.png

### Findings

#### gm-first-run-01: Settings panel is clipped and does not scroll, so account, Members and invite controls are unreachable

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, desktop-1366, android-tablet, ipad-portrait, ipad-landscape |

![gm-first-run-01 before](screenshots/gm-first-run-01-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:02

Checked on: desktop-1366 (gm-first-run check run).

**Observed:** Settings opens in the lower part of the right dock (about 280 px high on android, starting y=388 of 768 at 1366, y=600 portrait / y=420 landscape on iPad). It shows Role, Language, Theme, New custom theme and the top of Performance, cut by the status bar, with no scrollbar or scroll cue. The account-name input (steps 18, 19) and the Members heading (step 22) were blocked as offscreen, steps 20, 21, 23, 24 were skipped, and the screenshots of steps 18 and 22 are identical to step 17. The walk script wheels inside a scrollable ancestor when one exists, so offscreen means the panel offered no working scroll (measured directly on the settings panel: content about 4,478 px in a 308 px container, a wheel changed no scrollTop). The panel not scrolling is therefore observed on the Chromium profiles; the iPad profiles show the same clipped layout (WebKit cannot scroll in this tool, so iPad scroll behaviour is not counted).  **Fix:** give the Settings panel body overflow-y auto with a visible scrollbar (and a scroll cue), and verify Members and Invite are reachable at 1366x768 and on the tablet viewports.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-02: Inviting and seating players is not discoverable from the first-run path

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-02 before](screenshots/gm-first-run-02-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:02

Checked on: desktop-1366, ipad-portrait (gm-first-run check run, create-world and tour steps).

Not done (outside the accepted recommendation): the ready-screen copy naming where invites live, and the rename of "Settings" and "Game settings".

**Observed:** The ready screen promises "create a world and invite your players" but names no place. After world creation the tour covers only the stage and vision mode (2 steps), and the hint points at Settings only for "Replay tours". The invite and member controls are in Settings under Role, Language, Theme and Performance, behind Panels then Settings then a scroll that does not work (see the Blocker). The launcher lists both "Game settings" and "Settings" with different icons and no hint which holds players. The world list offers only "Join with an invite code" (for players). Run note: "seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login". Login to first invite is at least: create world, tour (4 taps or Skip), Panels, Settings, scroll, Members, Create invite.  **Fix:** add an "Invite players" entry point after world creation (a topbar button or prompt), add a third tour step pointing at it, name the location in the ready screen copy ("Panels > Settings > Members"), and rename "Settings" and "Game settings" so the difference is clear. [proposal](findings/gm.md#p-gm-first-run-02)

**Resolution:** `7fe23452`, `ea163f5e`, `b3281787`: a GM-only Invite players top-bar button, a first-run invite card and a tour step lead to inviting and seating players. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-03: Left tool rail truncates its labels and clips the last tools

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-03 before](screenshots/gm-first-run-03-before.webp)

Video: [gm-first-run/desktop-1366/gm](media/before/gm-first-run/desktop-1366/gm/video.webm) @ 00:01

**Observed:** The rail is about 48-52 px wide. "Select / Move" wraps over three lines and clips, and "Regio", "Temp", "Meas", "Place token", "Snap: cell cente" and "Cente on my token" are cut at the right edge ("Snap / to / grid" wraps over four lines). The rail runs past the bottom: at 1366 only down to "Snap: cell cente" (no emotes), on iPad landscape it ends at "Cen" behind the status bar, and on android "Snap" is cut by the status bar; no scroll cue. "Center on my token" is greyed with no reason given.  **Fix:** use icons with accessible names and tooltips (or short labels), let the rail scroll with a fade at its end, and give the disabled 'Center on my token' a reason (for example 'No token in this scene').

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-04: Default dock arrangement gives an empty Chat half the dock and squeezes the working panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-first-run-04 before](screenshots/gm-first-run-04-before.webp)

Video: [gm-first-run/android-tablet/gm](media/before/gm-first-run/android-tablet/gm/video.webm) @ 00:02

Checked on: desktop-1366 (gm-first-run check run).

**Observed:** After Settings opens, the right dock splits evenly between Chat (empty message area) and Settings. The Chat half is empty while Settings is cut off (Settings header at y 344 on android, visible content ends at 608; at 1366 Settings starts at y=388 of 768 and shows about 350 px). Opening a panel does not replace or enlarge the existing one. At 1366 the Chat panel (about 650 px wide) is wider than the stage's visible work area share.  **Fix:** change the default arrangement: open a new panel as a tab in the same group or at full dock height when the viewport is under about 700 px high, or collapse an empty Chat. [proposal](findings/gm.md#p-gm-first-run-04)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-05: Empty stage and empty Chat give no guidance on the next task

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![gm-first-run-05 before](screenshots/gm-first-run-05-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:01

**Observed:** After creating the world the stage is a black or empty grid with only two overlay controls ("Ghost other levels", "See all"), and the Chat panel is blank. Nothing says to add a scene or token; the tour card says "The scene is drawn here" over a black box.  **Fix:** add empty states to Stage and Chat that point at the next GM task ("No scene yet. Open Panels > Scenes") with one primary action.

**Resolution:** `533cc9ba`: an empty viewed scene is named on the stage. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-first-run/{profile}/gm/12-see-tour-offer): the stage reads "This scene is empty" with an Open Scenes button and Chat reads "No messages yet". On ipad-portrait the tour offer card covers the left half of the stage sentence (see Final walk: new findings).


#### gm-first-run-06: The world is shown by its id in the top bar, and Pause game wraps in portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-06 before](screenshots/gm-first-run-06-before.webp)

Video: [gm-first-run/ipad-portrait/gm](media/before/gm-first-run/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** The top bar reads "shadowcat world <uuid>" (for example "world 6c712c8f-c0c4-4499-84db-32f4c3e9fdbd" at 1920); the name typed at step 09 ("First Run World" on iPad and android) appears nowhere. In ipad-portrait the id is truncated with an ellipsis and "Pause game" wraps to two lines with its first line touching the top edge.  **Fix:** show the world name with the id as a tooltip or secondary text; keep 'Pause game' on one line (nowrap, shorter label or icon at narrow width).

**Resolution:** `3a8848ba`, `d0198122`, `8f44646f`: the top bar shows the world's display name, and on narrow widths it collapses and the pause control is one icon toggle. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-07: Tour copy assumes a mouse and the step 2 spotlight misses the vision control

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-07 before](screenshots/gm-first-run-07-before.webp)

Video: [gm-first-run/ipad-portrait/gm](media/before/gm-first-run/ipad-portrait/gm/video.webm) @ 00:04

**Observed:** Tour step 1 says "Drag the empty background to pan and use the mouse wheel to zoom", which does not apply on touch (pinch). In step 2 ("Vision mode") the spotlight does not frame the vision control: in portrait it still outlines the whole stage and in landscape it outlines an unlabelled box (x 396 to 623, y 40 to 150) overlapping "Ghost other levels" and only partly including "See all". On android the "Done" button looks lighter than Next in step 13.  **Fix:** input-aware wording ("Drag to pan, pinch or use the wheel to zoom"); frame the "See all" select in step 2; make Done as prominent as Next.

**Resolution:** `b3281787`, `b3931a83`: the tour wording no longer assumes a mouse, the GM view controls are grouped, and the tour scrim is drawn as four boxes around its target. Confirmed in the after walk (verification-gm.md). Final walk: confirmed by picture on ipad-landscape and android-tablet (final/gm-first-run/{profile}/gm/13-start-tour, 14-tour-next-1, 15-tour-next-2 on android-tablet): step 1 reads "Drag to pan. Pinch or use the mouse wheel to zoom.", step 2 rings the See all control with the scrim dimmed around it. ipad-portrait step 2 was seen; its step 1 picture was not opened.

#### gm-first-run-08: Form controls look unstyled and inconsistent: native serif selects, large white radios, tiny composer field

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-08 before](screenshots/gm-first-run-08-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Selects ("Myself", "Roll mode", "See all", "Language en", "Theme Slate (dark)", "Frame-rate cap Uncapped") use a small serif browser font beside sans buttons; the language shows as the code "en"; label+control rows align raggedly. On touch the Language and Theme selects are about 18 px tall on android, the Performance radios (Auto, Mobile, Balanced, Quality) render as 44 px white circles wrapping onto two lines in portrait, and the message field is squeezed (about 68 px wide in iPad portrait, a narrow 44 px field on android) with a faint "Message #General" placeholder; the disabled Send is low contrast. Entry screens use full-width styled inputs, so Settings is inconsistent.  **Fix:** inherit font-family on form controls, style selects and radios with the theme tokens, show language names, align the label column, minimum 44 px height on touch, give the composer more width.

**Resolution:** `73625e3a`, `8a6afa69`: selects, radios and text inputs share one themed control recipe with the app font and a 44 px touch height, and disabled fields look disabled. Settings builds each language option's label with `Intl.DisplayNames`, so the language shows by name. `698a3845`, `51e07c8d`: the chat message field takes its own row on a narrow composer. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-09: Admin password field and Create admin button are covered by the estimated keyboard

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

![gm-first-run-09 before](screenshots/gm-first-run-09-before.webp)

Video: [gm-first-run/android-tablet/gm](media/before/gm-first-run/android-tablet/gm/video.webm) @ 00:00

**Observed:** At step 3 the keyboard estimate starts at y 371 and the focused password field (bottom 383.9) is partly under it; the Setup token field and Create admin button are fully under it. The page did not scroll (scrolled false). The keyboard is an estimate, not a real keyboard. iPad profiles reported covered=false.  **Fix:** scrollIntoView the focused field; reduce top padding of the card (it starts at y 65 with a two-line heading).

**Resolution:** `1fbc7bfa`: a focused setup field scrolls to the top, above the keyboard. Final walk: confirmed by picture on android-tablet, the profile the finding names (final/gm-first-run/android-tablet/gm/03-type-admin-password-keyboard): with the estimated keyboard band drawn, the focused password field, the Confirm field, Setup token and Create admin all sit above it. The field is scrolled so its top edge touches the top and its Password label is out of view. The keyboard is the walk's estimate, not a device.


#### gm-first-run-10: The worlds screen breaks the card layout and gives Create and Join equal weight

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-10 before](screenshots/gm-first-run-10-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:00

**Observed:** Admin setup, welcome and login are a centred card (x 785-1135 at 1920, 352 px on android) but "Your worlds" is a bare left-aligned column (x=720 at 1920, x=272 on android) with no card and a large gap before "No worlds yet.". The two rows (create, join with code) have unequal button widths, both solid blue, and the inputs use placeholders as labels. On iPad the lower 55 percent of the screen is empty.  **Fix:** reuse the card, make Create world the primary button and Join with an invite code secondary, align button widths, add real labels.

**Resolution:** `06140bab`, `af2e1222`, `6403b471`, `8027ea3f`, `a73797b7`: the entry screens share one centred card layout, the world list card keeps its rows, delete and invite inside the card, and the login card title is the task heading. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-11: Admin card heading wraps with large leading, and the setup token field is unexplained

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-11 before](screenshots/gm-first-run-11-before.webp)

Video: [gm-first-run/android-tablet/gm](media/before/gm-first-run/android-tablet/gm/video.webm) @ 00:00

**Observed:** "Create the admin account" wraps to two lines with a line height of about 48 px and about 70 px between heading and first label while labels sit 8 px above fields. "Setup token (if required)" is shown to every admin with no hint where a token comes from. The login heading is the lowercase product name "shadowcat" with no hint that this is the admin account just made. Label text and placeholders are low-contrast grey on dark. The welcome Continue step adds a click without extra information.  **Fix:** tighten heading leading, add a helper line for the token, raise label contrast.

**Resolution:** `6403b471`: the login card title is the task heading and its error line is reserved. `10745bb8`: Setup and the change-password form use a show or hide password field. `ee095ce2`, `fe446734`: placeholders take the audited muted text colour and the label token is 14 px. The token field's help text and its "(if required)" wording were not re-checked after the fix. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-12: Tour offer and hint cards cover the tool rail

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-first-run-12 before](screenshots/gm-first-run-12-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:01

**Observed:** The "Take a quick tour?" card sits at the lower left over the tool rail (hides "Snap to grid", "Snap: cell center", emotes); the hint "You can take a tour any time" does the same, and the step-1 tour card overlaps the stage border with the dim overlay darkening the chat controls. The page behind is not dimmed on iPad.  **Fix:** anchor the offer and hint to the bottom centre or right, clear of the rail.

**Resolution:** `b1281dac`: the tour offer and hint start right of the tool rail. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-first-run/{profile}/gm/12-see-tour-offer): the offer card starts right of the tool rail. Measured live (run final-live): the card is 240x178 at (65,100), clear of the rail, and overlaps only the stage canvas, no button, input or tab, on all five profiles. The rail is cut at the bottom on the 640 px profiles in the picture; see rest-panels-02 for the rail scrolling.


#### gm-first-run-13: Chat controls use the primary blue for every control, weakening hierarchy

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![gm-first-run-13 before](screenshots/gm-first-run-13-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:01

**Observed:** All, General and GM tabs, the gear and @doc share the same filled blue as primary buttons; the active tab All is distinguished only by bolder text, and the disabled Send is dim and low contrast, competing with the blue filters.  **Fix:** use a neutral fill for inactive filter chips and the accent only for the selected one.

**Resolution:** `a02af1af`: the bare button is quiet and only the main action of a view is primary; the chat filters are tabs with a selected state and `4b7f220e` moves message actions into a context menu. The composer's Send button explains why it is disabled (`disabledReason` in `Composer`), and a disabled button takes the audited muted text pairing (the `button:disabled` rule in the shared stylesheet); the on-screen contrast of the disabled Send was not re-measured. Confirmed in the after walk (verification-gm.md).

#### gm-first-run-14: Create world gives no visible wait state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-first-run-14 before](screenshots/gm-first-run-14-before.webp)

Video: [gm-first-run/desktop-1366/gm](media/before/gm-first-run/desktop-1366/gm/video.webm) @ 00:01

**Observed:** run.json records 424 ms (1920), 623 ms (1366) and 441 ms (android) between the tap and the shell appearing: above 0.1 s, below 1 s. No intermediate screenshot shows a busy state.  **Fix:** disable the button and show "Creating..." while waiting.

**Resolution:** `d5a31aa9`: Create world disables and reads Creating... while it runs. Final walk: confirmed by live measurement on all five profiles (run final-live, data/{profile}/first-run.json): Create world reads "Creating..." and is disabled 4-16 ms after the press, and the stage is visible 134-419 ms after it. No step picture can show the busy state.


#### gm-first-run-15: Touch targets sit near the lower bound

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-portrait, ipad-landscape |

![gm-first-run-15 before](screenshots/gm-first-run-15-before.webp)

Video: [gm-first-run/ipad-portrait/gm](media/before/gm-first-run/ipad-portrait/gm/video.webm) @ 00:00

**Observed:** Text fields measure about 39 px high (Username y 269 to 308), buttons about 42 px and launcher rows about 36 px apart: above the WCAG 2.2 minimum of 24 px, below the 44 pt Apple guidance.  **Fix:** raise control height to 44 px on coarse pointers.

**Resolution:** `ff0f2ee6`: every control gets a 44 px touch hit area on a coarse pointer. Confirmed in the after walk (verification-gm.md).

### Functional bugs

#### gm-first-run-BUG-01: The Settings panel does not scroll, so account, Members and invite controls cannot be reached

| Severity | Status | Profiles |
|---|---|---|
| Blocker | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-first-run-BUG-01 before](screenshots/gm-first-run-BUG-01-before.webp)

Video: [gm-first-run/desktop-1920/gm](media/before/gm-first-run/desktop-1920/gm/video.webm) @ 00:02

Checked on: desktop-1366 (gm-first-run check run).

**Observed:** Settings content is about 4,478 px inside a 308 px container and a wheel changed no scrollTop (measured directly); steps 18, 19 and 22 are blocked as offscreen on desktop-1920, desktop-1366 and android-tablet. The same defect underlies gm-first-run-01, the panel clipping finding in gm-scene-prep and the Audio finding in gm-session-combat-audio.  **Steps to reproduce:** Complete the flow to step 17 at 1366x768 or 1920x1080, open Panels > Settings, and try to reach Members (wheel over the panel).  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** `516656d3`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-gm.md).

## gm-scene-prep: Create a scene, set map and grid, draw walls, regions and lights, place tokens

### Strengths

- The Panels launcher opens panels almost instantly (62-124 ms against a floor of about 7 ms) and lists them with icon plus plain label in generous rows. Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/06-open-launcher.png; run.json steps 6-10 (desktop-1920, desktop-1366, android-tablet).
- The Scenes panel states status plainly: thumbnail, name, Active and Viewing badges, four labelled actions, a highlighted selected row, and the banner "Viewing a scene other than the active one." with a "Follow active" escape. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/09-view-scene.png; docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/10-open-scene-config.png
- The selected tool gets a strong filled accent (Wall, Region, Light, Place token), so the active tool is obvious and tool buttons are tall enough for touch. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/14-choose-wall-tool.png; docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/20-choose-light-tool.png
- Wall drawing gives a live red preview and light placement a radius ring and marker at once; placed token art shows on the grid with a white ring and the picked asset is outlined in blue. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/15-draw-wall-1.png; docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/21-place-light.png; docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/31-place-token-art.png; docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/30-pick-token-art.png
- The asset picker states the next step: "Pick an asset, then click the map to place a token." Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/29-open-asset-browser.png
- The login card is clean (labelled fields, full-width primary Log in); layout shift is nil after the first load (login CLS 0.033-0.061, world entry about 0.0003-0.0008, others 0) and tap feedback is steady (76-474 ms). Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/01-open-app.png; run.json steps 1 and 5.
- In iPad landscape chat, scenes and stage sit side by side with the composer fully legible. Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/05-enter-world.png

### Findings

#### gm-scene-prep-01: Docked panels stack in squeezed slots, clip their content without scrolling, and hide the background picker, grid size and actor list

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-01 before](screenshots/gm-scene-prep-01-before.webp)

Video: [gm-scene-prep/desktop-1366/gm](media/before/gm-scene-prep/desktop-1366/gm/video.webm) @ 00:02

**Observed:** Each newly opened panel (Scenes, Game settings, Actors, Assets) is placed under or over the one above and cuts it mid-row: the Scene 2 row is half hidden behind the Game settings header; by step 29 on android Scenes, Game settings and Actors show only their heading with zero body; Actors shows one row; Assets shows only the folder column and first filter row; Movement model is cut at "Engine default". No scrollbar or fade shows more content. Steps 11 (pick-background, covered by div.dv-sash on ipad-landscape; hidden at 1366 and android), 12 (choose-crypt-map, covered by div.dv-sash on ipad-portrait), 13 (set-grid-size, offscreen on every profile) and 25 (select-actor, offscreen on every profile) were blocked, so the map background, grid size and token selection cannot be done from the screen as rendered. The walk script wheels inside a scrollable ancestor when one exists, so these Chromium offscreen blocks mean the panel offered no working scroll; this is observed, and the earlier "if it scrolls, downgrade" hedges are dropped (on iPad the overlap by dv-sash is visible without scrolling, and iPad scroll questions are not counted).  **Fix:** give each docked panel a minimum body height and an overflow-y auto body with a visible scrollbar (or let the dock column scroll), so a panel opened from the launcher is usable at 640 px height.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-gm.md). Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-scene-prep/{profile}/gm/31-select-actor): Chat, Scenes, World Settings and Actors are tabs of one group and the steps that were blocked (pick-background, choose-crypt-map, select-actor) run on all five. Measured live (run final-live2): the Actors list shows 3 of 3 rows in a 156 px list and the enclosing panel slot scrolls (scrollHeight 1414-1642 against 246-472 px); the harness may hide scrollbars, so scrollbar width 0 is not evidence.

#### gm-scene-prep-02: "Configure" opens a "Game settings" panel that does not name the scene and hides its per-scene fields

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-02 before](screenshots/gm-scene-prep-02-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:06

**Observed:** Tapping Configure on Scene 2 opens a panel titled "Game settings" with "Movement restriction", "Movement model", "Explored-fog pooling" and a bare "Engine default" line under each setting. The panel does not say which scene it edits; the per-scene section (background, grid size) sits further down. Settings write on change with no saved indicator. The "Engine default" caption has no visual link to its control and the "Game settings" and "Scenes" headings repeat their tab titles.  **Fix:** title the opened section "Scene 2 settings" with the scene name, scroll to and highlight the per-scene section, put the "Engine default" note inline as helper text, drop the repeated headings, and add a saved indicator.

**Resolution:** `368b3529`, `8419f3ad`: Configure opens the scene category, the section names the scene, and the landed section is highlighted. Fixed after the final walk: the walk and a live measurement (run final-live2) found the named section below the fold on desktop-1366 and android-tablet (scrollTop stayed 0). `e2cd892a`: the settings section a request landed on scrolls into view. Measured after the fix (run final-fix3): the section heading is in view on all five profiles (scrollTop 336, 360, 251, 297 and 297 on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet). The walk's pictures confirmed the section on desktop-1920, ipad-portrait and ipad-landscape (final/gm-scene-prep/{profile}/gm/10-open-scene-config). No saved indicator was seen.


#### gm-scene-prep-03: Default arrangement gives Chat half the screen, leaving a small stage and the right dock squeezed

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-03 before](screenshots/gm-scene-prep-03-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:01

**Observed:** At 1920 the stage gets about 935 px and Chat the full right half with a large empty body; at 1366 the stage is about 660 px wide; on android (1024x640) the map area is x 53-540 (about 485 px, under five cells at the 100 px grid) while Chat fills the rest; in ipad-portrait the stage is about 390 px in an 834 px screen, the map is cropped at the right edge, and an empty Chat takes the top half of the right column with Scenes and Game settings squeezed below. Walls, regions, lights and token targets therefore fall under a panel or outside the visible stage; no pan or zoom control is visible in the screenshots. The wall, light and token work happens in this small area while the tool rail scrolls.  **Fix:** default scene-prep layout with the stage larger and Chat narrower or collapsed; on touch tablets stage-first with panels as a collapsible drawer; in portrait stack the stage above the panels. [proposal](findings/gm.md#p-gm-scene-prep-03)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-04: Tool rail labels are clipped, wrapped and cut at the bottom

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-04 before](screenshots/gm-scene-prep-04-before.webp)

Video: [gm-scene-prep/ipad-landscape/gm](media/before/gm-scene-prep/ipad-landscape/gm/video.webm) @ 00:08

**Observed:** The rail is about 48-52 px wide. "Select / Move" wraps over three lines and loses its top and bottom; "Place token", "Temp", "Meas", "Regio", "Snap: cell cente" and "Center on my token" are cut at the edge, so a user cannot tell Template from "Temp" or Measure from "Meas". The rail runs past the bottom of the viewport (portrait: the thumbs-up emote is cut by the status bar; landscape stops at "Center on").  **Fix:** short labels with icons (accessible name and tooltip or label on press), or a wider rail; never clip.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-05: Per-tool options (region behaviour, light radius, asset picker) are crammed into the narrow tool rail

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-scene-prep-05 before](screenshots/gm-scene-prep-05-before.webp)

Video: [gm-scene-prep/desktop-1920/gm](media/before/gm-scene-prep/desktop-1920/gm/video.webm) @ 00:07

**Observed:** Per-tool options render inside the same 50 px column. The region behaviour select shows "impas" or "impass" clipped, its open list is wider than the strip, and it lists raw identifiers (terrain, impassable, arrest, ambient_light). Light fields "Enabled / Intensity / Bright radius (cells) / Dim" wrap one word per line. The asset picker hint "Pick an asset, then click the map to place a token." is a 10-line ragged column, the primary button reads "Brow", thumbnails are about 40 px with no names, and the text says "click" on a touch device. The rail scrolls internally (step 18 scrolled true), so the options push the tool buttons off the top and the behaviour select sits at the far end.  **Fix:** give each option a full label and fixed input width, show human labels ("Ambient light"), widen the select, use "tap" wording on touch; at minimum stop clipping labels. Moving the options to a separate panel would be a big change and is not proposed here.

**Resolution:** `b81fad04`, `91daa8a3`: tool options and the selection inspector move into dockable panels instead of the rail. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-06: The rail is one undifferentiated list of tools, snap toggles, a disabled action and emotes

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-06 before](screenshots/gm-scene-prep-06-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** Select, Place token, Draw, Template, Measure, Ping, Wall, Region, Light, FX, Snap to grid, Snap: cell center, Center on my token (greyed) and then emote faces, "Custom" and "Send emote" form one list that runs past the viewport. At 640 px only the first ten show, so Light needs scrolling (step 20) and earlier tools disappear above the fold. Snap toggles look identical to tools, so on/off state is not legible.  **Fix:** group tools, snapping toggles and emotes into separate sections with separators or headings (or a secondary panel), and show toggle state. [proposal](findings/gm.md#p-gm-scene-prep-06)

**Resolution:** `b81fad04`, `b8a4144e`, `9b213ae7`: tool options move to their own panel and the emote palette leaves the rail, so the rail holds the tools. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-07: A scene cannot be named; it stays Scene N

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | approved | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-07 before](screenshots/gm-scene-prep-07-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:02

**Observed:** The new scene appears as "Scene 2" with a generic map icon and there is no rename control in the visible UI. Run note: "name-scene: no such control; a scene shows as Scene N".  **Fix:** add an inline rename in the scene row. [proposal](findings/gm.md#p-gm-scene-prep-07)

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). Inline rename on each scene row (a scene is named Scene N only).


#### gm-scene-prep-08: A newly viewed scene or a newly entered world is a blank black stage with no empty state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-08 before](screenshots/gm-scene-prep-08-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:02

**Observed:** After entering the world or viewing the new scene the stage is black with a faint grid and no message ("No map yet", "Open Scenes", a Configure shortcut). The only explanation is the small "Viewing a scene other than the active one" line in the list.  **Fix:** centred empty-state hint ("No scene in view. Open Scenes.") with a Configure shortcut.

**Resolution:** `533cc9ba`: an empty viewed scene is named on the stage. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-scene-prep/{profile}/gm/09-view-scene or 10-open-scene-config): a viewed new scene reads "This scene is empty" with an Open Scenes button. It offers no Configure shortcut, which this Resolution does not claim.


#### gm-scene-prep-09: Enter world and tool switches take 0.5 s to 1 s with no progress or pressed state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-09 before](screenshots/gm-scene-prep-09-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** feedbackMs minus floor (about 6-8 ms): enter-world 609 / 552 ms (desktop), 541 (android), 1024 (ipad-portrait) and 1047 (ipad-landscape), the last two at or above the 1 s guide; configure-region 538 / 549 (desktop), 713 (android); choose-place-tool 551 / 752 (desktop), 346 (android); pick-token-art 505 / 814 (desktop), 757 (android); Light tool 489 ms (android); wall drags 958 and 891 ms at 1920 (drag duration may be counted). The screenshots show only the final state, so whether a progress indicator existed during the iPad wait is unverified; nothing visible shows progress after Enter world or on the rail.  **Fix:** add an instant pressed state on the tapped control and a loading indicator after Enter world; investigate the cost of switching tools and opening the asset picker.

**Resolution:** The pressed state and the Connecting... label are in the code (`button:where(:active:not(:disabled))` in the shell stylesheet, the connecting label in `App.svelte`); the tool-switch time is emulator timing with no product cause found. Final walk: confirmed by live measurement on all five profiles (run final-live2, data/{profile}/gm-prep.json): a mouse press (a stand-in for touch :active) scales the button to .985, "Connecting..." shows 5-15 ms after the click, and the stage appears at 130 ms (desktop, android-tablet) and 380-450 ms (iPads). The walk's enter-world feedback is 272-405 ms on every profile.


#### gm-scene-prep-10: Portrait top bar is cropped and shows a raw world UUID

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, android-tablet |

![gm-scene-prep-10 before](screenshots/gm-scene-prep-10-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** In ipad-portrait "Pause game" wraps to two lines and is cut at the bar's top edge, the presence avatars ("U", "U", "U") are cut at the right edge, and the world id is truncated with an ellipsis; landscape shows all of it. On android the bar shows "world 00f777a5-1bba-4036-b700-f07e9c19f6a5" and three identical "U" avatars.  **Fix:** no-wrap labels, show the world name instead of the id, collapse avatars into a count or distinct initials.

**Resolution:** `3a8848ba`, `d0198122`, `8f44646f`: the top bar shows the world's display name, and on narrow widths it collapses and the pause control is one icon toggle. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-11: Portrait chat composer is crushed to a sliver

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait |

![gm-scene-prep-11 before](screenshots/gm-scene-prep-11-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** The message field is about 30 px wide with the placeholder wrapping as "Me ssa"; two selects and "@doc" take the room. Landscape shows a full field.  **Fix:** give the field flex-grow priority or wrap the selects to a second row.

**Resolution:** `6f4476d8`, `698a3845`, `51e07c8d`: the chat composer's controls wrap so Send stays on screen and the message field keeps its own row. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-12: Scene row actions wrap raggedly and the scene name breaks in portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait |

![gm-scene-prep-12 before](screenshots/gm-scene-prep-12-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:06

**Observed:** Activate, View, Configure and Levels break across two lines with "Levels" alone on line 2; Scene 2 wraps as "Scene / 2" beside the actions; the inline background chooser makes the row taller than its slot. Landscape fits on one line.  **Fix:** name on its own line; actions in a fixed 2x2 grid or a single row.

**Resolution:** `6668898e`: scene rows are compact with a context menu, so their actions no longer wrap. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-13: Creating a scene gives little confirmation

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-13 before](screenshots/gm-scene-prep-13-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:02

**Observed:** After "New scene" the new row appears at the bottom (partly at the panel edge on android) with no highlight or toast, the stage keeps showing Scene 1 (with its tokens and walls) and the Scene 2 row has a generic icon and no hint that it is empty; the user must work out that View is the next step. create-scene took 298 ms (iPad portrait).  **Fix:** scroll to and briefly highlight the new row and offer "View it now".

**Resolution:** `368b3529` (the new scene scrolls into view and is highlighted), `8e90a352` (a created notice with a View button). Fixed after the final walk: the walk showed the notice reading "Scene 3 created" beside a row named "Scene 2" on all five profiles. `a98cd888`: the notice names the scene by the index read before the optimistic create lands. Measured after the fix (run final-live2): before [Synthetic Keep], after [Synthetic Keep, Scene 2], notice "Scene 2 created  View", a fresh ring on the new row; a third create reads "Scene 3 created", on all five profiles. The new row is outlined and in view (final/gm-scene-prep/{profile}/gm/08-create-scene). The notice stays about 14-15 s and covers launcher items (see Final walk: new findings).


#### gm-scene-prep-14: After placing a light there is no visible way to set its radius

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape, desktop-1920, desktop-1366 |

![gm-scene-prep-14 before](screenshots/gm-scene-prep-14-before.webp)

Video: [gm-scene-prep/ipad-landscape/gm](media/before/gm-scene-prep/ipad-landscape/gm/video.webm) @ 00:10

**Observed:** The default light ring (about 4 cells) is wider than the visible stage and cut at the edge or panel; no handle, inspector or hint shows; the radius field is off-screen in the rail (step 22) so the radius cannot be seen being edited and step 22 is identical to step 21 on iPad landscape. The run note says the stage host exposes no light-radius attribute.  **Fix:** show a radius readout and handle after placing, or keep the radius field visible beside the light.

**Resolution:** `b81fad04`, `1481da57`: tool options and the selection inspector live in dockable panels, and the selected light's reach rings follow its radius edits. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-15: A destructive Delete button sits a finger-width from the world entry button

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

![gm-scene-prep-15 before](screenshots/gm-scene-prep-15-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:01

**Observed:** On the worlds page a red-outlined "Delete" button is about 8 px from the "Synthetic Test World (gm)" button that enters the world. The run did not tap Delete, so any confirmation is unverified.  **Fix:** more separation and a confirmation step.

**Resolution:** `d5a31aa9` (more space between the world button and Delete), `bf5257c7` (Delete moves into a row menu; the typed-name confirmation is unchanged). Final walk: confirmed by picture on desktop-1920, ipad-portrait and android-tablet (final/gm-scene-prep/{profile}/gm/04-log-in): no Delete beside the world button; a "..." trigger sits apart from it. The walk did not open the row menu or the typed-name confirmation. The trigger is a small dim glyph (see Final walk: new findings).


#### gm-scene-prep-16: Native selects use a serif font and differ from the themed controls

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-scene-prep-16 before](screenshots/gm-scene-prep-16-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** "Myself", "Roll mode", "See all", "visible", "grid-stepped" and the composer placeholder render in a small serif face; the chat selects are light grey native-looking, "Movement restriction" is a small white select, "See all" a dark variant; the Game settings heading and text start at x=539 flush with the panel edge while Scenes content is inset at x=543.  **Fix:** font-family: inherit on form controls, one select style, one panel inset.

Fixed: selects inherit the app font and share one control recipe with text inputs (surface, border, chevron, height), and every panel slot shares one inset.

**Resolution:** `73625e3a`, `d55a86a1`: selects, fields and choice controls share one themed control recipe, and short lists use the app dropdown. Confirmed in the after walk (verification-gm.md).

#### gm-scene-prep-17: Disabled "Center on my token" gives no reason

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-portrait, ipad-landscape |

![gm-scene-prep-17 before](screenshots/gm-scene-prep-17-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:02

**Observed:** The button is faded to low contrast with no explanation of why it cannot apply.  **Fix:** add a tooltip or inline reason ("You have no token in this scene").

**Resolution:** `d1b40789` gives Center on my token a disabled reason (`46e88b8f` is the shared tap-to-explain rule it uses). Final walk: confirmed by live measurement on all five profiles (run final-live, data/{profile}/gm-a.json): the disabled Center on my tokens button is aria-disabled and 44x44 with icon contrast 12.21:1; Enter on it shows the reason "You have no token on this scene to center on." (role status, contrast 10.85:1, gone after 3.3 s). Tab did not reach it in 40 presses from the tool buttons; arrow keys did (the rail is a roving group). The button has no aria-describedby. No walk step taps it.

#### gm-scene-prep-18: Low-contrast text on dark

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-scene-prep-18 before](screenshots/gm-scene-prep-18-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:01

**Observed:** The chat "Message #General" placeholder, the greyed "Center on my token" button and the "(gm)" suffix on the world row look dim. These are visual estimates, not measured ratios.  **Fix:** measure against 4.5:1 and lift the greys with existing tokens.

**Resolution:** `6b3d8d0f`, `a91e6f4a`, `ee095ce2`: the muted text pairings are audited, the dark link colour is lightened, a field edge token is added and placeholders take the audited muted colour. Fixed after the final walk: a live measurement (run final-live) found the "(gm)" role suffix on the world button at 1.64:1. `e91a3977`: small text in a primary button takes the on-accent colour. Measured after the fix (run final-live2, all five profiles): 4.66:1 on slate-dark, 6.37:1 on slate-light and 8.77:1 on contrast-dark. Login labels measure 5.24:1 and the Sign in label 4.66:1. The chevron on the same button stays at 1.64:1 (see Final walk: new findings).

#### gm-scene-prep-19: Scene row buttons are slightly under 44 px tall

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-scene-prep-19 before](screenshots/gm-scene-prep-19-before.webp)

Video: [gm-scene-prep/android-tablet/gm](media/before/gm-scene-prep/android-tablet/gm/video.webm) @ 00:02

**Observed:** Activate, View, Configure and Levels measure about 42 px tall (estimated by eye, not measured); rail buttons are about 44 px wide. They pass the WCAG 2.2 AA 24 px minimum.  **Fix:** raise to 44 px on coarse pointers.

**Resolution:** `ff0f2ee6`, `6668898e`: every control gets a 44 px touch hit area on a coarse pointer, and scene rows use compact rows with a menu. Confirmed in the after walk (verification-gm.md).

### Functional bugs

#### gm-scene-prep-BUG-01: The map background disappears between set-grid-size and choose-wall-tool (suspected, unverified)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | ipad-portrait, ipad-landscape |

![gm-scene-prep-BUG-01 before](screenshots/gm-scene-prep-BUG-01-before.webp)

Video: [gm-scene-prep/ipad-portrait/gm](media/before/gm-scene-prep/ipad-portrait/gm/video.webm) @ 00:08

**Observed:** In steps 09-13 the viewed scene shows tan tiles; at step 14 (wall tool) the tiles are gone and only a dark empty grid remains, on ipad-portrait and ipad-landscape. The two preceding actions were blocked (step 12 or 11; step 13), so no successful tap should have cleared it. Possible causes (unverified): a 'No background' tap that fell through, or the stage re-rendered on scene view. Major if confirmed. Comparison shots: ipad-portrait 13-set-grid-size.png vs 14-choose-wall-tool.png and the ipad-landscape pair.  **Steps to reproduce:** Log in as gm, enter the world, open Scenes, tap New scene, tap View on Scene 2, tap Configure, then tap the Wall tool. Observe the stage.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** `3dd6e002` (a scene's size follows its background picture), `249a22e2`, `f00f3b9f` (bounds follow the drawn picture and a grid change).


## gm-session-table: Run the table: activate a scene, move tokens, ping, chat and roll

### Strengths

- Scene activation gives a clear, immediate state change: the badge flips from "Viewing" to "Active", the map appears (red scene border on iPad) and Activate greys out; feedback 61-71 ms on desktop and android, 250-315 ms on iPad. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/08-activate-keep.png; docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- The Scenes panel explains the state ("Viewing a scene other than the active one.") and offers "Follow active" next to it. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/07-open-scene-browser.png
- Moving a token is direct (select, drag) and the result is unambiguous: a yellow selection ring, the name label "Mock Hero A" and the token moved 3 cells. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/11-drag-hero-a.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/10-select-hero-a.png
- The active tool is a filled blue button (Select / Move, then Ping). Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/10-select-hero-a.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/14-choose-ping.png
- Chat and dice are fast (41-223 ms) and legible: the roll card shows formula, large total and die chip, and the composer keeps a strong focus ring with Send dimmed while empty. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/19-send-roll.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/17-send-message.png
- Ping gives visible stage feedback: a dot that grows into a ring. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/15-ping-stage.png
- Grid, walls and tokens are high contrast against the tan map and the dark chrome stays out of the way. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1366/gm/08-activate-keep.png
- The launcher is a single-column icon plus label list and the login and worlds screens are clean with a visible focus ring. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/06-open-launcher.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/04-log-in.png

### Findings

#### gm-session-table-01: The chat composer drifts down the panel and is clipped by the Scenes panel once messages arrive

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-01 before](screenshots/gm-session-table-01-before.webp)

Video: [gm-session-table/desktop-1366/gm](media/before/gm-session-table/desktop-1366/gm/video.webm) @ 00:07

**Observed:** With an empty chat the composer sits directly under the tabs (y 136 at step 5 on desktop, about 160 on iPad); after each message it moves below the messages (y 276 at step 17). After the roll the roll card ends at the Scenes panel edge and the composer (selects, input, Send) is cut in half or gone: desktop-1366 step 19 and desktop-1920 step 19 (Myself / Roll mode half visible, Send cut), ipad-portrait (composer cut at y 580-600), ipad-landscape (composer vanished, roll card cut mid-row) and android (roll header half visible, composer gone). The GM cannot read the roll or send again without a scroll gesture and nothing shows there is more below. layoutShift reports 0 for step 17, so the metric does not capture the move. (iPad WebKit cannot scroll in this tool, so chat-list scrolling there is not counted.)  **Fix:** pin the composer to the bottom of the chat panel, make only the message list scroll with a visible scrollbar, and scroll to the newest message after send; give the default Chat panel a larger share of the right column than the Scenes panel.

**Resolution:** `6f4476d8`, `698a3845`, `516656d3`: the composer's controls wrap and the panel scrolls inside its group, so the composer stays in view and is not clipped by the Scenes panel. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-02: In portrait and on the tablet the message field collapses to a sliver between the selects and buttons

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait, android-tablet |

![gm-session-table-02 before](screenshots/gm-session-table-02-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:09

**Observed:** The textarea is squeezed between the Myself and Roll mode selects and the @doc and Send buttons to about 30 px wide on ipad-portrait (about 125 px on android, in a 52 px box). The placeholder wraps as "Me / ssa", "Synthetic session message." wraps to about 6 lines of 3-4 characters on iPad (3 lines on android) and "/roll 1d20+3" to 3 lines, stretching the row to about 140 px. The user cannot read what they type. The selects have no label saying what "Myself" or "Roll mode" mean.  **Fix:** put the text field on its own full-width row above the audience, roll mode, @doc and Send controls whenever the panel is narrower than about 600 px; give the field the remaining width; label the selects.

**Resolution:** `6f4476d8`, `698a3845`, `51e07c8d`: the chat composer's controls wrap so Send stays on screen and the message field keeps its own row. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-03: The default arrangement gives the stage under half the width, clips the map and leaves the right column mostly empty

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-03 before](screenshots/gm-session-table-03-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:03

**Observed:** At 1920 the stage spans x 55-987 and the right column is 930 px wide, mostly empty dark space below the chat inputs (y 190-540) and the scenes list; at 1366 the stage is about 655-710 px wide; on ipad-portrait the stage is about 390 px (47 percent) with the grid cut at the right edge (6 columns visible) and about 470 px of empty chat above the Scenes panel; on ipad-landscape the stage is about 570 of 1194 px and also cut; on android it is about 485 px, about 7 columns, with the second token cut off by the bottom edge and the label "Mock Hero A" clipped at the right after the drag. The clipped map has no visible scroll, pan or fit-to-view hint, so far cells (for example column 10) are unreachable by touch. The blocked ping step is a walk-script limit (the script does not pan the map); this finding is only the small stage area.  **Fix:** default to a larger stage share and a narrower chat column; in portrait stack panels under the stage or let the panel side collapse; fit the scene to the stage on activation. [proposal](findings/gm.md#p-gm-session-table-03)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-04: The GM cannot pick a player's view: the See as list offers only See all and Preview fog

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-04 before](screenshots/gm-session-table-04-before.webp)

Video: [gm-session-table/desktop-1920/gm](media/before/gm-session-table/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Step 12 (view-as-hero-a) was blocked on every profile because the select offers no player: desktop-1920 reports no option "See as ux-player-a", desktop-1366, android and both iPad profiles report 'the select offers no option ""'; the open dropdown shows only "See all" and "Preview fog". This is a product finding, not a harness issue: the "See as" options list token-level owners, and tokens placed through the UI have no owner, so a GM cannot pick a player's view. As a result clear-vision-view (step 13) was skipped and fog and vision were not exercised on any profile.  **Fix:** list seated players (not only token owners) as See as options, and/or give a token placed through the UI an owner or an assign-owner control, so a GM can preview any player's vision. [proposal](findings/gm.md#p-gm-session-table-04)  **Resolution:** the picker lists every player who owns a token, through the token or its actor; a seated player with no token is not listed (that needs a role on AppContext.members, an export change the owner has not approved).

Checked on: desktop-1920 (gm-session-table check run).

**Resolution:** `cea79e2a`, `16f5ecab`: See as lists every player who owns a token (ownership resolves through the actor), through the app dropdown, sorted by name. Confirmed in the after walk (verification-gm.md). Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-session-table/{profile}/gm/12-view-as-hero-a): the View control reads "See as ux-player-a" and the stage shows that player's fog and vision cone. A seated player with no token is still not listed, as the Resolution says.

#### gm-session-table-05: The stage is blank with no loading or empty state on entering the world, and Chat has no empty text

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![gm-session-table-05 before](screenshots/gm-session-table-05-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:01

**Observed:** After "Enter world" the stage is solid black (1366: a dark grid and one dot; iPad: black) while the toolbar and chat look live, with no spinner, "loading scene" text or "no active scene, open Scenes" hint; the map and tokens appear later (by step 8). The Chat panel shows an empty region with no "No messages yet". When Scenes opens showing Scene 1 as "Viewing" the stage is still black and the row text ("Viewing a scene other than the active one") is jargon. enter-world feedback was 375 / 453 ms desktop and 631 / 646 ms iPad, under 1 s, so a progress indicator is optional; the empty text matters more.  **Fix:** show a loading line on the stage and an empty-state message with an "Open scenes" button for the GM; add an empty hint in the chat.

**Resolution:** `3e9d4466`, `0265bbb9`: the stage reveals the map once its pictures load, with a spinner, and empty panels show an icon and one next step. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-06: Tool rail labels are truncated and the rail overflows the viewport

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-06 before](screenshots/gm-session-table-06-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:00

**Observed:** The rail is about 44-48 px wide; labels are clipped or wrap to three lines: "Select / Move" (clipped to "Select"), "Place token", "Regio", "Temp", "Meas", "Snap: cell cente", "Cente on my token". Items run off the bottom without a scroll cue: at 1366 the rail is cut at "Snap: cell cente", at 1920 the emote buttons are cut, on android "Snap" is cut by the status bar (the fog and vision tool is not visible at all), on iPad landscape "Center on" is cut at y 800 and portrait cuts the emote column. Buttons are about 44 x 40-48 px, at the edge of the touch minimum; row heights are uneven.  **Fix:** icons with accessible names and tooltips, or a wider rail; make the rail scroll with an edge fade so hidden tools are reachable.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-07: All chat actions share one filled blue and the destructive Delete is not distinguished

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-07 before](screenshots/gm-session-table-07-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:12

**Observed:** The channel tabs (All, General, GM), the gear, @doc, Edit, Delete, Change audience and the roll-card buttons all use the same filled blue; the selected tab differs only by bold text. Delete sits about 4 px from Edit under every message with the same colour (a mistouch is easy). Confirmation or undo was not exercised.  **Fix:** secondary style for message actions (hover or focus reveal with a keyboard path), a danger style and a confirm or undo toast for Delete, a clear selected state for tabs (underline or filled pill), and a segmented control for filters.

**Resolution:** `a3d1aca4`: the channel tabs show a selected state. `4b7f220e`: Edit and Delete are items of a message context menu with a delete icon, so the 4 px button gap is gone, and `MessageCard` marks Delete `danger: true` with a danger confirm. The segmented filter control was not re-checked. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-08: The roll card puts GM recalculation controls inline and they dominate the result

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | desktop-1920, ipad-portrait, ipad-landscape |

![gm-session-table-08 before](screenshots/gm-session-table-08-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:12

**Observed:** A 1d20+3 roll shows the formula, "6" large, a boxed "3", then "3" again beside "Reroll this die", "Remove this die", a number spinner or empty dark box (no label) and "Replace this die's face", then three more message buttons; the result takes about 190 px and the controls dominate. The total 6 does not visibly equal 3 + 3, so the relation between the numbers is unclear. Run note: "open-roll-details: no such control; the roll card has no details button". In landscape the card is cut off.  **Fix:** collapse the recalculation controls behind an "Adjust" disclosure or menu, fix the unlabeled slot, and show the breakdown ("3 + 3 = 6"). [proposal](findings/gm.md#p-gm-session-table-08)

**Resolution:** `f119934f`: the roll editor is collapsed, so GM recalculation controls no longer dominate the roll card. Confirmed in the after walk (verification-gm.md).
#### gm-session-table-09: Activating a scene changes it for every player in one tap with no confirmation or undo

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-09 before](screenshots/gm-session-table-09-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:01

**Observed:** One tap on Activate (Active badge after 71 ms on android, 250-315 ms on iPad) changes the scene all players render, with only the badge as feedback: no confirmation, toast or undo, and the GM cannot see what changed for players.  **Fix:** show a toast "Scene 1 is now active for everyone" with Undo.

**Resolution:** `8e90a352` (Activate shows a notice with Undo), `076b03c4`, `7c965409` (an action notice closes after 15 s only when its action has a key; Undo skips a deleted scene). Final walk: confirmed. By picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/gm-session-table/{profile}/gm/08-activate-keep and 12-view-as-hero-a): the notice "Synthetic Keep is now active for everyone" has a close button. The first activation had no earlier active scene, so the walk shows no Undo. Measured live (run final-live2, all five profiles): activating Scene 3 while the Keep is active reads "Scene 3 is now active for everyone  Undo", Undo is 60x44, and pressing it restores the Keep as active and clears the notice. The "Scene N created  View" notice lasts 13.8-14.9 s and covers launcher items (see Final walk: new findings).


#### gm-session-table-10: Scene row buttons wrap raggedly in portrait and the row height changes between states

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait |

![gm-session-table-10 before](screenshots/gm-session-table-10-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:03

**Observed:** The four buttons break into 2 + 2 (Activate, View / Configure, Levels) and once active into 3 + 1 with Levels alone; the row height changes between steps 07 and 08. Landscape fits on one line.  **Fix:** equal-width buttons in a fixed grid or a single row.

**Resolution:** `6668898e`: scene rows are compact with a context menu and one row height. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-11: The worlds list puts a red Delete button a finger-width from the world entry

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-11 before](screenshots/gm-session-table-11-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:00

**Observed:** The red-outlined "Delete" sits about 8 px from the world button, so a miss-tap on a finger could delete; a confirmation was not shown in the flow and not tested.  **Fix:** move Delete into a per-row menu, add space and ensure a confirmation.

**Resolution:** `d5a31aa9` (spacing), `bf5257c7` (Delete moves into a row menu; the typed-name confirmation is unchanged). Final walk: confirmed by picture on ipad-portrait, ipad-landscape and android-tablet (final/gm-session-table/ipad-landscape/gm/04-log-in; final/gm-scene-prep/ipad-portrait/gm/04-log-in; final/gm-scene-prep/android-tablet/gm/04-log-in): no Delete beside the world button. The walk did not open the row menu.


#### gm-session-table-12: The top bar shows a raw world UUID, unexplained presence chips and clips in portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-12 before](screenshots/gm-session-table-12-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:01

**Observed:** The bar reads "world <uuid>" (for example "world c74be99b-48f6-4804-ae99-4686b27b3a66") instead of a name. Three "U" avatar chips with differently coloured dots cannot be told apart and online state is carried by dot colour alone; "Pause game" and "Also pause audio" have no label on what pausing does. In ipad-portrait "Pause game" wraps to two lines and is cut at the top and bottom of the 40 px bar, the chips are cropped at the right and the title is truncated with an ellipsis.  **Fix:** show the world name (id in a details view), a tooltip or initials per user, a text or shape cue for presence, no-wrap Pause game.

**Resolution:** `3a8848ba`, `d0198122`, `8f44646f`: the top bar shows the world's display name, and on narrow widths it collapses and the pause control is one icon toggle. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-13: Drag and select take 0.2 to 1.2 s with no visible in-progress feedback

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | desktop-1920, desktop-1366, android-tablet |

![gm-session-table-13 before](screenshots/gm-session-table-13-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:02

**Observed:** Selecting a token takes 225 ms and a drag 637 ms (1920), 631 ms (1366) and 1206 ms (android, floor 4.7 ms, 5 to 10 times the next slowest tool step). The screenshots show only the end state; no path, distance or ghost is visible, and stills cannot show whether the token follows the pointer. The android figure may include the script's CDP drag duration, so it may not be pure UI latency; cause unknown.  **Fix:** show an immediate selection ring and a ghost token at the drop cell while the move is confirmed; verify in video whether the token tracks the pointer.

**Resolution:** Not a code defect: the select tool picks on pointerdown and draws a local drag preview; the 1206 ms figure may include the script's drag time and no product cause was found.


#### gm-session-table-14: Ping has no hint and the initial ping marker is a tiny dot

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

![gm-session-table-14 before](screenshots/gm-session-table-14-before.webp)

Video: [gm-session-table/desktop-1920/gm](media/before/gm-session-table/desktop-1920/gm/video.webm) @ 00:06

**Observed:** With Ping selected nothing says how to ping ("click the map"); at 1920 the marker is a 6 px dot at 280 ms (step 15) that is easy to miss.  **Fix:** a tool hint line and a larger initial ping marker.

**Resolution:** `56d166ec` makes the ping bolder (a ring and a dark outline); `2037a423` starts the ring at a visible radius (`PING_START_RADIUS`) instead of a dot and adds a Ping hint line in the tool options. Final walk: confirmed by picture on desktop-1920 and desktop-1366 (final/gm-session-table/{profile}/gm/15-ping-stage): the Options panel reads "Tap or click the map to ping." and the marker is a yellow ring with a dark outline, about 48 px across on desktop-1920 and 36 px on desktop-1366. On the iPads the ring is seen only faded at step 17.


#### gm-session-table-15: The "See all" view selector is an unlabeled native select about 36 px tall

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-15 before](screenshots/gm-session-table-15-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:03

**Observed:** A dropdown reading "See all" (options "See all" and "Preview fog") floats in the stage corner next to "Ghost other levels" with no label saying it is a view-as control; height is about 36 px, under the 44 px used by the rail and chat buttons; the "Ghost other levels" checkbox is about 13 px with its label beside it.  **Fix:** add a visible label ("View as"), raise the control to the coarse height and make the checkbox row a 44 px target.

**Resolution:** `2334f8ff`, `16f5ecab`, `b3931a83`: the GM view controls are grouped with a label, the vision select's texts live in the locale, and See as is the app dropdown. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-16: Selecting a token inserts a rail item and pushes the emotes down

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait |

![gm-session-table-16 before](screenshots/gm-session-table-16-before.webp)

Video: [gm-session-table/desktop-1920/gm](media/before/gm-session-table/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Selecting Mock Hero A adds "Speak as this token" above the emote buttons and pushes them down about 100-110 px, so a user aiming at an emote can hit the wrong one. layoutShift reports 0 (desktop: the metric does not see it; iPad: not measured on WebKit).  **Fix:** reserve the slot disabled when no token is selected, or place the button in a context bar.

**Resolution:** `b8a4144e`, `9b213ae7`: the emote palette leaves the rail and emotes are sent from chat, so selecting a token inserts nothing into the rail. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-17: Form controls render in a serif or monospace face with a low-contrast placeholder

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-table-17 before](screenshots/gm-session-table-17-before.webp)

Video: [gm-session-table/ipad-landscape/gm](media/before/gm-session-table/ipad-landscape/gm/video.webm) @ 00:10

**Observed:** "Message #General" is tiny grey monospace (desktop) or serif (iPad) text on a grey field; the selects "Myself", "Roll mode" and "See all" and the textarea use a different look from the buttons beside them (grey native controls). Only the composer input shows a visible focus ring in the desktop stills.  **Fix:** font inherit on form controls, an AA-contrast placeholder, visible labels on Myself (audience) and Roll mode.

**Resolution:** `73625e3a`: form controls inherit the app font and share one input recipe. `ee095ce2`: placeholders take the audited muted text colour. The Myself and Roll mode selects carry a `label` (`Select` in `Composer`); whether that label is visible beside the select was not re-checked. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-18: Disabled controls are almost invisible and give no reason

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-portrait, ipad-landscape |

![gm-session-table-18 before](screenshots/gm-session-table-18-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:03

**Observed:** "Center on my token" and "Activate" (after activation) are dark grey on dark, below readable contrast; Send is dim blue when empty.  **Fix:** raise disabled contrast slightly and add a tooltip reason.

**Resolution:** `467b8422`, `8a6afa69`: a disabled button swaps to muted text on the base surface instead of fading, and a selected disabled button keeps its state. `46e88b8f`: a disabled control explains itself on tap. The disabled Center on my token button gets its reason in `d1b40789`. Final walk: confirmed. By picture on ipad-portrait and ipad-landscape (final/gm-session-table/{profile}/gm/17-open-chat): the Send button is bright blue with an empty field, no longer dim. Measured live on all five profiles (run final-live): the disabled Center on my tokens icon has contrast 12.21:1 and gives its reason on Enter (see gm-scene-prep-17). The disabled Activate menu item was not opened.

#### gm-session-table-19: Login labels are small and low contrast

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-portrait, ipad-landscape |

![gm-session-table-19 before](screenshots/gm-session-table-19-before.webp)

Video: [gm-session-table/ipad-portrait/gm](media/before/gm-session-table/ipad-portrait/gm/video.webm) @ 00:00

**Observed:** "Username" and "Password" are about 13 px mid-grey on the dark card; the card is top-left aligned inside an empty page.  **Fix:** use the primary text token for labels.

**Resolution:** `ee095ce2`, `fe446734`, `6403b471`: login labels use the 14 px label token and the audited muted text colour. Final walk: confirmed by picture on ipad-portrait, ipad-landscape and android-tablet (final/gm-session-table/{profile}/gm/03-type-password or 01-open-app): the Username and Password labels are lighter grey and about 14 px, and the card is centred. Measured live on all five profiles (run final-live): login labels 5.24:1. The Password input is narrower than the Username input (see Final walk: new findings).

#### gm-session-table-20: The Scenes panel repeats its title and its menu button is small

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-session-table-20 before](screenshots/gm-session-table-20-before.webp)

Video: [gm-session-table/android-tablet/gm](media/before/gm-session-table/android-tablet/gm/video.webm) @ 00:01

**Observed:** The tab reads "Scenes" and the body repeats an h2 "Scenes" a few px below; the panel's kebab (vertical dots) is about 20 px wide.  **Fix:** remove the h2 and enlarge the kebab to 44 px.

**Resolution:** `7dcb09b2`, `6668898e`, `45e723e1`: a panel's heading shows only when the tabs collapse to icons, and scene rows use a menu button with a 44 px target. Confirmed in the after walk (verification-gm.md).

#### gm-session-table-21: Opening a scene needs a launcher detour because Scenes is not open by default

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | big | approved | desktop-1920, desktop-1366 |

![gm-session-table-21 before](screenshots/gm-session-table-21-before.webp)

Video: [gm-session-table/desktop-1920/gm](media/before/gm-session-table/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Activating a scene took open launcher, open Scenes, then Activate (steps 6-8); the Scenes panel is not open by default for a GM, so the main task has no visible entry. The launcher menu works.  **Fix:** open Scenes by default for a GM with no active scene. [proposal](findings/gm.md#p-gm-session-table-21)

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). Open the Scenes panel by default for a GM with no active scene (the empty stage shows an Open Scenes button; the panel itself still starts closed).


#### gm-session-table-22: A small layout shift on the first paint of the login screen

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-session-table-22 before](screenshots/gm-session-table-22-before.webp)

**Observed:** layoutShift 0.0613 at step 1 (under the usual 0.1 bound); the screenshot does not show what moved. The observation file cites no screenshot for this finding.  **Fix:** reserve space for the login card.

**Resolution:** `bbc118b6`: the loading step is a card-shaped box, so the login card no longer moves the page when it replaces the loading line. Fixed after the final walk: the walk and a live measurement (runs final, final-live, final-live2) found a first-paint shift of 0.0168 (desktop-1920), 0.0239 (desktop-1366) and 0.0325 (android-tablet), not zero. The cause measured was not fonts: the boot paragraph's 16 px margin moved the body down and back, and the entry loading card was shorter than the login card, so the brand moved 22.6-29.1 px. `1b58bd96` set the boot paragraph margin to 0 (kept; a font-fallback attempt, `e91a3977`, was taken back out in `b06d83ba` because the measurement showed fonts were not the cause) and also replaced the vertical centring of the entry steps with a fixed top offset, which added a page scrollbar on Setup and 3-world WorldSelect (desktop-1366, ipad-landscape) and 1-world WorldSelect (android-tablet). Final change: the entry steps are centred again, and the loading card reserves the login card's measured height (22.825rem, 23.64rem on a coarse pointer, where the touch-target controls are taller) instead of the earlier 20rem, so the card swap moves the brand block 0 px (its top is 298.9, 142.9 and 72.4 px before and after on desktop-1920, desktop-1366 and android-tablet). Measured first-paint layout-shift totals (run final-fix5, 3 runs each): 0.00003 (desktop-1920), 0.00009 (desktop-1366), 0.00019 (android-tablet); the whole remainder is one shift of the brand header about 12 ms after it first paints, not the card swap. Page scrollbar on every entry step (Setup, Welcome, Login, WorldSelect with 1 and 3 worlds): none wherever the centred layout had none, on all five profiles; android-tablet Setup and 3-world WorldSelect scroll as they did centred. The iPads cannot be measured for layout shift: WebKit has no layout-shift entries.


## gm-session-combat-audio: Run combat, then audio and pausing the session

### Strengths

- Starting combat is instant and readable: Create combat, Add selected tokens, Roll all and Advance answer in 58-207 ms on desktop (up to about 700 ms on iPad, 57-219 ms on android). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/16-roll-initiative.png; run.json steps 8-19.
- "Add selected token (0)" is visibly dimmed until a token is selected and the count shows the state, so the select-then-add rule is discoverable. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/10-select-hero-a.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png
- End combat is guarded by an inline two-stage confirm (End becomes "Really end?") and the result is a clear empty state, "No combat running on this scene." with one full-width Create combat button. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/20-end-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/20-end-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/07-open-combat-tracker.png
- The pause dialog says what players lose and keep ("Chat, dice, doors and sheets keep working"), offers an optional note, a Cancel / Pause pair and focus in the field; afterwards a "The game is paused" chip appears, the toggle reads "Resume game" and resume is one tap. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/30-confirm-pause.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/29-pause-session.png
- Roll results show in chat, in the initiative field and as number badges on the tokens, linking initiative to the map. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/16-roll-initiative.png
- Audio unlock is signalled: the status-bar item changes from "Enable audio" to a speaker icon and the Audio panel shows Master / Music / Ambience / SFX channels. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png
- In iPad landscape the combatant rows lay out whole (handle, name, initiative, Roll, Defeated, Hide) with no clipping and the buttons fit on two rows; the Panels launcher is a labelled list with touch-sized rows. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/06-open-launcher.png

### Findings

#### gm-session-combat-audio-01: The Audio panel does not show or scroll to the playlist search, playlists, or the lower volume sliders

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | approved | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-01 before](screenshots/gm-session-combat-audio-01-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:04

Checked on: desktop-1366 (gm-session-combat-audio check run). The scroll part is fixed (the Audio panel scrolls to the playlist search); putting the playlist list first is still open.

**Observed:** Opening Audio shows only "Duck gain: 1.00" and the Channels sliders: all four channels at 1920 (SFX clipped at the bottom edge), only Master and half of Music at 1366 and on iPad landscape, Master only on android, Master to SFX on iPad portrait. The playlists search field (step 25: input[data-testid="playlists-search"]) and playlist list lie below the visible panel, so the GM cannot start a playlist; the Ambience slider is unreachable at 1366, on iPad landscape (step 27) and on android. Steps 26 and 28 (play, stop) were skipped. There is no scrollbar or cue that more exists. The walk script wheels inside a scrollable ancestor when one exists, so these Chromium offscreen blocks (desktop, android) mean the panel offered no working scroll; this is observed and the "cannot prove scrolling" hedges are dropped. On iPad the clipped layout is visible in the screenshots (iPad scroll behaviour is not counted).  **Fix:** make the Audio panel body scroll with a visible scrollbar and a minimum height (or allow panels to be maximised), and put the playlist list first.

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). Put the playlist list first in the Audio panel (the panel scrolls now; the order is unchanged).


#### gm-session-combat-audio-02: The tracker never shows whose turn it is: "Round 1 Current turn" has no name and no row is highlighted

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-02 before](screenshots/gm-session-combat-audio-02-before.webp)

Video: [gm-session-combat-audio/ipad-portrait/gm](media/before/gm-session-combat-audio/ipad-portrait/gm/video.webm) @ 00:14

**Observed:** After Start and Advance the header reads "Round 1 Current turn" (then "Round 2", "Round 3") with the combatant name missing, no row is highlighted as active and the rows look identical before and after Advance (steps 17, 18, 19); only the round number changes. On android the header wraps to three rows (buttons, notation, Delete) and the combatant list starts at the bottom edge, so order is not visible at all. Advance took 1028 ms (portrait) and 1005 ms (landscape) on iPad with only a lighter pressed tint as progress.  **Fix:** show the active combatant name in the header ("Round 1, current: Mock Hero A"), highlight its row, add a pending state on Advance, and compact the header so the list stays visible.

**Resolution:** `b4ffae72`, `a9b0fede`, `6e0a8029`: the tracker names the turn, highlights its row and scrolls it into view. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-03: Combatants are listed as "Unnamed" and the initiative field has no label

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-03 before](screenshots/gm-session-combat-audio-03-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:04

**Observed:** Both combatants appear as "Unnamed" while the map labels the tokens "Mock Hero A" and "Mock Hero B", so the GM cannot tell which row is which token; the per-row initiative field has no label. It may be a test-data effect (iPad file); unverified.  **Fix:** fall back to the token or actor name when the combatant has none; label the initiative field.

**Resolution:** `b4ffae72`, `1466fa5c`: a combatant with no name takes its token or actor name (and a hidden token name hides the actor name), and the row's initiative field has the accessible name `combatTracker.initiative` (`CombatantRow`). Whether the label also shows as visible text was not re-checked. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-04: Combatant rows and the toolbar overflow the panel horizontally in portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait |

![gm-session-combat-audio-04 before](screenshots/gm-session-combat-audio-04-before.webp)

Video: [gm-session-combat-audio/ipad-portrait/gm](media/before/gm-session-combat-audio/ipad-portrait/gm/video.webm) @ 00:11

**Observed:** The row's Roll button is cut at the right panel edge ("Ro"), Defeated and Hide are not visible, and the Notation field runs past the edge; the toolbar wraps unevenly (Start/Pause/Advance, then Sort/End/Notation, then Roll all/Settings/Delete). Nothing shows the panel scrolls sideways, so a GM cannot reach Defeated or Hide for a combatant.  **Fix:** let the row wrap or shrink the name and initiative fields so Roll, Defeated and Hide stay inside the panel at the portrait panel width.

**Resolution:** `b4ffae72`, `79665f13`: combatant rows wrap and use a compact row with a context menu, so nothing overflows the panel. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-05: Opening a second or third panel squeezes the right dock into clipped slivers

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-05 before](screenshots/gm-session-combat-audio-05-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:04

Checked on: android-tablet (gm-session-combat-audio check run).

**Observed:** Opening Combat then Audio shrinks Chat to a sliver (the "Reroll this die" buttons and the second message are cut mid-row) and Combat to its heading plus "No combat running on this scene." (the Create combat button is sliced by the Audio panel header at y of about 410 on android; in landscape iPad the combat panel shrinks to "No combat" with Audio taking the rest). Three panels share a 570 px column; at 1366 the dock is 48 percent of the width split in three so each shows about a third of its content (chat clipped to one card in steps 20-30, audio 1.5 channels). Panels do not rebalance relative to 1920, and the empty "No combat running" block keeps about 200 px.  **Fix:** tabs for the right column on narrow screens, or collapse the other panels when one is opened; give each docked panel a minimum height. [proposal](findings/gm.md#p-gm-session-combat-audio-05)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-06: Tool rail truncates its labels, runs off the bottom and has narrow buttons

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-06 before](screenshots/gm-session-combat-audio-06-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Tool buttons are about 40-48 px wide and clip text: "Select / Move" (cut to "Select"), "Meas", "Regio", "Temp", "Cente on my token" (greyed, with no reason shown), "Snap: cell cente", "Speak as this token". The rail runs off the bottom of the viewport with an unreachable tail (emoji, FX, Snap) and no scroll cue; some buttons are narrower than the 44 pt guidance. Same on both desktop widths.  **Fix:** widen the rail or use icons with accessible names and tooltips; give the greyed button a reason.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-07: The combat toolbar has no action hierarchy, run-together status text and controls enabled out of order

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-07 before](screenshots/gm-session-combat-audio-07-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:05

**Observed:** "Combat tracker" sits flush to the panel's left edge; status text "Not started No turn" runs into the buttons with no separator; Start, Pause, Advance, Rewind, Sort, End, Roll all, Settings, Delete (and per row Roll, Defeated, Hide, Remove) are the same blue so Advance is not primary and destructive Delete, End and Remove look like Roll. Before combat starts Pause, Advance, Sort and End are already enabled; after Start the Start button stays enabled. The toolbar wraps at different points (1920 step 8 leaves Delete orphaned; 1366 step 14). The combat "Pause" sits next to the unrelated session "Pause game" in the top bar. The per-row initiative field has no label and Remove is dimmed for the active row only (step 17) with no explanation.  **Fix:** pad the panel, separate status from actions, make Advance primary and give End, Delete and Remove a danger style, disable Start once started and Advance before start, rename the combat Pause (for example "Hold turns") or clarify.

**Resolution:** `a9b0fede`, `c5e42cf4`: the tracker header and bottom bar are rebuilt with round steps, and a disabled control explains itself. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-08: Chat roll cards are cut off by the Combat panel and carry always-visible developer-style buttons

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-08 before](screenshots/gm-session-combat-audio-08-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:04

**Observed:** The second roll card is clipped mid-button by the Combat panel header (1920 step 16, "Reroll this die" row cut; 1366 step 17 the second card is a sliver at y about 390); no scrolling cue; the message field scrolls out in steps 16 and 17. The cards show "Reroll this die / Remove this die / blank box / Replace this die's face" as full-size blue buttons with an unlabeled empty input between them, which dominates the result of a simple initiative roll. Native selects "Myself" and "Roll mode" look grey-brown against the blue buttons and the disabled Send is low contrast (android).  **Fix:** fix the clipping and label the empty slot; keep the composer pinned; the disclosure for the die controls is the gm-session-table roll card proposal.

**Resolution:** `f119934f`, `16cb9c73`: the roll editor is collapsed and the chat message list is padded so the top fade covers only empty space. Fixed after the final walk: the roll card is confirmed by picture on desktop-1920, desktop-1366, ipad-portrait and ipad-landscape (final/gm-session-table/{profile}/gm/21-send-roll): "Edit roll" with the total and result only, the composer pinned, the list fading at the top. On android-tablet the chat panel is 288x214 and the list was 12 px tall, so no message was visible (measured, run final-live). `971ee7cd`: a composer at 320 px or narrower is two unwrapped rows. Measured after the fix (run final-live2): the list is 50 px at 288x214 and the GM's Send is in view; the other profiles' lists are 282, 126, 194 and 147 px. About one message is visible at that size (see Final walk: new findings).

#### gm-session-combat-audio-09: "Enable audio" is a tiny status-bar chip, and the result is a bare speaker icon

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-09 before](screenshots/gm-session-combat-audio-09-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:07

**Observed:** The browser autoplay unlock is a small "Enable audio" chip in the status bar (about 80-90 x 20-22 px); the GM must find it to hear anything. Opening the Audio panel does not say that audio is locked and shows controls as if working; the only confirmation is the icon swap at step 24, which is a bare speaker icon with no text, so enabled versus muted is unclear. Feedback 434-474 ms on iPad.  **Fix:** show "Audio is locked - click to enable" inside the Audio panel, enlarge the chip to 44 px and label the unlocked state.

**Resolution:** `f0bff484`, `ff0f2ee6`, `e7df3786`: the status bar's audio unlock control is rebuilt with a 44 px touch target and the mute toggles use the shared icon set. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-10: Channel mixer rows are misaligned and give no volume value or mute state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

![gm-session-combat-audio-10 before](screenshots/gm-session-combat-audio-10-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:07

**Observed:** Channel labels (Master, Music, Ambience, SFX) are flush against the panel edge; the sliders start at different x positions (1920: Master 1043, Music 1036, Ambience 1065, SFX 1020) so the controls do not form columns; there is no numeric volume (only "Duck gain: 1.00" has one); the mute buttons show an identical icon on every channel with no pressed or muted state; after the Ambience slider moved at step 27 nothing else confirms it.  **Fix:** align the rows in a grid, pad the labels, add a value readout and a muted state.

**Resolution:** `70894e5b` insets the labels and gives mute a muted state; `d9ecbdf1` lays the channel rows out as columns (label, slider, value, mute) with a percent readout per channel. Final walk: confirmed. By picture on desktop-1920 and desktop-1366 (final/gm-session-combat-audio/{profile}/gm/24-unlock-audio, 27-change-volume): each channel row is label, slider, percent readout, mute button. Measured live on all five profiles (run final-live2, audio-mute.json): Mute Music flips the label to "Unmute Music" and changes the icon, the colours stay 10.85-12.21:1, there is no aria-pressed, the slider stays enabled at 100%, and the value-to-mute gap is 8 px on every row. The muted state is icon and label only.

#### gm-session-combat-audio-11: On narrow widths the top bar clips: Pause game wraps, the paused chip is truncated and the pause is easy to miss

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, android-tablet |

![gm-session-combat-audio-11 before](screenshots/gm-session-combat-audio-11-before.webp)

Video: [gm-session-combat-audio/ipad-portrait/gm](media/before/gm-session-combat-audio/ipad-portrait/gm/video.webm) @ 00:27

**Observed:** "Pause game" wraps to two lines and is clipped at the top of the bar; the world name is cut ("world ee4116e0-00a8-40b3-b93d-6c8..." on iPad, "9050..." on android); the "U" presence avatars are clipped at the right; when paused the chip reads "The game i..." (iPad) or "The game is pa..." (android) and "Resume game" wraps and is clipped at the top. The only paused cue in portrait is that truncated chip and a relabelled toggle; the pause note typed in the dialog is not shown anywhere in the bar. Landscape iPad shows full labels.  **Fix:** keep the pause label on one line, give the paused chip priority over the world id (shorten or hide the id), use a shorter "Paused" text, and show the pause note.

**Resolution:** `d0198122`, `8f44646f`: the top bar collapses into a flyout and one pause toggle, and the compact top bar fits a 360 px phone. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-12: Begin combat, Advance and Enter world take 0.5 to 1.5 s with no pending state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![gm-session-combat-audio-12 before](screenshots/gm-session-combat-audio-12-before.webp)

Video: [gm-session-combat-audio/ipad-portrait/gm](media/before/gm-session-combat-audio/ipad-portrait/gm/video.webm) @ 00:14

**Observed:** begin-combat (step 17) 981 ms at 1920 and 522 ms at 1366 (floor 11 / 8 ms), the only desktop step near 1 s with no spinner or pending state on the Start button (possibly caused by the dice rolls; inferred); Advance 322 ms (1366 step 18), 1028 ms (iPad portrait) and 1005 ms (landscape); enter-world 1464 ms in iPad portrait (floor 42.4) and 860 ms in landscape (561 / 515 desktop). Whether a loader shows during the iPad wait is unverified because only the final frame was viewed.  **Fix:** disable the button and show a busy state while the combat or turn change is confirmed; show a loader after Enter world.

**Resolution:** already in the code before this run: `CombatTrackerPanel` disables every combat button and shows Working... while a command is pending. Final walk: confirmed by live measurement on all five profiles (run final-live, data/{profile}/combat.json): Start disables the button and shows "Working..." 3-11 ms after the press and the round updates in 25-49 ms; Advance disables 4-15 ms after and finishes in 28-125 ms.


#### gm-session-combat-audio-13: The stage is small beside the dock and the status bar covers the bottom row of the canvas

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-13 before](screenshots/gm-session-combat-audio-13-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:02

**Observed:** The map pane is about 480 x 570 px on android (the second hero token is half hidden at the bottom edge under the status bar, the foe is off screen), about 390 px wide on iPad portrait with cells cut at the panel edge, and about 10 grid columns at 1366. The GM has no visible pan hint. The blocked select-hero-b and select-foe steps are walk-script limits (the script does not pan the map); this finding is only the small stage and the status bar over the canvas edge.  **Fix:** reserve the status bar height at the bottom of the canvas; the larger default arrangement is the stage finding in the other flows (and a tracker 'Add all tokens on scene' action is optional).

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-14: Several controls in the thin top and bottom bars are below a comfortable touch size

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

![gm-session-combat-audio-14 before](screenshots/gm-session-combat-audio-14-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:00

**Observed:** The "Also pause audio" checkbox is about 14 px, the presence avatars about 22 px (all labelled "U", indistinguishable) and the speaker toggle after unlock is small; estimated by eye from 1024x640 screenshots.  **Fix:** minimum 44 px hit area with padding; distinguish avatars by initials.

**Resolution:** `ff0f2ee6`, `50581354`: every control gets a 44 px touch hit area, and the status bar row grows on touch. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-15: Combat toolbar buttons re-flow when state changes (Really end?, Start appears)

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-landscape, android-tablet |

![gm-session-combat-audio-15 before](screenshots/gm-session-combat-audio-15-before.webp)

Video: [gm-session-combat-audio/ipad-landscape/gm](media/before/gm-session-combat-audio/ipad-landscape/gm/video.webm) @ 00:13

**Observed:** In landscape iPad End moves to a new row as "Really end?", Notation / Roll all / Settings shift right and Delete vanishes, so the confirm control is not where the finger just was; on android Start appears at the left once a combatant exists and the other buttons shift right and re-wrap. run.json reports layoutShift 0 for these (input-driven shifts are ignored).  **Fix:** reserve the slot and disable instead of hiding.

**Resolution:** `a9b0fede`, `79665f13`: the tracker header and bottom bar are rebuilt, so the toolbar buttons keep their places as the state changes. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-16: "Really end?" does not say what is lost and there is no undo

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-session-combat-audio-16 before](screenshots/gm-session-combat-audio-16-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:04

**Observed:** After confirming, the combat and its list disappear with no notice.  **Fix:** wording ("End combat and discard round history?"); a toast with Undo is a larger change.

**Resolution:** already in the code before this run: the End combat confirmation says "The combat ends and its combatants are removed." (`combatTracker.endBody`). Final walk: confirmed. The dialog reads "End combat? The combat ends and its combatants are removed." with Cancel and End combat (picture, final/gm-session-combat-audio/desktop-1920/gm/21-confirm-end-combat; measured live on all five profiles, run final-live, combat.json). No Undo and no notice follow. The walk could not reach the dialog on android-tablet (add-selected blocked); the live run completed combat there.


#### gm-session-combat-audio-17: Pause dialog is off-centre and the Pause game button reads like a label

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366 |

![gm-session-combat-audio-17 before](screenshots/gm-session-combat-audio-17-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:09

**Observed:** The dialog sits between the map and the right panels (about 740-1180 px at 1920) rather than centred on the viewport; "Pause game" has no button outline beside the "Also pause audio" checkbox; the checkbox state is not reflected after pausing; the paused badge wraps the title and shifts the title bar (1366 step 30 vs 31).  **Fix:** centre the dialog, give Pause game a button style, reflect the audio-pause choice in the badge.

**Resolution:** `d0198122`, `c2e686e2`: the pause control is one toggle that shows a plain pause or a plain play. Confirmed in the after walk (verification-gm.md).

#### gm-session-combat-audio-18: The Pause button stays highlighted after Resume

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-session-combat-audio-18 before](screenshots/gm-session-combat-audio-18-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:06

**Observed:** Step 31 shows "Pause game" in the teal active tint while the game is running again (a sticky touch hover or focus state, inferred).  **Fix:** clear the active state on resume; scope hover styles to fine pointers.

**Resolution:** `a02af1af`: hover styles apply only under `(hover: hover) and (pointer: fine)`, so a touch press leaves no sticky highlight. Measured on desktop after Resume: the Pause highlight is hover only (the background clears when the pointer leaves; it is not pressed or focused). The after walk (verification-gm.md) still showed the highlight, with the mouse over the button. Final walk: confirmed by picture on android-tablet (final/gm-session-combat-audio/android-tablet/gm/31-resume-session): after Resume the Pause item is plain, with no teal tint. On desktop-1920 and desktop-1366 the item is tinted in the same step, which is the mouse hover.


#### gm-session-combat-audio-19: The pause note field has only a placeholder

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![gm-session-combat-audio-19 before](screenshots/gm-session-combat-audio-19-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:05

**Observed:** "Back in 5 minutes" is placeholder text with no visible label. On a real tablet the keyboard would cover the lower half of the 640 px viewport; no keyboard estimate exists for this tap step, so that is unverified.  **Fix:** add a visible label.

**Resolution:** `b2c1f2a1` (the prompt dialog takes a visible field label), `bba7ea4a` (the pause note label is the one word Note). Final walk: confirmed by picture on android-tablet and desktop-1920 (final/gm-session-combat-audio/{profile}/gm/29-pause-session): the Pause dialog shows the bold label "Note" above the field. The walk has no keyboard step, so overlap by a real keyboard is not verified.


#### gm-session-combat-audio-20: A small layout shift on first paint

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![gm-session-combat-audio-20 before](screenshots/gm-session-combat-audio-20-before.webp)

**Observed:** open-app layoutShift 0.033 (1920), 0.046 (1366) and 0.06 (android); enter-world 0.0003 on 1920: below the common 0.1 bound. The observation files cite only run.json, no screenshot.  **Fix:** reserve space for the login card.

**Resolution:** `bbc118b6`: the loading step is a card-shaped box. Fixed after the final walk: the walk measured a first-paint shift of 0.0168, 0.0239 and 0.0325 on desktop-1920, desktop-1366 and android-tablet. `1b58bd96` (see gm-session-table-22) removed the boot paragraph margin; the final change restores the centred entry layout and sizes the loading card to the login card. Measured after the fix: 0.00003, 0.00009 and 0.00019 on desktop-1920, desktop-1366 and android-tablet (run final-fix5), with no added page scrollbar. The iPads are not measurable: WebKit has no layout-shift entries.


### Functional bugs

#### gm-session-combat-audio-BUG-01: A large black hexagon appears on the map after Roll all and stays after combat ends (suspected)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-BUG-01 before](screenshots/gm-session-combat-audio-BUG-01-before.webp)

Video: [gm-session-combat-audio/android-tablet/gm](media/before/gm-session-combat-audio/android-tablet/gm/video.webm) @ 00:03

Checked on: desktop-1920 (gm-session-combat-audio check run).

**Observed:** Seen on all three device families. Desktop: after Roll all a solid black hexagon (a die shape) covers tokens and grid and remains through combat end, audio and pause/resume (docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/17-begin-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png). iPad: from step 17 a black hexagon or diamond sits next to the tokens, hides Mock Hero A and stays to step 31, with a small die chip ("12"/"1") beside Hero B (docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/17-begin-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png). Android: first appears at step 17 (absent at step 16), covers about 190 x 250 px next to the hero and remains through step 31 (docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png). Possibly a 3D dice overlay that fails to render or is never dismissed, or a headless-GPU (WebGL) artefact of the test browsers (inferred; verify on a real GPU before treating it as a product defect). Major if confirmed.  **Steps to reproduce:** Log in as GM, enter the world, Panels > Combat > Create combat, select a token and Add selected tokens (two tokens), tap Roll all, Start; watch the map; then End > Really end?.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** `23546eb6`, `3af24d50`: the 3D dice are lit, cleared after each roll and skipped when WebGL fails; `2e3f15f3`: concurrent rolls share one engine construction, so clearing frees every die. The after walk (verification-gm.md) still saw a blue d20 stay over the map through end combat, audio and pause. Final walk: fixed. The black hexagon is gone: the die is a lit blue d20 with readable faces (pictures, final/gm-session-combat-audio/{profile}/gm/17-begin-combat). The die the walk still showed over the map is a normal roll's display, not a leftover: measured live on all five profiles (run final-live, combat.json), the d20 appears at Roll all, lasts 5.5-6.6 s per roll (DiceOverlay settles, then clears 2500 ms later), is gone 0.15-1.8 s after End combat is confirmed, and the count is 0 by 14 s. It covers the controls only if the user acts within those seconds. The walk's iPad "stays to step 31" was not reproduced.

#### gm-session-combat-audio-BUG-02: The tracker status text "Current turn" ends without a name (suspected)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![gm-session-combat-audio-BUG-02 before](screenshots/gm-session-combat-audio-BUG-02-before.webp)

Video: [gm-session-combat-audio/desktop-1920/gm](media/before/gm-session-combat-audio/desktop-1920/gm/video.webm) @ 00:05

**Observed:** After Start the summary reads "Round 1 Current turn" with the name missing on all profiles (desktop file: 'state text ends without a name'); may be missing data for the test tokens (combatants are also "Unnamed"). Related to gm-session-combat-audio findings on turn and Unnamed.  **Steps to reproduce:** Create combat, add a token, Start, read the summary line above the rows.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** The tracker status names the combatant and highlights the row (verified: the status text names the combatant).


### Harness notes

- gm-first-run, all profiles: seat-existing-account has no matching control; the run note says seating happens only through an invite code the player redeems. This is a flow-definition limit, not a UI cause.
- gm-first-run, all profiles: steps 20, 21, 23, 24 skipped as dependents of the blocked steps, so the second account, invite creation and member list have no evidence.
- gm-first-run, desktop-1920, desktop-1366, ipad-portrait, ipad-landscape: screenshots of blocked steps 18 and 22 (iPad: 18 to 24) are identical to step 17.
- gm-first-run, ipad-portrait, ipad-landscape: WebKit cannot scroll in this tool, so scroll behaviour of Settings on iPad is not measured; layoutShift is 0 on WebKit because it is not measured (unknown, not 'no shift').
- gm-first-run, ipad-portrait, ipad-landscape: step 11 screenshot is identical to step 10 (the tour offer was already visible); android-tablet shows the same duplication (step 10 shows the world page with the offer, as step 11).
- gm-first-run, android-tablet: tour screenshots lag one state behind the step names (step 12 already shows stage step 1 of 2; step 14 shows the vision step; step 15 shows the hint).
- gm-first-run, android-tablet: step 5 target recorded as the generated class button.svelte-18qulo5 (works but fragile); blocked steps 18, 19 name input.svelte-sve2b5 (hashed class selector).
- gm-first-run, android-tablet, ipad-portrait, ipad-landscape: keyboard is an estimate, not a real keyboard; the *-keyboard.png files for steps 2, 6, 7, 9 were not opened.
- gm-scene-prep, desktop-1366: steps 15, 16 (draw-wall) target cell (8,2) covered by div.dv-void-container; the script aimed at a cell outside the stage and does not pan the map (walk-script limit: the script does not pan the map). Same on android-tablet (covered by section.scene-browser).
- gm-scene-prep, desktop-1920, desktop-1366, android-tablet: step 19 (draw-region) target cell (10,3) lies in the right-hand panel area or outside the visible stage; script aim, not panned. android-tablet step 21 (place-light) cell (5,5) covered by the Game settings provenance paragraph; ipad-portrait step 21 cell (5,5) behind the right-hand panels; desktop-1366 and android-tablet step 31 cell (6,8) outside the visible area.
- gm-scene-prep, ipad-portrait, ipad-landscape: touch-drag not available on WebKit (steps 15, 16, 19) and swipe not available (steps 18, 30; step 22 in landscape); tool limits. WebKit cannot scroll in this tool; layoutShift 0 on WebKit is not measured. Wall, region and light drawing by drag, token placement and selection are therefore not judged on iPad.
- gm-scene-prep, all profiles: steps 22, 25 and 33 give only a canvas repaint as feedback (the stage host exposes no light-radius or selection attribute), so no real outcome check exists.
- gm-scene-prep, all profiles: steps 27, 32, 33 (iPad also 12, 15, 16, 18, 19, 22, 30, 31; android also 12, 22) were skipped as dependents of earlier blocked steps, so wall, region, token placement and selection have no evidence on those profiles.
- gm-scene-prep, all profiles: run notes record no name-scene control, no save-scene-config control (settings write on change), no drag-actor-to-stage or drag-asset-to-stage gesture (tap-select then tap-stage stands in), and asset tiles drag only onto folders; the script cannot exercise those gestures.
- gm-scene-prep, android-tablet: steps 9, 10 target the hashed class button.svelte-vjjs47, which matches several buttons, so which row was tapped for Configure cannot be confirmed; ipad-portrait step 21 reports button.svelte-vjjs47 too. Step 18 native picker is emulated.
- gm-scene-prep, all profiles: no step reported keyboard.covered true except estimates (android steps 2, 3 false); android was captured in landscape only (1024x640), portrait not captured. Desktop file's run facts say blocked 5 for desktop-1920 but list 4 steps (13, 19, 22, 25).
- gm-session-table, all profiles: step 13 (clear-vision-view) skipped because step 12 was blocked; the blocked step 12 itself is a product finding (the See as list offers no player), not a harness issue.
- gm-session-table, android-tablet: step 12 left the native picker open (it is still shown in 13-clear-vision-view.png) and the video offset jumps from 3648 to 7811 ms; ipad-portrait and ipad-landscape: the gap before step 13 in the video offsets (portrait 4663 to 9113 ms; landscape 5333 to 9794 ms) is the script wait.
- gm-session-table, desktop-1366: step 15 ping-stage cell (10,7) covered by button.create at about x 760, right of the 710 px stage; ipad-portrait (div.sc-dockview-panel-content), ipad-landscape (span.badge) and android-tablet (div.sc-dockview-panel-content): the same cell (10,7) lies beyond the visible stage. The script does not pan the map, so these are harness limits and ping feedback was not evaluated on 1366, iPad or android.
- gm-session-table, ipad-portrait, ipad-landscape: step 11 (drag-hero-a) skipped, touch-drag not available on WebKit; token dragging and pinging on iPad are not evaluated. layoutShift 0 on WebKit is not measured; keyboard.covered is an estimate (no keyboard png opened on any profile).
- gm-session-table, desktop-1366: the screenshots of steps 17 and 19 cannot show the typed text or sent state because the composer is scrolled out of view (see the composer finding); the feedback timing is still recorded. android-tablet step 11 timing (1206 ms) may include the CDP drag duration.
- gm-session-table, all profiles: run notes record move-with-keys (no arrow-key handler moves a token, step left out), 'the chat:panel panel was already open; the launcher was not used', and open-roll-details (no such control); these steps are not exercised. Only one screenshot is taken per step, so loading states cannot be seen (iPad file).
- gm-session-combat-audio, desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet: step 14 select-foe aims at cell (15,7), outside the visible canvas or covered (div.dv-void-container at 1920, button.svelte-1729roq at 1366, header.svelte-1729roq on iPad landscape); android step 12 select-hero-b cell (4,8) covered by footer.statusbar. The script does not pan the map (walk-script limit: the script does not pan the map), so the foe was never added, steps 14-15 (android 12, 13, 15) are blocked or skipped and combat ran with one or two combatants; turn order across several combatants was not exercised.
- gm-session-combat-audio, desktop-1920, desktop-1366: steps 17 and 21 use the hashed class button.svelte-1729roq (brittle; use a testid or text); step 21 reuses the selector of step 20 and does not verify the label 'Really end?'.
- gm-session-combat-audio, all profiles: steps 26 and 28 (play-playlist, stop-playlist) were skipped as dependents of the blocked step 25; step 27 change-volume was blocked on desktop-1366, ipad-landscape and android-tablet (worked on desktop-1920). The Audio panel not scrolling is a UI finding, not a harness issue.
- gm-session-combat-audio, all profiles: run note 'add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it'.
- gm-session-combat-audio, desktop-1920, desktop-1366: no keyboard estimate was used (keyboard null on all steps), so focus visibility on the combat controls was not assessed (a focus ring appears only in the pause-dialog input at 1920 step 29). No video was watched on any profile.
- gm-session-combat-audio, ipad-portrait, ipad-landscape: WebKit cannot scroll in this tool; layoutShift 0 on WebKit is not measured; the step-to-state offset for the paused-bar screenshot may be one off (the shot named step 30 shows the dialog and the next shows the paused chip), so paused-state evidence is 'step 30/31'; portrait floorMs is 42.4 against 9.7 in landscape.

## player-join: Log in or accept an invite, land in the world

### Strengths

- Login screen is minimal: wordmark, two labelled fields, one full-width primary button. Evidence: docs/ux-audit/media/before/player-join/desktop-1920/player-a/01-open-app.png; docs/ux-audit/media/before/player-join/ipad-portrait/player-b/01-open-app.png; docs/ux-audit/media/before/player-join/android-tablet/player-a/01-open-app.png
- Keyboard focus is clearly visible: blue 2 px ring on login and invite fields. Evidence: docs/ux-audit/media/before/player-join/desktop-1920/player-a/03-type-password.png; docs/ux-audit/media/before/player-join/ipad-portrait/player-b/02-type-username.png; docs/ux-audit/media/before/player-join/android-tablet/player-a/02-type-username.png
- Feedback is fast: typing 27-130 ms on desktop, 52-116 ms on android, log-in 107-225 ms; the keyboard estimate never covers the typed field on iPad and the invite field on android.
- The path is short: login, world (returning player, 4 steps) or login, code, Join (invite, about 6 steps), landing directly in the world; the role "(player)" shows next to the world name and in the status bar.
- Both entry paths are on one screen, with a "No worlds yet." empty state. Evidence: docs/ux-audit/media/before/player-join/ipad-landscape/player-b/04-log-in.png
- The tour offer is non-blocking, gives three choices, and after "Not Now" says where to find the tour again ("open Settings and choose Replay tours"). Evidence: docs/ux-audit/media/before/player-join/desktop-1366/player-b/09-decline-tour.png
- Consistent dark theme and one blue accent across login, worlds and world; the world holds up at 1366 with nothing overflowing. Evidence: docs/ux-audit/media/before/player-join/desktop-1366/player-a/05-enter-world.png

### Findings

#### player-join-01: Left tool rail clips its labels and runs off the bottom of short viewports

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-01 before](screenshots/player-join-01-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** The 48 px rail cuts its text: "Select / Move" wraps over three lines and is clipped, "Measure" reads "Meas", "Custom" reads "Cus", "Center on my token" wraps to four lines in dimmer grey, "Send" is cut. On ipad-landscape and android-tablet the rail is also taller than the viewport: the last emote buttons are cut by the status bar and Custom/Send emote are not shown. Whether the rail scrolls was not testable on iPad WebKit and is not counted as a separate finding.  **Fix:** Icons with accessible names and tooltips, or a rail wide enough for short labels; ellipsis instead of wrapping; let the rail scroll or use two columns on short viewports, with an edge cue.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-player.md).

#### player-join-02: Chat composer row crowds the message field and its selects and "@doc" are unlabelled

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait, android-tablet, desktop-1920, desktop-1366 |

![player-join-02 before](screenshots/player-join-02-before.webp)

Video: [player-join/ipad-portrait/player-b](media/before/player-join/ipad-portrait/player-b/video.webm) @ 00:03

**Observed:** The composer packs "Myself", "Roll mode", the message input, "@doc" and "Send" into one row. On ipad-portrait the message input is about 68 px wide and its placeholder wraps over two lines; on ipad-landscape it is about 250 px. On android-tablet the grey native selects do not match the app buttons and the placeholder "Message #General" is clipped at the top. On desktop the two selects and "@doc" have no label or tooltip, the placeholder is monospace, and the empty chat area has no "No messages yet" text.  **Fix:** Give the message input the flexible width and move the selects and "@doc" to a second row or a menu at narrow widths; style the selects with the app tokens; add labels or tooltips and an empty-state line.

**Resolution:** `6f4476d8`, `698a3845`, `51e07c8d`: the chat composer's controls wrap so Send stays on screen and the message field keeps its own row. Confirmed in the after walk (verification-player.md).

#### player-join-03: Top bar shows the raw world id instead of the world name

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-03 before](screenshots/player-join-03-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** After landing the top bar reads "shadowcat  world <uuid>" while the worlds list a step earlier showed "Synthetic Test World".  **Fix:** Show the world name; keep the id as a tooltip or in settings.

**Resolution:** `3a8848ba`, `d0198122`, `8f44646f`: the top bar shows the world's display name, and on narrow widths it collapses and the pause control is one icon toggle. Confirmed in the after walk (verification-player.md).

#### player-join-04: Tour offer covers the lower tool rail and part of the map

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-landscape, ipad-portrait, android-tablet |

![player-join-04 before](screenshots/player-join-04-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:02

**Observed:** The offer sits bottom-left over the rail and hides the last tool buttons and, at 1366, part of a token. The "Got it" follow-up covers the same area. On ipad-landscape it spans about x 12-366, y 693-795.  **Fix:** Anchor the offer where it covers nothing interactive, such as above the status bar over the chat area.

**Resolution:** `8a1d7ced`, `b3281787`, `b1281dac`: the tour offer sits above the status bar on narrow screens and starts right of the tool rail, and the offer comes before the invite card. Confirmed in the after walk (verification-player.md). Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-join/{profile}/player-b/08-see-tour-offer): the offer sits top-left, right of the tool rail, and every rail button is visible. Correction to the text above: it does not sit above the status bar; it covers map area (card 240x178 at (65,100), measured live, run final-live). On ipad-portrait it overlaps a token (see Final walk: new findings).

#### player-join-05: Declining the tour needs a second dismiss, and "Disable Tutorials" is unexplained

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, android-tablet, ipad-portrait, ipad-landscape |

![player-join-05 before](screenshots/player-join-05-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:02

**Observed:** "Not Now" swaps the offer for a second popover with "Got it", so the first screen is clear only after two taps. "Disable Tutorials" sits beside "Not Now" with the same weight and does not say what it removes; on a 42 px-tall button this is a risky mis-tap.  **Fix:** Put the "Settings > Replay tours" hint in the first offer and let "Not Now" dismiss directly (or auto-dismiss the hint as a toast); rename to "Turn off tutorials" in a quieter style.

**Resolution:** `28f45d46`: Not now opens no second card; the offer text carries the replay line. Final walk: confirmed by picture on desktop-1920 (final/player-join/desktop-1920/player-b/09-decline-tour): after Not now the screen is clear and no second card shows; the offer reads "Take a quick tour? Replay tours are in Settings." and Turn off tours is a quiet text button. The step 9 pictures of the other profiles were not opened (the steps ran ok).


#### player-join-06: Invite code field has no persistent label and truncates the code

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-06 before](screenshots/player-join-06-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:00

**Observed:** The field is labelled only by a placeholder that vanishes on typing. At about 200 px a pasted 32-character code shows only a slice, so it cannot be checked before joining.  **Fix:** Visible label, field widened to the available width, monospace face, trim spaces on paste.

**Resolution:** `7bd48527`: the invite code field takes a full row (302 px at all five profiles). Final walk: confirmed by picture on desktop-1920, ipad-portrait and ipad-landscape (final/player-join/{profile}/player-b/06-type-invite-code): a visible Invite code label and a full-row monospace field. The pasted code is still longer than the field and only its tail shows. android-tablet step 6 was not opened.


#### player-join-07: Create world and Join with an invite code carry equal weight for a player with an invite

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-07 before](screenshots/player-join-07-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:00

**Observed:** The worlds screen stacks two identical blue primary buttons, "Create world" first, with matching inputs and no heading on either; nothing says "Got an invite? Enter it here".  **Fix:** Headings above each form; when the player has no worlds lead with the invite field and style Create world as secondary. (A link-based invite accept would add a flow step and is not proposed here.)

**Resolution:** `9e0d1ae1`: the create and join forms have headings, and with no worlds the invite form comes first. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-join/{profile}/player-b/04-log-in, 06-type-invite-code; player-a/04-log-in): the headings read "Invitation" and "New world"; with no worlds the invite form comes first with Join primary, and with a world present the world row and Create world are the blue buttons. The no-worlds picture on android-tablet was not opened.


#### player-join-08: Existing world row does not look like something to press

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![player-join-08 before](screenshots/player-join-08-before.webp)

Video: [player-join/ipad-portrait/player-a](media/before/player-join/ipad-portrait/player-a/video.webm) @ 00:06

**Observed:** A returning player sees "Synthetic Test World (player)" as a dark row with no chevron, button styling or "Enter" label, in the same style as the form below; the role is a small grey "(player)".  **Fix:** Add an "Enter" button or chevron and make this row the primary action.

**Resolution:** `d5a31aa9` (a chevron on the world row), `9e0d1ae1` (world rows are primary buttons). Final walk: confirmed by picture on desktop-1920, ipad-portrait, ipad-landscape and android-tablet (final/player-join/{profile}/player-a/04-log-in): the world row is a full-width blue button with a chevron and a small grey "(player)". Create world has the same blue weight as the world row.


#### player-join-09: Joining or entering a world shows no busy state or confirmation

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-09 before](screenshots/player-join-09-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:01

**Observed:** After Join the next frame is the finished world, with no "Joined {world} as player" notice. Join took 562 / 488 ms on desktop, 1018 / 933 ms on ipad and 498 ms on android; enter-world 308-826 ms. Screenshots are taken after the step, so a transient spinner is unverified.  **Fix:** Disable and relabel the button while the request runs ("Joining...") and show a one-line notice naming the world and role.

**Resolution:** `d5a31aa9`: Join reads Joining..., a status line names the world and role, and entering a world shows Entering... Final walk: partly confirmed. Measured live on all five profiles (run final-live2, join.json): after the Join click, "Joining..." shows in a disabled button within 7-17 ms. The status line "Joined Synthetic Test World as player." was caught on both iPads (38-39 ms) and not on the other three (a sampler gap, unverified). No "Entering..." label was caught on Enter world; the stage is up by 100-209 ms. The walk's step pictures follow the click and show only the finished world.


#### player-join-10: The stage is a blank black canvas on arrival with no loading or empty message

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![player-join-10 before](screenshots/player-join-10-before.webp)

Video: [player-join/ipad-portrait/player-b](media/before/player-join/ipad-portrait/player-b/video.webm) @ 00:05

**Observed:** The scene area is solid black or an empty dark grid after entering, with no text such as "No scene is active yet". At 308 ms after the tap android player-a showed an empty canvas while the invite path at 498 ms already showed the grid.  **Fix:** Add a loading state and an empty-state line in the canvas.

**Resolution:** `3e9d4466`, `0265bbb9`: the stage reveals the map once its pictures load, with a spinner, and empty panels show an icon and one next step. Confirmed in the after walk (verification-player.md).

#### player-join-11: Chat channel tabs do not show which one is active

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-11 before](screenshots/player-join-11-before.webp)

Video: [player-join/ipad-portrait/player-b](media/before/player-join/ipad-portrait/player-b/video.webm) @ 00:05

**Observed:** "All", "General" and "GM" are all solid primary blue; only "All" is bolder, and the same blue marks actions such as Send and "@doc".  **Fix:** Neutral fill for unselected tabs and the accent for the selected one.

**Resolution:** already in the code before this run: the selected tab is filled and the others are quiet (`button:where([aria-pressed="true"],[aria-selected="true"])`). Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-join/{profile}/player-b/08-see-tour-offer): All is the filled tab, General and GM are outlined and neutral, and Send is the only solid blue control in the chat.


#### player-join-12: Presence badges are identical "U" circles

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-12 before](screenshots/player-join-12-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** Three circular badges all read "U" with a tiny status dot; who is online cannot be told. The test accounts may share an initial (unverified).  **Fix:** Distinct colour per member and the full name on hover, focus or tap.

**Resolution:** `d0ca4e9b`: a presence badge without a profile colour gets a stable colour from the member id. Final walk: partly confirmed. By picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-join/{profile}/player-b/08-see-tour-offer): the three badges are three different colours on each profile, two similar greens on ipad-portrait and android-tablet; all still read "U" because the test accounts share an initial. Measured live (run final-live, rest-a.json): each avatar is a button with title and aria-label such as "ux-player-a (offline)"; hover shows no tooltip element, so the name comes only from title and aria.


#### player-join-13: Touch targets on the login and worlds screens are under 44 to 48 px

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![player-join-13 before](screenshots/player-join-13-before.webp)

Video: [player-join/ipad-portrait/player-b](media/before/player-join/ipad-portrait/player-b/video.webm) @ 00:01

**Observed:** Login fields are about 38-39 px tall, "Log in", Join, Create world and tour buttons about 42 px. This passes WCAG 2.2 AA (24 px) but is below the 44 pt Apple and 48 px Android guidance; the 16 px gap between rows limits mis-taps.  **Fix:** Minimum 44 px (48 px on Android) height for controls at touch widths.

**Resolution:** `ff0f2ee6`, `a72b21e7`: every control gets a 44 px touch hit area on a coarse pointer, and the entry screens use the shared control styles. Confirmed in the after walk (verification-player.md).

#### player-join-14: The keyboard estimate covers the Log in button

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

![player-join-14 before](screenshots/player-join-14-before.webp)

Video: [player-join/android-tablet/player-a](media/before/player-join/android-tablet/player-a/video.webm) @ 00:00

**Observed:** With the estimated keyboard up, its band starts at y 371 and cuts across "Log in" (y 348-390); the field is clear. The keyboard is a fixed dark band, so this is an estimate. Enter-to-submit was not tested.  **Fix:** Place the card higher or scroll the button into view on focus; confirm Enter submits.

**Resolution:** `71251768`: the viewport declares `interactive-widget=resizes-content` and `installKeyboardInset` scrolls the focused field into view. Final walk: partly confirmed. Measured live with the keyboard emulated by a viewport shrink (run final-live2, join.json): on android-tablet the password field stays inside the shrunk viewport (y 327-371 of 371) and Enter submits; on ipad-portrait and ipad-landscape the field is clear as well. The Sign in button stays under the keyboard on android-tablet (y 498-542) and ipad-landscape (y 596-640 against 484), and is clear on ipad-portrait (see Final walk: new findings). Not device-verified.


#### player-join-15: Default panel arrangement gives half the width to an empty chat and leaves the map small

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | desktop-1920, desktop-1366, android-tablet |

![player-join-15 before](screenshots/player-join-15-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** On landing, the map takes the left half (about 930 px of 1920; about 487 px on android, about 7 grid columns) and chat the other half, almost entirely empty. At 1920 the map region is smaller than the dead chat area, and the composer sits at the top of the panel.  **Fix:** Default split that favours the map (about 70/30) with the composer at the foot of chat. [proposal](findings/player.md#p-player-join-15)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-player.md).

#### player-join-16: Empty world list gives no direction to the invite field

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366 |

![player-join-16 before](screenshots/player-join-16-before.webp)

Video: [player-join/desktop-1920/player-b](media/before/player-join/desktop-1920/player-b/video.webm) @ 00:00

**Observed:** A new invitee sees "No worlds yet." in dim grey and nothing pointing to the invite field below.  **Fix:** "No worlds yet. Paste the invite code from your GM below to join one."

**Resolution:** `d5a31aa9`: the empty list copy points at the invite field. Final walk: confirmed by picture on desktop-1920 and desktop-1366, also seen on both iPads (final/player-join/{profile}/player-b/04-log-in): the copy reads "No worlds yet. Paste the invite code from your GM below to join one."


#### player-join-17: Login and worlds screens use unrelated column geometry

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-17 before](screenshots/player-join-17-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** Login is a centred card pinned near the top (64 px from the top on a 1080 px viewport) while the worlds list is a frameless left-aligned column; the wordmark appears on login only and about two thirds of the screen is empty.  **Fix:** One container width and vertical start for both screens and the same wordmark.

**Resolution:** `06140bab`, `af2e1222`, `a73797b7`: the entry screens share one centred card layout. Confirmed in the after walk (verification-player.md).

#### player-join-18: Small grey text and placeholders look low in contrast

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-join-18 before](screenshots/player-join-18-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** Labels (about 12-14 px), "(player)", placeholders, "No worlds yet." and the disabled Send button are mid-grey on dark. Ratios were not measured.  **Fix:** Measure against 4.5:1 and lift the label and placeholder tokens; labels to 14 px.

**Resolution:** `ee095ce2`, `fe446734`: placeholders use the audited muted text colour (measured 4.66 to 8.22 against 2.87 to 4.61 before) and the label token is 14 px. Final walk: confirmed by live measurement on all five profiles (run final-live, gm-a.json): login labels 5.24:1, the Sign in label 4.66:1; Notes name and search placeholders 4.66:1 (rest-notes-tables-16). The "(gm)" suffix and the chevron on the world button were below 4.5:1: see gm-scene-prep-18. The invite field's own placeholder was not measured.


#### player-join-19: A small layout shift when the login screen first renders

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-join-19 before](screenshots/player-join-19-before.webp)

Video: [player-join/desktop-1920/player-a](media/before/player-join/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** layoutShift 0.033 / 0.046 on desktop and 0.0613 on android at step 1, below the 0.1 good threshold; there is no loading state before the form.  **Fix:** Render the card at its final size from the first frame.

**Resolution:** `bbc118b6`: the loading step is a card-shaped box. Fixed after the final walk: the walk measured a first-paint shift of 0.0168, 0.0239 and 0.0325 on the login of desktop-1920, desktop-1366 and android-tablet (0 on the iPads, which WebKit does not report). `1b58bd96` (see gm-session-table-22): measured after the fix, 0 to 0.00003 on all three (run final-fix3).


#### player-join-20: Login fields get no initial focus

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![player-join-20 before](screenshots/player-join-20-before.webp)

Video: [player-join/android-tablet/player-a](media/before/player-join/android-tablet/player-a/video.webm) @ 00:00

**Observed:** No field has focus on arrival, so the user must tap before typing.  **Fix:** Focus the username field on load.

**Resolution:** `bbc118b6`, `71251768`: the login focuses its first field on every device class, and the keyboard inset keeps it visible. Final walk: confirmed by picture on android-tablet and desktop-1920 (final/player-join/android-tablet/player-a/01-open-app; final/player-character/desktop-1920/player-a/01-open-app): the Username field has the focus ring on arrival.


#### player-join-21: Unexplained red outline along the top and left of the map

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![player-join-21 before](screenshots/player-join-21-before.webp)

Video: [player-join/android-tablet/player-b](media/before/player-join/android-tablet/player-b/video.webm) @ 00:01

**Observed:** A thin red-pink line runs along the top and left edge of the map area; nothing says what it means. The desktop file notes red wall lines on the 1920 map only, from shared world state (see Harness issues).  **Fix:** If it marks focus or a state, use the focus colour and a label; otherwise remove.

**Resolution:** already in the code before this run: walls are hidden from players unless the scene sets `wallsVisible`, and one wall colour landed in `ea2c18f3`. Final walk: confirmed by picture on android-tablet (final/player-join/android-tablet/player-b/07-join-world, 08-see-tour-offer): no red-pink line on the top or left map edge; the walls are dark brown.


## player-character: Open own actor sheet and find own token

### Strengths

- The Actors panel has a live-filter search with a clear button and visible focus ring; typing "Hero" narrowed the list at once (67/64 ms). Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/08-search-own-actor.png
- The Panels launcher lists every panel with icon and label, so Actors is findable. Evidence: docs/ux-audit/media/before/player-character/desktop-1920/player-a/06-open-launcher.png
- Feedback is fast on all profiles: every step under 1 s, most under 0.5 s; layoutShift is 0 or below 0.1 on every step.
- Locate on scene brings tokens into view with the grid visible. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/12-find-own-token.png; docs/ux-audit/media/before/player-character/android-tablet/player-a/12-find-own-token.png
- The sheet opens as a floating window over the map without hiding chat or the list, has a 44 px close control, and closing restores the panels exactly. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/11-close-sheet.png
- Select tool shows clear state (solid blue); a selected token gets a yellow ring and a Quick edit strip with an explanation appears. Evidence: docs/ux-audit/media/before/player-character/android-tablet/player-a/14-select-own-token.png
- Actor rows are full-width 44 px tap targets with plain verbs "Open sheet" and "Locate on scene"; the search text persists after the sheet closes. Evidence: docs/ux-audit/media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png
- Layout is stable from 1920 to 1366 with no horizontal overflow.

### Findings

#### player-character-01: The actor sheet window clips its form and the body does not scroll

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-01 before](screenshots/player-character-01-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

Checked on: desktop-1920 (player-character check run). The scroll part is fixed (the sheet scrolls to its end); the height cap, resize handles and scroll cue were measured later (see Resolution).

**Observed:** The floating sheet window is about 520 px tall (about 420 x 520 on desktop) and ends mid-field at "Height (cells)"; the field below is half visible and nothing further is reachable. Step 10 "scroll-sheet" is recorded blocked on every profile with equal client and scroll heights (985 on desktop, 1006 on iPad, 989 on android), the step 9 and step 10 screenshots are identical, and the window shows no scrollbar, fade or resize handle. A direct measurement on Chromium confirmed that the panel offers no working scroll, so this is observed, not open. On android the window also runs past the 640 px viewport. iPad scroll behaviour is not counted separately.  **Fix:** Make the sheet body the scroll container (overflow-y auto, header fixed), cap the window height to the visible area minus the status bar, show a scrollbar or bottom fade, and allow resizing.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-player.md). A later browser measurement found the floating sheet window ends above the status bar at 1024x640 and 1366x768 and has resize handles; `6a058e7d` adds a bottom fade while more content lies below. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-character/{profile}/player-a/09-open-own-sheet): the sheet window ends above the status bar (y 955 of 1048 on desktop-1920, 719 of 736 on desktop-1366, 579 of 596 on android-tablet) with a bottom fade while more content lies below; step 10 scrolls it to "All data" on desktop-1920, desktop-1366 and android-tablet. The iPads skip the scroll step (touch); the fade and the measured scrollHeight (1127 against clientHeight 834 and 652) show the body overflows. The resize handles are not visible in any picture and were not checked.

#### player-character-02: The docked Actors panel clips its list and cannot scroll

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-02 before](screenshots/player-character-02-before.webp)

Video: [player-character/desktop-1366/player-a](media/before/player-character/desktop-1366/player-a/video.webm) @ 00:01

**Observed:** The panel opens in the lower half of the right dock below an empty Chat. At 1920 the list ends with a cut row; at 1366 only about two actors fit and the next row is cut; on android only the search box, "Mock Hero A", "Open sheet" and a half-cut "Locate on scene" fit; on iPad landscape "Open sheet" of the second and third rows is cut. A wheel changed no scrollTop at 1920 or 1366 (measured directly). Search is the only way past the clip.  **Fix:** Give the panel content min-height 0 and overflow-y auto so the list scrolls inside the dock, with a minimum visible list height.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-player.md).

#### player-character-03: A player cannot tell which actor is theirs

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![player-character-03 before](screenshots/player-character-03-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** Mock Hero A, Mock Hero B and Mock Foe appear as identical rows with identical Open sheet and Locate buttons: no "yours" badge, no sort-to-top, no "only mine" filter. The player finds their actor only by already knowing the name. The run hides this because the script types "Hero" and picks a row by script.  **Fix:** Show "(you)" or a badge on owned actors, sort owned actors first, consider an "Only mine" toggle.

**Resolution:** `3c1243fc`: a You badge on the player's own actors, and owned actors list first. Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait and ipad-landscape (final/player-character/{profile}/player-a/07-open-actor-browser, 09-open-own-sheet, 12-find-own-token): a You badge on Mock Hero A, listed first.


#### player-character-04: The player's token cannot be told from the others after Locate on scene

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-04 before](screenshots/player-character-04-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** After Locate the map shows two identical blue discs with no name label and no pulse or ring on the located one (Locate took 420/412 ms desktop, 660/582 ms ipad, 423 ms android). On desktop and android a tap then gives a yellow ring and an olive fill, which reads as another faction rather than "selected" and is easy to miss on the beige ground. On iPad the step 14 tap showed no visible selection on the map; the located token was not at the canvas centre there, so the script may have missed it (see Harness issues).  **Fix:** Pulse or ring the located token when Locate lands, keep its fill unchanged when selected, and show the actor name on hover and select. Persistent name labels or ownership rings on all tokens would be a new visual convention (big) and are not proposed here.

**Resolution:** `56d166ec`, `0274c273`: the token the player owns gets a mine ring (the show_owner_ring token option) and a bolder ping, so it stands out after Locate on scene. Confirmed in the after walk (verification-player.md).

#### player-character-05: "Center on my token" is clipped, looks disabled and gives no reason

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-05 before](screenshots/player-character-05-before.webp)

Video: [player-character/android-tablet/player-a](media/before/player-character/android-tablet/player-a/video.webm) @ 00:00

**Observed:** The rail item that answers "find my token" renders as "Cente / on / my / token" over four lines in dim grey, like a disabled control, and stays grey after the token is located and selected. Nothing says why. The flow only works through the Actors panel. The script never uses this control.  **Fix:** Icon with tooltip or a widened button; when inactive show a reason such as "no token assigned to you".

**Resolution:** `715cdd65`, `46e88b8f`: the rail scrolls so the button is not clipped, and a disabled control explains itself on tap. Confirmed in the after walk (verification-player.md).

#### player-character-06: Left tool rail clips its labels and runs off the bottom

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-06 before](screenshots/player-character-06-before.webp)

Video: [player-character/desktop-1366/player-a](media/before/player-character/desktop-1366/player-a/video.webm) @ 00:00

**Observed:** The 48 px rail breaks "Select / Move" over three lines and clips its edge letters, "Meas", "Cus" and "Send emote" are cut. At 1366 and on iPad landscape the rail is cut at the bottom with more emote buttons below the fold and no scroll cue; on android it continues past y 608 and the emotes are 32 px wide.  **Fix:** Icons with tooltips or a wider rail (about 64 px) with labels beneath, 44 px targets, and a scroll or two-column fallback on short viewports.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-player.md).

#### player-character-07: The stage is blank with no loading or empty message until the player locates their token

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![player-character-07 before](screenshots/player-character-07-before.webp)

Video: [player-character/ipad-portrait/player-a](media/before/player-character/ipad-portrait/player-a/video.webm) @ 00:02

**Observed:** From entering the world (steps 05 to 11) the stage is solid black or an empty dark grid with one unlabelled cream dot and a red-pink edge along the top and left; the grid and tokens appear only after Locate at step 12. Nothing says no scene is shown, that it is loading, or that Locate will bring the map in. Enter-world took 610/640 ms on iPad and 382 ms on android.  **Fix:** Show a loading state or an empty-state message ("Nothing in view - tap Center on my token"); explain or remove the red edge and dot. If the default camera must change instead, that would be big and is not proposed.

**Resolution:** `3e9d4466`, `0265bbb9`: the stage reveals the map once its pictures load, with a spinner, and empty panels show an icon and one next step. Confirmed in the after walk (verification-player.md).

#### player-character-08: The sheet opens on token setup fields, not on anything character-like

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | approved | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-08 before](screenshots/player-character-08-before.webp)

Video: [player-character/ipad-portrait/player-a](media/before/player-character/ipad-portrait/player-a/video.webm) @ 00:04

**Observed:** The first fields are Name, Display name, Faction, Shape, Width (cells), Height (cells). For a player looking for their character these are token set-up fields, and nothing character-like shows in the first 520 px. What lies below the fold is unverified.  **Fix:** Put player-relevant content first, or label sections ("Token settings"); rearrange across sheet modules. [proposal](findings/player.md#p-player-character-08)

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). Put player-relevant content first in the actor sheet, or label its sections, across the sheet modules.


#### player-character-09: Each actor is three stacked full-width rows with look-alike buttons

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-09 before](screenshots/player-character-09-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** The name, "Open sheet" and "Locate on scene" are three same-styled full-width rows (44 px each, about 136 px per actor), so the name cannot be told from the actions, nothing ties the buttons to the actor above, and the action labels do not repeat the actor name. This cost is what makes the panel clip (see the Actors panel finding). "Locate on scene" is cut at the panel edge on android.  **Fix:** Group each actor in one bordered card: name as heading, two compact buttons side by side, aria-labels that include the actor name.

**Resolution:** `77c633e5`: the actors panel is a list with the token controls moved into the inspector. Confirmed in the after walk (verification-player.md).

#### player-character-10: Selecting a token inserts a Quick edit block that pushes the actor list down

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-10 before](screenshots/player-character-10-before.webp)

Video: [player-character/desktop-1366/player-a](media/before/player-character/desktop-1366/player-a/video.webm) @ 00:02

**Observed:** Between steps 13 and 14 a "Quick edit" block appears above the list and moves the rows down by about 100 px (desktop) to about 150 px (iPad); at 1366 and on android the Open sheet and Locate buttons drop into the clipped region. run.json reports layoutShift 0, so it is visible only in screenshots.  **Fix:** Put Quick edit below the list or in a reserved region so rows do not move under the pointer.

**Resolution:** `77c633e5`: the actors panel is a list and the token controls live in the inspector, so selecting a token no longer inserts a block into the list. Confirmed in the after walk (verification-player.md).

#### player-character-11: Search is the only way past the clipped list and it is not offered as the way

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape |

![player-character-11 before](screenshots/player-character-11-before.webp)

Video: [player-character/ipad-portrait/player-a](media/before/player-character/ipad-portrait/player-a/video.webm) @ 00:03

**Observed:** The player must know to type in the field; there is no result count or "no more results" indicator.  **Fix:** Show a count ("2 of 3 actors") and make the list scroll.

**Resolution:** `77c633e5`, `516656d3`: the actors panel is a scrolling list, so search is no longer the only way past the clipped list. Confirmed in the after walk (verification-player.md). Final walk: confirmed by picture on ipad-portrait and ipad-landscape (final/player-character/{profile}/player-a/07-open-actor-browser, 12-find-own-token): the panel lists all actors with room below and no clipped list. It shows no result count, which this Resolution does not claim.

#### player-character-12: Native selects look unthemed, short and in a different font

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-12 before](screenshots/player-character-12-before.webp)

Video: [player-character/android-tablet/player-a](media/before/player-character/android-tablet/player-a/video.webm) @ 00:01

**Observed:** In the sheet "Faction" and "Shape" are default selects about 18 px tall next to 42 px inputs; in chat "Myself" and "Roll mode" are the same grey style, in a serif face on iPad. The chat input is about 68 px wide in iPad portrait and its placeholder wraps over two lines.  **Fix:** One input recipe (surface, border, radius, 44 px minimum height, inherited font) for selects as for text inputs; flexible width for the chat input.

**Resolution:** `73625e3a`: selects share the text input recipe (surface, border, radius, inherited font, 44 px touch height). `698a3845`, `51e07c8d`: the chat message field takes its own row on a narrow composer. Confirmed in the after walk (verification-player.md).

#### player-character-13: A small "Keep selected after placing" checkbox appears in the player's Actors panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, desktop-1920 |

![player-character-13 before](screenshots/player-character-13-before.webp)

Video: [player-character/ipad-portrait/player-a](media/before/player-character/ipad-portrait/player-a/video.webm) @ 00:04

**Observed:** A roughly 12 px checkbox for a placement setting a player probably cannot use sits at the foot of the panel; whether the label is tappable is unverified.  **Fix:** Enlarge the target with its label; hiding it by role would be a behaviour change and is not proposed.

**Resolution:** `ff0f2ee6`: a checkbox's label is part of its 44 px target on a coarse pointer. Confirmed in the after walk (verification-player.md).

#### player-character-14: The estimated keyboard covers the actor search field on tablets

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape, android-tablet |

![player-character-14 before](screenshots/player-character-14-before.webp)

Video: [player-character/ipad-landscape/player-a](media/before/player-character/ipad-landscape/player-a/video.webm) @ 00:03

**Observed:** run.json step 8 keyboard.covered is true: iPad landscape fieldBottom 578.5 vs keyboardTop 483.7; android fieldBottom 481.5 vs keyboardTop 371.2. The keyboard is an estimate, not a real one. On iPad portrait the field is clear (758.5 vs 835.8). The Actors panel docked low in the right column is the likely cause.  **Fix:** Scroll or lift the focused search field above the keyboard; confirm on a real device.

**Resolution:** `71251768`: the keyboard inset scrolls the focused search field into view. Final walk: confirmed by live measurement with the keyboard emulated by a viewport shrink (run final-live2, char-kb.json): the Actors search field bottom is 276, 634 and 332 px inside the shrunk viewports of 371, 836 and 484 px on android-tablet, ipad-portrait and ipad-landscape. The walk's own keyboard band is only an estimate, and a device was not used.


#### player-character-15: Locate on scene gives no pressed state or arrival marker

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape |

![player-character-15 before](screenshots/player-character-15-before.webp)

Video: [player-character/ipad-portrait/player-a](media/before/player-character/ipad-portrait/player-a/video.webm) @ 00:05

**Observed:** feedbackMs 660 (portrait) and 582 (landscape), the slowest step; below 1 s so no progress bar is required, but the button shows no pressed state and the located token gets no highlight. Enter-world (610/640 ms) is similar with no loading state.  **Fix:** Add a pressed state and a short pulse on arrival.

**Resolution:** `8c932716`: Locate on scene flashes the token highlight for 1.5 s without changing the selection. Final walk: confirmed by picture on ipad-portrait and ipad-landscape (final/player-character/{profile}/player-a/12-find-own-token): after Locate the player's own token has an olive highlight and a yellow ring and the other token stays plain. The 1.5 s duration and the unchanged selection are not visible in a still.


#### player-character-16: The sheet window frame has an empty title strip, a repeated name and the close control inside the content

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-character-16 before](screenshots/player-character-16-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** An empty 22 px title strip sits above a tab labelled "Sheet" (with an unlabelled "1" and chevron or menu button), then the actor name as a heading, so the name appears up to three times; the close button is inside the content, not on the frame. On iPad the window sits over both chat and the Actors list the player came from.  **Fix:** Use the actor name as the tab title, put the close in the frame, remove the empty strip.

**Resolution:** `1f757a91`: the empty title strip is gone; floating windows move by their tab row. `083345b2`, `477aa85f`: a sheet window is named by its own document. The repeated actor name, the unlabelled count badge and chevron on a single tab, and the close button inside the content were not re-checked after these changes. Confirmed in the after walk (verification-player.md).

#### player-character-17: The default dock gives an empty Chat the upper half and squeezes the Actors panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![player-character-17 before](screenshots/player-character-17-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** An empty chat takes the full upper half of the right dock (about 500 px at 1920, 345 px at 1366) and Actors gets the remainder, which is why its list clips.  **Fix:** Change the default panel arrangement so the working panel gets the larger share. [proposal](findings/player.md#p-player-character-17)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-player.md).

#### player-character-18: There is no direct "My character" route; the sheet is reached only through the Actors list

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | approved | desktop-1920, desktop-1366 |

![player-character-18 before](screenshots/player-character-18-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** The Panels menu lists Chat, Actors, Combat, Factions, Notes, Tables, FX, Conditions, Audio, Settings, with no Sheet or Character entry. Actors is not open on entering (only Chat). The player needs Panels, Actors, search, Open sheet (4 steps), then 3 more to select the token. Nothing on the map or status bar says which character is theirs.  **Fix:** Add a "My character" button, or open the sheet by double-clicking the player's own token. [proposal](findings/player.md#p-player-character-18)

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). A My character entry or double-click on the player's own token that opens the sheet directly.


#### player-character-19: Quick edit condition buttons are emoji-only

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-character-19 before](screenshots/player-character-19-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:02

**Observed:** Nine emoji buttons under "Toggle a condition on the selected token(s)." have no visible text and several (snail, lightning bolt, ghost) are ambiguous; tooltips were not seen.  **Fix:** Visible tooltips, accessible names and a clear active state.

**Resolution:** `d11bad50`, `77c633e5`: conditions use a named condition palette in the actors inspector instead of emoji-only buttons. Confirmed in the after walk (verification-player.md).

#### player-character-20: FX and Conditions share one sparkle icon in the Panels menu

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-character-20 before](screenshots/player-character-20-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** Both rows use the same sparkle icon.  **Fix:** Give each a distinct icon.

**Resolution:** `af0b2806`, `771657c0`: panel icons come from one shared set and a test pins them as distinct. Confirmed in the after walk (verification-player.md).

#### player-character-21: The top bar shows the raw world id and the presence chips all read "U"

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-character-21 before](screenshots/player-character-21-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** The header reads "world <uuid>" while the worlds list named it "Synthetic Test World"; the three presence chips are indistinguishable.  **Fix:** Show the world name (id as tooltip) and distinct names or initials on chips.

**Resolution:** `3a8848ba`: the top bar shows the world's display name. `d0ca4e9b`: a presence badge gets a stable colour per member. The initials on the chips still come from the member names, so two members with the same first letter share an initial; that part was not re-checked. Confirmed in the after walk (verification-player.md).

#### player-character-22: An empty chat has no empty-state text and a monospace placeholder

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366 |

![player-character-22 before](screenshots/player-character-22-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** The empty chat shows no "no messages yet" hint, and the placeholder "Message #General" is small monospace unlike other text.  **Fix:** Add an empty-state line and use the UI font for the placeholder.

**Resolution:** `0265bbb9`, `73625e3a`: an empty panel shows an icon and one next step, and fields inherit the app font. Confirmed in the after walk (verification-player.md).

#### player-character-23: Actor order differs between runs and between filter states

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920 |

![player-character-23 before](screenshots/player-character-23-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** At 1920 the unfiltered list starts with Mock Hero B then A; at 1366 it starts with A; after filtering at 1920 the order flips to A then B.  **Fix:** Sort by name by default.

**Resolution:** `3c1243fc`: the actor list sorts by name, owned first, in both list and search. Final walk: confirmed by picture on desktop-1920 and desktop-1366 (final/player-character/desktop-1920/player-a/07-open-actor-browser, 09-open-own-sheet): the order is Mock Hero A (you), Mock Foe, Mock Hero B, and A then B when filtered.


#### player-character-24: Login and worlds screens are top-heavy and the world row looks inert

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, android-tablet |

![player-character-24 before](screenshots/player-character-24-before.webp)

Video: [player-character/desktop-1920/player-a](media/before/player-character/desktop-1920/player-a/video.webm) @ 00:00

**Observed:** The login card sits at the top with about 650 px empty below; on "Your worlds" the world row has no button styling or chevron while Create world and Join are filled blue; the login is a centred card but the worlds page a left column; placeholders look faint (not measured).  **Fix:** One container recipe and a vertical offset; an enter signifier on the world row; secondary style for Create and Join.

**Resolution:** already in the code before this run: the login and worlds screens share one `.entry` card recipe, centred by the shell. Final walk: confirmed by picture on desktop-1920 and android-tablet (final/player-join/{profile}/player-a/04-log-in): login and worlds are one centred card with a chevron on the world row. The Password input is narrower than the Username input (see Final walk: new findings).


#### player-character-25: The right dock jumps up about 48 px while the sheet opens

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | android-tablet |

![player-character-25 before](screenshots/player-character-25-before.webp)

Video: [player-character/android-tablet/player-a](media/before/player-character/android-tablet/player-a/video.webm) @ 00:01

**Observed:** At step 8 the chat tab is at y 60 and the Actors tab at y 344; at step 9 the chat tab is gone and the Actors tab is at y 296; at step 11 everything is back. CLS stays 0.  **Fix:** Open the sheet with focus preventScroll and keep the dock still.

**Resolution:** `cb6aa785`: floating windows focus with `preventScroll`. The cause of the 48 px jump was inferred, not reproduced. Final walk: confirmed by picture on android-tablet (final/player-character/android-tablet/player-a/08-search-own-actor, 09-open-own-sheet, 11-close-sheet): the Chat and Actors tab strip stays at y 334 in all three steps.


### Functional bugs

#### player-character-BUG-01: "Center on my token" stays greyed although the player has a token (inferred cause)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | android-tablet, desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![player-character-BUG-01 before](screenshots/player-character-BUG-01-before.webp)

Video: [player-character/android-tablet/player-a](media/before/player-character/android-tablet/player-a/video.webm) @ 00:02

**Observed:** The button is greyed at steps 5, 13 and 14 although the player's token exists and is located and selected.  **Steps to reproduce:** 1. Log in as a player and enter the world. 2. Look at the left tool rail: "Center on my token" is grey. 3. Open Actors, press Locate on scene, choose Select, tap the token. 4. The button stays grey.  **Related:** Same cause as player-play-BUG-02. Cause (inferred from source): tokens placed through the app carry no owner, so the "mine" lookup is empty; a search of the stage source for the disabled state found nothing, so this is unconfirmed.  **Resolution:** The cause was the audit seed, which never set the actor's owner field (ownership resolves from the token's owner, else the linked actor's owner); the seed now sets it and the button is enabled in the desktop-1920 check run.  Recorded in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

Checked on: desktop-1920 (player-character check run).

## player-play: Move a token, roll, take a combat turn and read a presented note

### Strengths

- Feedback is fast where controls work: every ok step is under 0.5 s on desktop and android (send-roll 59 ms desktop, 44 ms at 1366; present-briefing 136/103 ms), and the roll arrives in chat in one step. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/15-send-roll.png
- The roll card reads well: formula in monospace, large bold total, the individual die below, author and time above. Evidence: docs/ux-audit/media/before/player-play/desktop-1366/player-a/15-send-roll.png
- Own-token selection is a clear state change (olive fill and yellow ring on desktop and android, blue to green on android); the Select / Move tool turns solid blue. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/07-select-own-token.png
- The presented note announces itself with a toast naming it ("The GM is presenting: Mock Briefing") and opens without the player asking; the close button is a clear 44 px "x". Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/16-read-presented-note.png
- The composer shows a strong focus ring and the Send button is visibly disabled when empty. Evidence: docs/ux-audit/media/before/player-play/desktop-1920/player-a/14-type-roll.png
- The combat tracker has a real empty state with one full-width call to action, "Create combat". Evidence: docs/ux-audit/media/before/player-play/desktop-1920/gm/07-open-combat-tracker.png
- The GM present dialog offers default access, per-user access and one clear primary "Present to players" button. Evidence: docs/ux-audit/media/before/player-play/desktop-1366/gm/21-open-briefing.png
- A refused move is not silent: the player gets a toast (wording is a finding). The launcher shows only the panels the role needs, with icon plus label. Evidence: docs/ux-audit/media/before/player-play/android-tablet/player-a/09-open-launcher.png
- GM token selection on iPad has a strong state: olive ring, name label and the "Add selected tokens" count changing. Evidence: docs/ux-audit/media/before/player-play/ipad-portrait/gm/12-select-hero-b.png

### Findings

#### player-play-01: The docked Actors panel clips and does not scroll, so the player's own "Open sheet" is unreachable

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | ipad-portrait, ipad-landscape, android-tablet, desktop-1920, desktop-1366 |

![player-play-01 before](screenshots/player-play-01-before.webp)

Video: [player-play/android-tablet/player-a](media/before/player-play/android-tablet/player-a/video.webm) @ 00:18

**Observed:** Actors opens in the lower half of the dock. On android only the heading, "Quick edit" condition icons and a search field cut at the bottom edge are visible; on iPad the list shows "Mock Hero B / Open sheet / Locate on scene / Mock Foe ..." cut mid-row, and the player's own actor is not visible in either iPad profile. The scripted tap on button.open-sheet was recorded offscreen and the roll-from-sheet steps (12-13) were skipped. The step 10 and 11 iPad screenshots are identical. On desktop the list ends with a partly visible row and has no scrollbar. The walk script scrolls inside a scrollable ancestor when one exists, so an offscreen block means the panel offered no working scroll: observed, not open.  **Fix:** Make each docked panel body a scroll container with a minimum height; list the player's own actor first or add a pinned "Open my sheet" row.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-player.md).

#### player-play-02: The floating actor sheet clips its body and does not scroll, so roll-from-sheet cannot be reached

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, desktop-1366 |

![player-play-02 before](screenshots/player-play-02-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:18

**Observed:** The sheet window (about 520 px tall) shows Name, Display name, Faction, Shape and Width, and the Height field is cut at the bottom edge; no scrollbar or affordance. The scripted tap on the roll button was recorded "offscreen: button.svelte-cbc1b3 is outside the visible area". No roll control is visible in the visible part (what lies below is unverified); the player falls back to typing /roll in chat. iPad and android never reached the sheet in this flow (see the finding above); the same clip is measured on those profiles in player-character.  **Fix:** Make the sheet body overflow:auto with a bounded height, or size the window to content up to the viewport; put roll controls at the top of the sheet.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-player.md).

#### player-play-03: The chat composer drifts down the panel as messages arrive and is clipped by the neighbouring panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-03 before](screenshots/player-play-03-before.webp)

Video: [player-play/desktop-1366/gm](media/before/player-play/desktop-1366/gm/video.webm) @ 00:19

**Observed:** Before any message the composer sits directly under the tabs (y 136-180 at 1920, about y 159 on iPad portrait); after the roll it sits at y 322-366 (about 185 px lower on iPad) under the card and its Edit/Delete buttons, and keeps moving as messages accumulate. With a roll card and the Combat panel docked below, the GM composer shows only as a 10 px sliver (desktop-1366 gm, desktop-1920 gm after Notes opens, android gm) and on iPad landscape step 17 the Edit/Delete buttons are cut in half and the composer is gone. The chat tab header also scrolls off the top. layoutShift reads 0, so the move is only visible in screenshots.  **Fix:** Scrolling message log with the composer pinned at the panel bottom and follow-the-bottom behaviour.

**Resolution:** `6f4476d8`, `698a3845`, `516656d3`: the composer's controls wrap and the panel scrolls inside its group, so the composer stays in view. Fixed after the final walk on android-tablet: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait and ipad-landscape (final/player-play/{profile}/player-a/17-send-roll): the log scrolls and the composer is pinned with Send visible. On android-tablet the panel is 288x214 and the player's Send sat off screen (y 602-646 in a 640 px viewport; measured, run final-live). `971ee7cd` (see gm-session-combat-audio-08): measured after the fix (run final-live2), Send is at y 536-580 inside the 640 px viewport for the GM and the player, in one row.

#### player-play-04: The chat message field collapses to a sliver between the selects and buttons in portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait |

![player-play-04 before](screenshots/player-play-04-before.webp)

Video: [player-play/ipad-portrait/player-a](media/before/player-play/ipad-portrait/player-a/video.webm) @ 00:19

**Observed:** The composer row packs "Myself", "Roll mode", "@doc", "Send" and a message field about 68 px wide; the typed "/roll 1d20+2" and the placeholder wrap over two lines. As GM, with extra buttons, the field shrinks to "Me / ssa". In landscape the field is about 250 px and reads fine.  **Fix:** Wrap the selects and "@doc" onto a second row in narrow panels so the field gets the full panel width.

**Resolution:** `6f4476d8`, `698a3845`, `51e07c8d`: the chat composer's controls wrap so Send stays on screen and the message field keeps its own row. Confirmed in the after walk (verification-player.md).

#### player-play-05: The default arrangement gives the stage about half the window, hides part of the map behind the docked panels and squeezes the panels into short slabs

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-05 before](screenshots/player-play-05-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:02

Checked on: ipad-portrait (player-play check run). The layout part is fixed (a large map with the side panels as tabs of one group). Fit on entry and a recentre control are not built, so this finding stays approved.

**Observed:** At 1920 the stage is about 935 px wide with an empty chat on the right; on iPad only about 6 columns (portrait) or 11 (landscape) are visible, and on android about 485 px of 1024 shows roughly 7 columns by 8 rows, with the second token half hidden by the status bar and no pan, zoom or fit control. With Chat, Actors and Combat open together each panel gets about 130-250 px and is cut mid-content (iPad landscape step 17; GM chat card cut at "1d20"). The scripted taps on the foe cell (15,7) and the status-bar-covered cell were blocked; those are harness limits (the script does not pan the map), not findings. This finding is the separate small-stage observation.  **Fix:** Narrower default dock (about 30 percent) so the stage keeps most of the window, fit the scene on entry with a recentre control, and a tabbed or collapsed dock on tablets. [proposal](findings/player.md#p-player-play-05)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-player.md).

#### player-play-06: Left tool rail clips its labels and runs off the window with no scroll

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-06 before](screenshots/player-play-06-before.webp)

Video: [player-play/desktop-1366/player-a](media/before/player-play/desktop-1366/player-a/video.webm) @ 00:02

**Observed:** The 48-52 px rail cuts "Select / Move", "Meas", "Cus", "Send emot", and for the GM "Regio" and "Snap: cell cente"; "Center on my token" wraps over four lines in dim grey and looks disabled with no reason. At 1366 and on iPad landscape the rail is cut after the first emotes; at 1920 the GM rail runs off the bottom. Rail buttons on android are about 43 x 45 px.  **Fix:** Icon buttons with accessible names and tooltips, a wider or scrolling rail, a stated reason when a tool is disabled.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-player.md).

#### player-play-07: Combat tracker rows read "Unnamed", no turn is named or highlighted and the player's own row is not marked

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-portrait, ipad-landscape (seen on screen); desktop-1920, desktop-1366, android-tablet (measured directly, not seen) |

![player-play-07 before](screenshots/player-play-07-before.webp)

Video: [player-play/ipad-landscape/player-a](media/before/player-play/ipad-landscape/player-a/video.webm) @ 00:42

**Observed:** Every combatant row reads "Unnamed". The header reads "Round 1 Current turn" with no name after it and no row is highlighted; after one Advance it reads "Round 2" with still no highlighted row. For the player the rows are full-width blue bars with the initiative number floating at the right, so they look like buttons. The desktop and android GM combat steps stopped before any combatant was added, so the rows were not reached there. The GM Advance step on iPad landscape was recorded no-feedback because the script waited for "Mock Hero A" (see Harness issues).  **Fix:** Show the token or actor name, show the current combatant in the header, give the player's own row a "You" tag, style rows as list items not blue buttons.

**Resolution:** `b4ffae72`, `a9b0fede`, `d27cd838`: combatants take the token or actor name, the tracker names the turn and highlights its row, and a player sees the current-turn label. Confirmed in the after walk (verification-player.md). Final walk: confirmed by picture on desktop-1920, desktop-1366, ipad-portrait and ipad-landscape (final/player-play/{profile}/player-a/20-see-my-turn, 22-read-presented-note): rows show actor names, the header reads "Mock Hero A's turn" and the current row has a blue left bar and a lighter fill. The own row has no "You" tag. android-tablet was not reached in the walk (the GM's add-selected step was blocked); the iPads had one combatant.

#### player-play-08: "No route to that point." names no cause and offers no recovery

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-play-08 before](screenshots/player-play-08-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:03

**Observed:** Dragging the own token produced only the toast "No route to that point." and the token stayed. The walls are visible but nothing marks the blocked target or says whether the cause is a wall, the movement budget, range or permission. run.json records no feedback within 15000 ms for the step although the toast appears. iPad skipped the drag (touch-drag unavailable on WebKit).  **Fix:** Name the cause ("A wall blocks that route", "Out of movement range", "You cannot move this token"), flash the target cell and show a ghost path before drop.

**Resolution:** `8c932716`: the no-route notice names the likely causes (a wall or closed door, a spot the token may not enter, no movement left). The server reasons and the ghost path are skipped by owner decision. Final walk: not walk-verified. No walk or live drag reached the no-route case: the walk's drag moved the token (final/player-play/desktop-1920/player-a/08-drag-own-token), and live drags across Hero B, Foe and the wall on all five profiles (run final-live2, play2.json) produced no notice; the cells across the wall were covered by a panel on four profiles. The wording change is unit-tested.


#### player-play-09: A presented note opens as an editor-style window titled "Sheet"

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-09 before](screenshots/player-play-09-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:23

**Observed:** The window tab says "Sheet"; the title appears up to three times (heading "Mock Briefing", a field labelled "Note", a fieldset also labelled "Note"), the body sits in a bordered box and a "Sort order 0" input (an author-side field) is shown to the player; the lower third is empty and on android the window runs past the viewport.  **Fix:** Window title = note title; body as readable text; hide Sort order and the duplicate title for readers; fit the window to the viewport with a scrolling body. A dedicated read-only reader component is optional and not proposed.

**Resolution:** `083345b2`: the note window is named by its own document, and the note sheet heading uses the shared panel title. A reader's sheet has no filled button. The window fit on the android viewport and whether Sort order shows to a reader were not re-checked. Confirmed in the after walk (verification-player.md).

#### player-play-10: Presenting a note gives the GM no confirmation and changes Default access silently

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-10 before](screenshots/player-play-10-before.webp)

Video: [player-play/desktop-1920/gm](media/before/player-play/desktop-1920/gm/video.webm) @ 00:23

**Observed:** After "Present to players" the button only lightens; nothing says who received the note. Default access reads "No access" before (1920) and "Can view" after, with the Per-user checkboxes still empty; at 1366 step 21 already reads "Can view". The only confirmation is the toast on the player's screen.  **Fix:** Inline notice or toast "Presented to 2 players", and say that presenting grants view access.

**Resolution:** `307510be`, `b6b86af9`: presenting a note confirms to the GM with the count of players online and says players can now view it. Fixed after the final walk: the walk showed no notice on the GM screen about 160 ms after the click, and a live measurement (run final-live) found none in 2.2 s, because the promise settled only after a 15 s silence window although the player received the note at once. `42794057`: presentNote resolves when the server's present_note broadcast arrives. Measured after the fix (run final-live2): the GM notice "Presented to 1 player who is online..." appears 21-22 ms (the desktops), 54 ms (ipad-portrait), 42 ms (ipad-landscape) and 48 ms (android-tablet) after the press.


#### player-play-11: The GM combat tracker is crowded, run-together and clipped

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-play-11 before](screenshots/player-play-11-before.webp)

Video: [player-play/desktop-1920/gm](media/before/player-play/desktop-1920/gm/video.webm) @ 00:19

**Observed:** Status "Not started No turn" runs together; Pause, Advance, Sort and End are active before combat starts and no Begin control shows on android; "Delete" wraps onto its own row; the heading and rows sit flush at the panel edge; "Add selected tokens (0)" is disabled with no reason and cut at the bottom; the combatant list is below the fold on android.  **Fix:** Panel padding, "Not started - no turn", disable or hide controls that cannot apply, a primary "Begin combat", rows grouped by purpose.

**Resolution:** `a9b0fede`, `79665f13`, `26770ef8`: the tracker header and bottom bar are rebuilt, rows are compact, and a player sees the notation field with the header in view. Confirmed in the after walk (verification-player.md).

#### player-play-12: The player's combat tracker shows GM controls

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | ipad-landscape |

![player-play-12 before](screenshots/player-play-12-before.webp)

Video: [player-play/ipad-landscape/player-a](media/before/player-play/ipad-landscape/player-a/video.webm) @ 00:42

**Observed:** The player's tracker shows "Notation [1d20]" and a "Roll all" button beside the round line; whether they work for a player was not tested.  **Fix:** Hide or disable GM-only controls for players.

**Resolution:** Declined by the owner (owner decisions log).


#### player-play-13: Toasts do not clear, stack and cover the top bar

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-13 before](screenshots/player-play-13-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:23

**Observed:** The "No route" toast from step 08 is still on screen at steps 10-17 on desktop (about 15 s) and about 19 s later on android; a second toast then stacks under it. Toasts cover the presence avatars and the settings wrench, and the presenting toast outlives the note on iPad. The toast close X on android is about 24 px.  **Fix:** Auto-dismiss errors after about 5-8 s and offset the stack below the top bar; add an "Open again" action to the presenting toast.

**Resolution:** `dcffbcd9`, `fda39bbd`: notices sit away from the Options close button. Final walk: partly confirmed. Placement is confirmed by picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-play/{profile}/player-a/22-read-presented-note): the toast stack sits top-left (x 66-370, y 100-236) and covers no presence avatar, Settings or dock close button. Measured live (run final-live2): the toast is 305x62 at (65,100), its dismiss is 44x44, and it is gone 4.6 s after 700 ms. The stack covers the presented note's title bar (221 px wide, 26 px high on desktop-1920), and a stale turn toast stays on desktop (see Final walk: new findings).


#### player-play-14: Roll card shows an unlabelled die chip, an empty button and Edit/Delete in the same loud blue

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-14 before](screenshots/player-play-14-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:19

**Observed:** Under the total a bare chip ("19", "12", "9") has no label; the formula is small grey monospace; the GM sees an empty dark button between "Remove this die" and "Replace this die's face". Edit and Delete sit about 4 px apart in saturated blue, with nothing distinguishing the destructive one; the timestamp has no date. Whether Delete confirms or undoes was not exercised.  **Fix:** Label the die result, remove or label the empty control, secondary or overflow styling for message actions, danger style and spacing for Delete.

**Resolution:** `3aebd9ea`, `4b7f220e`, `f119934f`: the roll chip's accessible name starts with its visible total, message actions move into a context menu with a delete icon, and the roll editor is collapsed. Confirmed in the after walk (verification-player.md).

#### player-play-15: Chat tabs and controls share one blue, the selects are unlabelled and use a different font

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-15 before](screenshots/player-play-15-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:02

**Observed:** "All", "General" and "GM" are all filled blue with only a bolder "All" for the active tab; the same blue marks "@doc", Send, Edit, Delete and tool state. "Myself" and "Roll mode" give no label for what they set and render in a serif default at about 11-12 px; the placeholder "Message #General" is dim monospace.  **Fix:** Active tab filled and inactive muted, filled blue reserved for the primary action, labels for the selects, inherited app font.

**Resolution:** already in the code before this run: the tabs follow the selected style, Send is the one primary button, and the composer selects are labelled (`Select` `label` in `Composer`), share one font and default to Myself and Public. Final walk: partly confirmed. By picture on desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet (final/player-play/{profile}/player-a/17-send-roll): the tabs read selected against neutral, Send is the only solid blue control and the selects share the app font. Measured live on desktop-1920 and android-tablet (run final-live2, sel.json): the selects are buttons named "Speak as" and "Who sees the roll" (aria-label), 16 px font, 38 px high on desktop and 44 px on android. Neither select shows visible label text.


#### player-play-16: The stage is empty and unlabelled when the world is entered

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape |

![player-play-16 before](screenshots/player-play-16-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:02

**Observed:** Right after enter-world (320-500 ms desktop, 755-1172 ms iPad) the stage is a dark grid with one small dot or a black rectangle, no map or tokens, no spinner or "Loading scene" text; the map appears later.  **Fix:** A "Loading scene" placeholder or skeleton until the scene art is ready.

**Resolution:** `3e9d4466`, `0265bbb9`: the stage reveals the map once its pictures load, with a spinner, and empty panels show an icon and one next step. Confirmed in the after walk (verification-player.md).

#### player-play-17: Selecting a token takes 0.4 to 1.6 s and shows no pressed state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-17 before](screenshots/player-play-17-before.webp)

Video: [player-play/ipad-portrait/player-a](media/before/player-play/ipad-portrait/player-a/video.webm) @ 00:14

**Observed:** select-own-token feedbackMs 425/437 (desktop), 483 (android), 1420-1604 net on iPad (floors 73-109). On iPad step 7 both tokens still look identical, with no ring or label; the GM's selection on iPad showed the olive ring and name (1270-1334 ms).  **Fix:** Show the selection ring at touch-down; a progress cue if the wait can pass 1 s.

**Resolution:** already in the code before this run: the select tool picks on pointerdown and the highlight is drawn on the token at once; the measured 0.4 to 1.6 s is emulator timing. Final walk: confirmed by live measurement on all five profiles (run final-live2, play.json): the first changed frame after a tap or click on the token is 100 ms (desktop-1920), 81 ms (desktop-1366), 80 and 76 ms (the iPads) and 110 ms (android-tablet). The pictures show the olive fill, yellow ring and name label (final/player-play/{profile}/player-a/07-select-own-token).


#### player-play-18: Launcher, panel and note taps take 0.4 to 0.9 s with no pressed state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape |

![player-play-18 before](screenshots/player-play-18-before.webp)

Video: [player-play/ipad-portrait/player-a](media/before/player-play/ipad-portrait/player-a/video.webm) @ 00:16

**Observed:** Launcher, panel and note taps need 429-858 ms (floors 8-109 ms) and closing a note 685/934 ms; below 1 s but well above 0.1 s, with no visible pressed state. Emulation overhead is a possible cause (unverified).  **Fix:** Add a pressed state on the controls.

**Resolution:** already in the code before this run: every button has a pressed fill (`button:where(:active:not(:disabled))`); the timings are emulator figures. Final walk: confirmed by live measurement on all five profiles (run final-live2, play.json): a launcher row pressed with the mouse scales to .985 on all five, the background also changes on the touch-like profiles, and the launcher opens in 7-15 ms. The walk's launcher feedback is 176 ms (ipad-portrait) and 188 ms (ipad-landscape). A mouse press stands in for touch.


#### player-play-19: Each actor is three same-weight rows, and the player also sees the foe

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

![player-play-19 before](screenshots/player-play-19-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:18

**Observed:** "Mock Hero A", "Open sheet" and "Locate on scene" each fill a full-width row of equal weight, then "Mock Foe", "Open sheet"; nothing groups the actions with their actor. The list is clipped at the panel bottom. The player sees "Mock Foe" in the list; whether that is intended could not be determined (open question).  **Fix:** One card per actor with the name and two compact action buttons on the right.

**Resolution:** `77c633e5`: the actors panel is a list with the token controls moved into the inspector. Confirmed in the after walk (verification-player.md).

#### player-play-20: Actor sheet controls differ in height and style, and the window title says only "Sheet"

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

![player-play-20 before](screenshots/player-play-20-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:18

**Observed:** Text inputs are about 40 px tall and filled; the Faction and Shape selects are about 18 px tall with the browser default look; labels sit tight to fields; a blank 22 px bar sits above the "Sheet" tab, which reads "Sheet" for actors and notes alike.  **Fix:** One control height and input recipe for selects; show the document name in the window title.

**Resolution:** `083345b2`, `73625e3a`: a sheet window is named by its own document and sheet controls share the field and button recipe. Confirmed in the after walk (verification-player.md).

#### player-play-21: A player must choose the Select / Move tool first, with no hint, before a token can be moved

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | android-tablet |

![player-play-21 before](screenshots/player-play-21-before.webp)

Video: [player-play/android-tablet/player-a](media/before/player-play/android-tablet/player-a/video.webm) @ 00:02

**Observed:** After entering the world no tool is active; the player taps Select / Move (step 6), then the token (step 7), then drags (step 8): three steps for one move, with no tap-to-move alternative visible.  **Fix:** Default players to Select / Move. [proposal](findings/player.md#p-player-play-21)

**Resolution:** `fbef469a`, `56d166ec`: every user starts on the select tool, and selecting a token is implied. Confirmed in the after walk (verification-player.md).

#### player-play-22: Touch targets and text on tablets are small

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait, ipad-landscape, android-tablet |

![player-play-22 before](screenshots/player-play-22-before.webp)

Video: [player-play/android-tablet/player-a](media/before/player-play/android-tablet/player-a/video.webm) @ 00:18

**Observed:** GM checkboxes ("Ghost other levels", "Also pause audio", "Hide Group") are about 12-16 px; launcher rows about 36 px; android toast close about 24 px, status-bar "Enable audio" about 20 px, login inputs 38 px, selects at about 12 px text; rail buttons about 43 x 45 px. Primary buttons and tabs are 44 px or more.  **Fix:** 44 px minimum rows and checkbox hit areas, 16 px input text.

**Resolution:** `6eeb5c41`, `ff0f2ee6`: on a coarse pointer buttons, selects and text inputs are at least `--input-height-coarse` (44 px) tall, checkbox and radio labels are too, and buttons, tabs, menu items and links get a 44 px hit area. That covers the launcher rows, the toast close, the Enable audio chip and the login inputs. The after walk (verification-player.md) judged it regressed. Final walk: confirmed by live measurement on desktop-1920, both iPads and android-tablet (run final-live2, play.json): on coarse-pointer profiles the toast dismiss is 44x44, the Enable audio chip 44 px high (24 px on desktop with a mouse), Restore Chat 44 px, selects 44 px and the GM checkbox rows 44 px on android-tablet (21 px on desktop with a mouse); select text is 16 px. The pictures show launcher rows 44 px apart on ipad-portrait and android-tablet (final/player-play/{profile}/player-a/09-open-launcher) and 44 px login inputs. The after walk judged it regressed; it is not.


#### player-play-23: Notes panel rows put Delete beside the note name and its fields clip

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

![player-play-23 before](screenshots/player-play-23-before.webp)

Video: [player-play/desktop-1366/gm](media/before/player-play/desktop-1366/gm/video.webm) @ 00:21

**Observed:** "Mock Briefing", "Delete" and "Move to" are equal-weight buttons in one row with no visible confirmation; at 1366 the "Note name / Create" row is cut off at the window bottom with no scrolling.  **Fix:** Delete and Move in a row menu, confirm or offer undo on delete.

**Resolution:** `c3c61646`: Delete confirms before it removes a note and Move to and Delete sit in one labelled group; the panel scroll rule keeps the create row reachable. Not re-walked.


#### player-play-24: The top bar shows the raw world id and identical "U" avatars, and the world row does not look clickable

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-24 before](screenshots/player-play-24-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:02

**Observed:** The bar reads "world <uuid>" (cut with an ellipsis for the GM on iPad) instead of "Synthetic Test World"; three presence avatars all show "U"; on iPad portrait the GM's "Pause game" wraps and "Also pause audio" overlaps the avatars; on the world list the row is styled like a text field with no arrow.  **Fix:** Show the world name, names or initials with a tooltip on avatars, an icon-only pause on narrow widths, a button style on the world row.

**Resolution:** `3a8848ba`, `d0198122`: the top bar shows the world's display name and collapses into a flyout and one pause toggle on narrow widths. `d0ca4e9b`: a presence badge gets a stable colour per member, and `9e0d1ae1`, `d5a31aa9` make world rows read as the primary way in. The initials on the chips still come from the member names; that part was not re-checked. Confirmed in the after walk (verification-player.md).

#### player-play-25: A small layout shift when the login screen and the presented note appear

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, android-tablet |

![player-play-25 before](screenshots/player-play-25-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:01

**Observed:** layoutShift 0.033/0.046 at open-app on desktop, 0.061 on android and 0.048 when the note arrives on android (desktop 0.008/0.022); all below the 0.1 good threshold.  **Fix:** Reserve space for the login card and the presented-note window.

**Resolution:** `bbc118b6` (login loading box), `4018607e` (a new floating window lays out at its real size before the first paint; the layout shift measured 0.0355 before and 0 after). Fixed after the final walk: the walk measured a first-paint shift of 0.0168, 0.0239 and 0.0325 at open on desktop-1920, desktop-1366 and android-tablet, and none above 0.005 in steps 18-23, including the note's arrival on android-tablet. `1b58bd96` (see gm-session-table-22): measured after the fix, 0 to 0.00003 on all three (run final-fix3).


### Functional bugs

#### player-play-BUG-01: A black hexagon (the 3D dice overlay) stays on the stage after a roll, darkens it and blocks taps (suspected)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-BUG-01 before](screenshots/player-play-BUG-01-before.webp)

Video: [player-play/desktop-1920/gm](media/before/player-play/desktop-1920/gm/video.webm) @ 00:20

Checked on: the `dice-3d-gesture.spec.ts` e2e (right click reaches the stage with dice showing, left click dismisses, mouse and touch drags in progress finish) and the `DiceOverlay.test.ts` unit tests; no ux:walk check run.

**Resolution:** The black die is fixed (lit and cleared after each roll). The dismiss layer no longer covers the stage: only a new left press (left button, touch or pen tip) on the stage canvas dismisses the dice; right and middle presses, their context menu, and a press or drag already in progress reach the map as with no dice.

**Observed:** After the player rolls, a solid black hexagon with no faces or numerals covers the centre of the stage (150-230 px on iPad, hiding the player's token); the whole stage goes near black on desktop and stays through the note and its close. For the GM it persists through the combat steps and covered the cells the script tapped: GM step 10 was blocked by button.dice3d-dismiss on desktop, iPad portrait and android, and every dependent step (add tokens, roll initiative, begin combat, advance) was skipped, so no player reached a combat turn. No visible dismiss control appears in any screenshot. It may be a software-WebGL artefact of the emulated or headless runs (unverified); desktop is real Chromium. Evidence on the three device families: media/before/player-play/desktop-1920/player-a/15-send-roll.png and media/before/player-play/desktop-1920/gm/10-select-hero-a.png (desktop); media/before/player-play/ipad-portrait/player-a/15-send-roll.png and media/before/player-play/ipad-portrait/gm/10-select-hero-a.png (ipad-portrait); media/before/player-play/android-tablet/gm/10-select-hero-a.png and media/before/player-play/android-tablet/gm/09-choose-select-tool.png (android-tablet).  **Steps to reproduce:** 1. Log in as the player and as the GM in the same world. 2. As the player send /roll 1d20+2. 3. Look at the stage on both screens: the black hexagon covers the centre. 4. As the GM choose Select and tap a token under it; the tap lands on button.dice3d-dismiss and nothing is selected.  **Related:** Same cause as gm-session-combat-audio-BUG-01 (the hexagon after Roll all).  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

#### player-play-BUG-02: End-my-turn is unconfirmed for a player whose combatant comes from an app-placed token (not seen on screen)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-BUG-02 before](screenshots/player-play-BUG-02-before.webp)

Video: [player-play/desktop-1920/gm](media/before/player-play/desktop-1920/gm/video.webm) @ 00:20

**Observed:** Not seen on screen: the GM's begin-combat never completed, so see-my-turn and end-my-turn were not run on any profile (run.json notes). Tokens the app places are linked and resolve their owner through their actor by design; the walk seed never set the actor's owner, so nothing resolved to a player (fixed in the seed; the related "Center on my token" and "See as" symptoms are fixed, see player-character-BUG-01 and gm-session-table-04). End-my-turn stays unconfirmed until a combat walk reaches a player's turn.  **Steps to reproduce:** 1. GM places tokens with the place tool. 2. GM creates a combat and adds the tokens. 3. Begin combat. 4. As the player look for the turn indicator and end-my-turn control; as GM open "See as" and look for the player.  **Related:** Same cause as player-character-BUG-01 and gm-session-table-04.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** `cea79e2a`: ownership resolves through the actor (`effectiveOwner`), `See as` lists players who own a token, and the walk seed sets the actor's owner; verified: the turn passes to the next combatant's row. Confirmed in the after walk (verification-player.md).


#### player-play-BUG-03: Present to players changes the note's Default access (suspected)

| Severity | Status | Profiles |
|---|---|---|
| Minor | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

![player-play-BUG-03 before](screenshots/player-play-BUG-03-before.webp)

Video: [player-play/desktop-1920/gm](media/before/player-play/desktop-1920/gm/video.webm) @ 00:23

**Observed:** Default access reads "No access" before pressing "Present to players" and "Can view" after (desktop-1920 steps 21 and 22; iPad and android likewise). Possibly intended; no message says so.  **Steps to reproduce:** 1. As GM open the note, leave Default access at No access. 2. Press Present to players. 3. Re-read the Default access field.  **Related:** See player-play-10.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** Not a product defect: presenting a note lets every player view it, by design. The missing message is added under player-play-10 (`307510be`, `b6b86af9`: the GM's notice says players can now view it).


#### player-play-BUG-04: The tracker status "Current turn" ends without a name and no row is highlighted (suspected)

| Severity | Status | Profiles |
|---|---|---|
| Major | fixed | ipad-portrait, ipad-landscape |

![player-play-BUG-04 before](screenshots/player-play-BUG-04-before.webp)

Video: [player-play/ipad-landscape/player-a](media/before/player-play/ipad-landscape/player-a/video.webm) @ 00:42

**Observed:** The header reads "Round 1 Current turn" and then nothing; after Advance it reads "Round 2" with no highlighted row. The turn highlight exists in source but no turn was set.  **Steps to reproduce:** 1. GM creates a combat, adds tokens, rolls initiative, begins combat. 2. Read the header and rows. 3. Advance once and read again.  **Related:** Same cause as gm-session-combat-audio-BUG-02; the combatant names are covered by the "Unnamed" finding.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** The tracker status names the combatant and highlights the row (verified on iPad landscape and desktop-1920).


#### player-play-BUG-05: Dragging the player's own selected token returns "No route to that point." (candidate, unconfirmed)

| Severity | Status | Profiles |
|---|---|---|
| Major | skipped | desktop-1920, desktop-1366, android-tablet |

![player-play-BUG-05 before](screenshots/player-play-BUG-05-before.webp)

Video: [player-play/desktop-1920/player-a](media/before/player-play/desktop-1920/player-a/video.webm) @ 00:03

**Observed:** The token stayed where it was and the toast appeared. The script's drag target may have been an unroutable cell (walls are visible), so this is not confirmed; the theory that missing token ownership causes it is unverified.  **Steps to reproduce:** 1. Log in as the player, enter the world, choose Select / Move. 2. Tap the own token. 3. Drag it to another cell. 4. Read the toast.  **Related:** See player-play-08.  Tracked in [docs/CLOSED_BUGS.md](../CLOSED_BUGS.md).

**Resolution:** Not a product defect: the walk's drag target was an unroutable cell; the walk's own-token drag now passes and `8c932716` words the notice with its likely causes.


### Harness notes

- player-join desktop (player-b, both profiles): step 5 open-invite-entry has no control to open; the invite form is always visible, so its timing and screenshot add nothing.
- player-join desktop (player-b): step 8 see-tour-offer only waits, feedbackMs 9-10 ms is not an interaction timing.
- player-join desktop (player-b): type-invite-code feedbackMs 394 (1920) vs 135 (1366) for the same action, probably timing noise.
- player-join desktop (all steps): screenshots are taken after the transition, so loading states between click and result are invisible; keyboard is null so no keyboard estimates exist; no error path (wrong password, bad invite) is scripted.
- player-join desktop: world state differs between profiles (red wall lines on 1920 map only, two blue tokens on the 1366 player-b run); the seed is not reset between profiles.
- player-join ipad (both profiles, player-b): step 08 screenshot is identical to step 07 because the toast was already up; step 05 only focuses the field.
- player-join ipad (player-a, player-b): type steps feedbackMs (for example 1109 and 1812 ms portrait player-a) likely include typing time; player-a floorMs (74.6 / 77.6) is about ten times player-b (6.9 / 9.0), so roles are not comparable. Keyboard screenshots were not viewed (covered false). Layout shift is Chromium-only.
- player-join android-tablet (player-b): step 5 open-invite-entry is a tap with no screen change.
- player-join android-tablet (both roles): keyboard is a fixed-size dark band (top 371.2 of 640), not a real keyboard; portrait was not captured; player-a never uses the invite path; step 4 (player-a, "log-in") screenshot shows the worlds list, the result of the tap, not the tap.
- player-character desktop (both profiles) step 10 scroll-sheet: blocked because the UI does not scroll (UI cause, see the sheet finding), not a script aim error; the step 9 and 10 screenshots are identical. The flow still reports outcome complete.
- player-character desktop step 12 find-own-token: the script uses the row button "Locate on scene" and never the rail "Center on my tokens" control.
- player-character desktop, ipad, android step 14 select-own-token: the script clicks the canvas centre and assumes the located token is there; with two identical tokens it cannot verify the own token, and on ipad the screenshots show the tokens away from the centre, so the tap may have missed (this likely explains the missing selection ring there).
- player-character desktop step 8 search-own-actor: "Hero" matches both Mock Hero A and B, so the row is chosen by script not ownership and the run hides the ownership finding.
- player-character android-tablet step 4 "log-in": screenshot shows the worlds page, the result of the tap.
- player-character ipad: swipe/scroll is a tool limit on WebKit; iPad screenshots 02, 03 and some keyboard shots were not opened by the reviewer.
- player-character android-tablet: only player-a exists; keyboard is a fixed estimate band.
- player-play desktop, android (player-a) step 8 drag-own-token: marked no-feedback after 15000 ms although the screenshot shows the "No route" toast, and the toast was not counted; the target cell and path are not recorded and may be unroutable. iPad skipped the step (touch-drag unavailable on WebKit).
- player-play desktop, android step 12 / 11 roll-from-sheet and open-own-sheet: the target is an unscoped hashed class (button.svelte-cbc1b3, button.open-sheet); the script should locate controls by role or name. The offscreen outcome is also a real UI block (see Blocker findings).
- player-play desktop, ipad, android (gm) steps 10, 12, 14 select-hero-a / select-hero-b / select-foe: the script taps grid cells without panning; cell (15,7) lies outside the visible stage (offscreen on iPad portrait and android, covered by header.svelte-1729roq on iPad landscape, div.dv-void-container and button.svelte-1729roq on desktop) and a status-bar-covered cell (android) is likewise out of reach. These are harness limits; the script should use Locate on scene or the panel instead. The step 10 block by button.dice3d-dismiss is a UI matter (BUG-01).
- player-play (all profiles): steps 11, 13, 15-18 (gm) were skipped by dependency and see-my-turn and end-my-turn (player) never ran, so the combat-turn part of the flow is unobserved on every profile.
- player-play ipad landscape (gm) step 18 advance-to-hero-a: marked no-feedback because the script waited for "Mock Hero A" in the current row while rows read "Unnamed"; the screenshots show Round 1 to Round 2, so the tap worked and the check failed.
- player-play ipad (player-a) step 10 and 11: the screenshots are identical (nothing changed), and the portrait and landscape player-a folders hold stale files (media/before/player-play/ipad-portrait/player-a/16-open-launcher.png to media/before/player-play/ipad-portrait/player-a/19-close-presented-note.png in portrait, media/before/player-play/ipad-landscape/player-a/16-read-presented-note.png and media/before/player-play/ipad-landscape/player-a/17-close-presented-note.png in landscape) that run.json does not list; the reviewer ignored them.
- player-play desktop: the two roles ran concurrently and the GM steps 6-9 start 18 s after step 5 (videoOffsetMs 840 to 19443), so the GM script met the player's dice overlay; ordering the roll before the GM token steps caused the block.
- player-play ipad: WebKit cannot do touch-drag or scroll in this tool and layoutShift is Chromium-only; no keyboard estimate covered a field on any play step, and keyboard estimates are not a real keyboard. android: portrait not captured, player-a steps 11-13 near-duplicates.

## rest-notes-tables: Notes and rollable tables

### Strengths

- The launcher lists all 12 panels with an icon and a plain label; Notes and Tables are one tap each (63 and 51 ms desktop, 214 and 171 ms iPad). Evidence: docs/ux-audit/media/before/rest-notes-tables/desktop-1920/gm/06-open-launcher.png
- Creating a note is a short loop: type a name, Create turns solid blue, the field clears, the row appears and its sheet opens (78 ms desktop). Evidence: docs/ux-audit/media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Keyboard focus is visible on the note-name field and the selected table folder row. Evidence: docs/ux-audit/media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Drawing from a table is one tap: Count and a blue Draw button share a line near the top, and the result reaches chat 77 ms later (floor 4.3 ms). Evidence: docs/ux-audit/media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png
- Note sheet access control is explicit: a default-access select plus a per-user checklist with clear checked state. Evidence: docs/ux-audit/media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png
- Rows in the notes and tables panels share one pattern (drag handle, name, Delete, action), so the modules read as siblings. Evidence: docs/ux-audit/media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png

### Findings

#### rest-notes-tables-01: Note sheet clips its body; the Edit button cannot be reached

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-01 before](screenshots/rest-notes-tables-01-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The sheet window ends at about y=685 in the middle of the "ux-gm" permission select. The note body and the Edit button below it cannot be seen, and the window does not scroll (the script reports the button outside the visible area, step 10 blocked, steps 11-12 skipped). A user cannot edit a new note's text from this sheet. On iPad the tool cannot scroll, but the screenshot shows the same clipping. Same as player-play-02 and player-character-01 (floating sheet clips, no scroll).  **Fix:** Make the floating-window body a scroll container; put the note body and Edit action above the access settings, or collapse access settings by default.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-02: Docked Notes and Tables panels push their create controls and lists off-screen

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-02 before](screenshots/rest-notes-tables-02-before.webp)

Video: [rest-notes-tables/ipad-landscape/gm](media/before/rest-notes-tables/ipad-landscape/gm/video.webm) @ 00:06

**Observed:** With Chat, Notes and Tables docked together, iPad Tables shows only search, "All tables" and "New folder..." so the Mock Weather row cannot be tapped (step 15 blocked). On desktop the table row shows but the new-table name field and button are cut at the bottom edge (a sliver at y~1040), so a table cannot be named or created (step 17 blocked). Opening Tables also shrinks Notes so its "Note name"/Create row disappears on iPad. Same as gm-scene-prep-01 (docked panels clip without scrolling).  **Fix:** Make panel content scroll; move the "new table" input above the list so it is always visible.

**Resolution:** `516656d3`, `5c5a9ebc`: docked panels scroll inside their group and the default dock gives the working panels the room, so the create controls and lists stay reachable. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-03: Table sheet hides the rows, the main content of a table

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920 (iPad not reached; same window size, inferred to match) |

![rest-notes-tables-03 before](screenshots/rest-notes-tables-03-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The Mock Weather sheet shows Table, Count, Description, Draw rule, Notation, then the "Rows" heading at the very bottom edge with no rows visible. The user cannot see or edit what a draw can return. Same as player-play-02 (floating sheet clips, no scroll).  **Fix:** Scrollable window body; put Rows directly under the name, with draw rule and notation below.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-04: Empty Chat holds half the column while Notes and Tables are squeezed

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-04 before](screenshots/rest-notes-tables-04-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Chat keeps about 500 px of mostly empty space (desktop) while Notes below gets 500 px with one or two rows, and Tables is squeezed when added. Space is divided evenly, not by content. Same as gm-first-run-04 (default dock split).  **Fix:** Size docked groups by content, or give new panels the space of the largest empty one. [proposal](findings/rest.md#p-rest-notes-tables-04)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-05: Two sheets stack with the same generic "Sheet" tab and hide each other

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 (iPad not reached) |

![rest-notes-tables-05 before](screenshots/rest-notes-tables-05-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Opening the table sheet puts a second window offset about 56 px over the note sheet. Both tabs read "Sheet" with the same icon; the name appears only in the large heading. The earlier window is partly visible ("Synt", "Default") and its fields look interactive.  **Fix:** Title the tab or window with the document name and type ("Note: Synthetic Lore"); stack with a visible offset titlebar.

**Resolution:** `083345b2`, `477aa85f`: a sheet window takes its document's name and a panel can supply its own title. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-06: Draw result in chat is bare and duplicated

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 (iPad not reached) |

![rest-notes-tables-06 before](screenshots/rest-notes-tables-06-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The chat card shows a boxed "2", then "Rain", then "Rain" again, with no table name and no roll notation (1d4). A player cannot tell which table was drawn or what the 2 means.  **Fix:** Header "Mock Weather - 1d4 = 2", then the row text once.

**Resolution:** `351d4bd7`, `7dfa5088`: a table draw card shows the table name, roll and result, with the result as the main line. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-07: Row actions: Delete looks like every other button, no confirmation seen, "Move to" and the drag handle are unclear

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-07 before](screenshots/rest-notes-tables-07-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Name, Delete and Move to are three equal-weight dark buttons side by side; Delete has no destructive styling. The grip glyph has no label. "Move to" does not say what it moves to. Whether Delete asks for confirmation or offers undo was not exercised (unverified).  **Fix:** Style Delete as destructive and separate it from the name; ask for confirmation or offer undo; "Move to folder..." with a tooltip or label on the handle.

**Resolution:** `c3c61646`: Delete asks to confirm, row actions sit in a labelled group (Move to), and the grip has a tooltip. Row actions are quiet buttons instead of three filled ones; `90b3fe66` makes Delete a danger button and puts it last in the note row. Final walk: confirmed. By picture on desktop-1920 and ipad-landscape (final/rest-notes-tables/{profile}/gm/07-open-notes, 09-create-note): each note row is grip, name, Move to and a red-outlined Delete last. Measured live on all five profiles (run final-live, rest-a.json): Delete opens 'Delete "Mock Briefing"?' with Cancel and Delete; the grip is 44x44 and the row 44 px high (50 on ipad-landscape and android-tablet). The grip tooltip was not read. In a narrow panel the name and Move to wrap (see Final walk: new findings).


#### rest-notes-tables-08: Touch targets on iPad are under 44 px in the lists and launcher

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

![rest-notes-tables-08 before](screenshots/rest-notes-tables-08-before.webp)

Video: [rest-notes-tables/ipad-landscape/gm](media/before/rest-notes-tables/ipad-landscape/gm/video.webm) @ 00:04

**Observed:** Delete and Move to are about 36 px tall and 46-76 px wide with 4 px gaps (measured from the screenshot at assumed 1:1 scale). Launcher rows are about 36 px high; Create is about 44 px. Delete next to Move to risks a wrong tap on the destructive action. Emulated touch, not a real device.  **Fix:** Increase touch height to 44 px and add a gap before Delete.

**Resolution:** `ff0f2ee6`: every control gets a 44 px touch hit area on a coarse pointer. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-09: On-screen keyboard estimate covers the note-name field

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

![rest-notes-tables-09 before](screenshots/rest-notes-tables-09-before.webp)

Video: [rest-notes-tables/ipad-landscape/gm](media/before/rest-notes-tables/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** run.json estimates the keyboard top at y 483.7 while the field bottom is 674.5, so the name field in the lower-right panel would be hidden while typing. Estimate only; no keyboard screenshot was listed for this step.  **Fix:** Move Note name and Create above the list.

**Resolution:** `71251768`: the keyboard inset scrolls the focused field into view. Final walk: confirmed by live measurement with the keyboard emulated by a viewport shrink (run final-live, rest-a.json): the Create field is fully visible on ipad-portrait and ipad-landscape; on android-tablet it is not fully visible after the resize alone and is visible after the native scroll into view (y 283-327). The walk's own keyboard picture is an estimate overlay, not a resize; no device was used.


#### rest-notes-tables-10: Canvas backdrop changes from dark to tan when the sheet opens

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-10 before](screenshots/rest-notes-tables-10-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** In steps 06-08 the scene area is dark (black on iPad) with a faint grid; in step 09 it becomes tan with a heavy grid as the sheet opens, reading as a flicker unrelated to the action. Cause not determined (scene loading or emulation). Desktop layoutShift 0 at step 09. Same as gm-scene-prep-08 (blank stage, no loading state).  **Fix:** Show a loading state for the scene until the map is drawn.

**Resolution:** `3e9d4466`, `0f90c12c`: the stage reveals the map once its pictures load, and the drawing buffer is preserved so WebKit shows the map on an idle canvas. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-11: Notes have no folders while tables do

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | approved | desktop-1920, ipad-landscape |

![rest-notes-tables-11 before](screenshots/rest-notes-tables-11-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The Tables panel offers "New folder..." and "All tables"; the Notes panel has none, and the script reports nesting only under another note. Organising notes differs from tables.  **Fix:** Treat as backlog; at minimum explain nesting. [proposal](findings/rest.md#p-rest-notes-tables-11)

**Resolution:** Not built; logged in [docs/TODO.md](../TODO.md). Folders for notes, as tables have them (low priority).


#### rest-notes-tables-12: Tool rail labels are truncated

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-12 before](screenshots/rest-notes-tables-12-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Left rail labels are cut ("Select", "Meas", "Regio", "Cente on my token") and wrap over three lines in a 52 px column. Outside this flow but present in every screenshot. Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).  **Fix:** Icons with tooltips, or a wider rail.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-13: Typing echo is slow on the emulated iPad

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | ipad-landscape |

![rest-notes-tables-13 before](screenshots/rest-notes-tables-13-before.webp)

Video: [rest-notes-tables/ipad-landscape/gm](media/before/rest-notes-tables/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** type-note-title 469 ms and type-password 365 ms against floorMs 30.4 (about 440 and 335 ms over); desktop 88 and 43 ms. Emulated WebKit; may be a tool cost rather than the app. Under 1 s, so no progress indicator is called for.  **Fix:** If real, reduce input latency; verify on a device first.

**Resolution:** Not a code defect: typing latency on emulated WebKit; the finding itself says it may be a tool cost and no product cause was found.


#### rest-notes-tables-14: Redundant headings and raw ids

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-14 before](screenshots/rest-notes-tables-14-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Each panel repeats its title ("Notes" tab and "Notes" heading); the note sheet repeats the title as heading and "Note" field; the top bar shows a raw world UUID; FX and Conditions share the same sparkle icon in the launcher. Same as gm-first-run-06 (raw world id) and player-character-20 (shared sparkle icon).  **Fix:** Drop the duplicate headings, show the world name, give Conditions its own icon.

**Resolution:** `7dcb09b2`, `477aa85f`: a panel's heading shows only when the tabs collapse to icons, and sheets show document names. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-15: Native selects look different from text inputs

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-15 before](screenshots/rest-notes-tables-15-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:02

**Observed:** "No access", "Full control" and "Formula" are set in a much smaller type than the inputs and have a lighter system-style fill; the Notation field beside it is full size. Same as gm-scene-prep-16 (native selects).  **Fix:** Use the same font size and field styling as the inputs.

Fixed: selects now share the text inputs' font, size, border and chevron.

**Resolution:** `73625e3a`, `d55a86a1`: selects, fields and choice controls share one themed control recipe, and short lists use the app dropdown. Confirmed in the after walk (verification-rest.md).

#### rest-notes-tables-16: Placeholder text is dim

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-notes-tables-16 before](screenshots/rest-notes-tables-16-before.webp)

Video: [rest-notes-tables/desktop-1920/gm](media/before/rest-notes-tables/desktop-1920/gm/video.webm) @ 00:01

**Observed:** "Search notes", "Note name" and the disabled Create label are low-contrast grey on dark navy. Judged by eye, not measured. Same as gm-scene-prep-18 (low-contrast text).  **Fix:** Raise placeholder contrast with theme tokens.

**Resolution:** `ee095ce2`, `fe446734`: placeholders use the audited muted text colour and the label token is 14 px. Final walk: confirmed. By picture on desktop-1920 and ipad-landscape (final/rest-notes-tables/{profile}/gm/07-open-notes, 08-type-note-title): the Search notes and Note name placeholders read mid grey on dark navy. Measured live on all five profiles (run final-live, rest-a.json): 4.66:1.


## rest-assets: Assets

### Strengths

- The launcher lists every panel with an icon and a plain name; the asset browser is found in 2 taps (53 and 98 ms). Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/06-open-launcher.png
- The browser layout is coherent: folder tree left, filter row (search, tag filter, kind, sort, favorites, grid/list) above the thumbnail grid; "All assets" shows a selected outline. Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Upload gives a visible result: the new thumbnail appears and a "synthetic-upload.png" row with a green check shows completion (341 ms). Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/08-upload-image.png
- The preview pane is informative: large image, name with rename pencil, dimensions, type, size, original format, tag chips and an "Add tag..." field. Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/12-open-asset-preview.png
- Tag add and search respond visibly: a "synthetic" chip with a remove x (133 ms), and a search field with a clear x and focus ring. Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/14-search-assets.png
- Opened folder state is clear: the folder gets a focus outline and the grid narrows to its contents. Evidence: docs/ux-audit/media/before/rest-assets/desktop-1920/gm/11-open-folder.png
- Focus ring is visible and consistent (blue outline) on inputs. Evidence: docs/ux-audit/media/before/rest-assets/ipad-landscape/gm/02-type-username-keyboard.png

### Findings

#### rest-assets-01: Asset panel content is clipped and does not scroll, so the preview's delete control cannot be reached

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-01 before](screenshots/rest-assets-01-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:04

**Observed:** With the preview open, the pane runs past the bottom of the panel. The "Add tag..." field and a further row are cut at the panel edge with no scrollbar. The walk could not reach Delete (step 15 blocked, step 16 skipped). On iPad the grid is cut after one row and no tile could be reached (step 12 blocked). Same as gm-scene-prep-01 (docked panels clip without scrolling).  **Fix:** Give the preview pane its own scroll container, or pin its actions in a footer.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-rest.md).

#### rest-assets-02: Default arrangement gives half the right dock to an empty chat while Assets is cramped

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, ipad-landscape |

![rest-assets-02 before](screenshots/rest-assets-02-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Chat fills the upper ~500 px with no messages while Assets gets about 500 px (iPad: starts at y 420 of 834) with folders, filters, upload, grid and preview all squeezed. A large empty region sits above clipped content. No reset-layout control exists (measured directly). Same as gm-first-run-04 (default dock split).  **Fix:** Open Assets with more height or as a floating window, and add a reset-layout control. [proposal](findings/rest.md#p-rest-assets-02)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-rest.md).

#### rest-assets-03: Keyboard estimate covers the folder-name field on iPad

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-landscape |

![rest-assets-03 before](screenshots/rest-assets-03-before.webp)

Video: [rest-assets/ipad-landscape/gm](media/before/rest-assets/ipad-landscape/gm/video.webm) @ 00:04

**Observed:** Field bottom 653 vs keyboard top 483.7, so the field sits under the on-screen keyboard; the estimate image dims the lower 350 px including the whole Assets panel. Emulated; the keyboard is an estimate.  **Fix:** scrollIntoView on focus, or place the new-folder input at the top of the tree.

**Resolution:** already in the code before this run: New folder is a centred prompt dialog (`AssetBrowser.createFolder`); `71251768` keeps a focused dialog field visible above the keyboard. Final walk: confirmed by live measurement with the keyboard emulated by a viewport shrink (run final-live2, assets.json): the New folder dialog's field bottom is 209, 441 and 265 px inside the shrunk viewports on android-tablet, ipad-portrait and ipad-landscape. The walk's step pictures never show the dialog (the step is a key press); desktop was skipped (no keyboard).


#### rest-assets-04: Preview pane has no close control

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-04 before](screenshots/rest-assets-04-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:03

**Observed:** Once an asset is selected the pane stays open and takes about 250 px from the grid; no x or close is visible.  **Fix:** Add a close button at the pane top and Escape to close.

**Resolution:** `1e0f876d`: the preview pane has a close button and closes on Escape. Fixed after the final walk: the walk's pictures show the close x on desktop-1920 and ipad-landscape, but a live measurement (run final-live2) found that on ipad-landscape and android-tablet the preview pane was laid out below the panel (its scroller 0 px high), and that Escape did not close it on either iPad (a tap does not focus the tile, so focus sat on the dock container). `690bebd3`: in a narrow panel the preview pane takes its content height and scrolls into view, and Escape closes it when focus rests on the panel container. Measured after the fix (run final-fix3): Escape and the close button both close the pane on all five profiles; the pane scroller is 458 px (ipad-landscape) and 351 px (android-tablet), was 0. The walk's note "close-preview: no such control" is a selector gap in the walk, not a missing control.


#### rest-assets-05: Drag-to-folder gives no visible confirmation, and no non-drag way to move was seen

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 (observed); ipad-landscape (not observable) |

![rest-assets-05 before](screenshots/rest-assets-05-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:02

**Observed:** After the drag the grid under "All assets" is unchanged and no toast says the asset moved; only opening the folder (step 11) shows it (461 ms vs floor 7 ms). The folder row has a tiny drag-handle glyph and pencil. Whether a Move-to alternative exists on touch is unverified.  **Fix:** Show "Moved to Synthetic Assets" as a toast or status line.

**Resolution:** `1e0f876d`: moving assets shows a Moved to notice naming the folder. Final walk: confirmed by picture on desktop-1920 (final/rest-assets/desktop-1920/gm/11-move-asset-to-folder, 12-open-folder): the toast "Moved to Synthetic Assets" shows and the asset is in the folder listing. The touch-drag step is skipped on the WebKit iPad, so ipad-landscape is not observable, and a non-drag Move to alternative on touch is not shown. The toast stays through steps 12-17 (see Final walk: new findings).


#### rest-assets-06: Broken thumbnails for audio assets show the file name beside a broken-image icon

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 (visible); ipad-landscape (sibling tiles clipped) |

![rest-assets-06 before](screenshots/rest-assets-06-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:01

**Observed:** The two .wav tiles show a broken-image glyph and wrapped alt text ("mock-ambience-1.wav") instead of an audio icon.  **Fix:** Kind-based icon fallback on image error.

**Resolution:** `e0c40a99`, `e5d0fdbc`: audio assets draw as icon tiles with the speaker glyph instead of a broken thumbnail. Confirmed in the after walk (verification-rest.md).

#### rest-assets-07: Folder creation field has no visible submit and no success message

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-07 before](screenshots/rest-assets-07-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:02

**Observed:** "New folder..." is a bare input with no button or hint; the folder just appears in the tree and the field keeps its focus outline (204 ms desktop, 815 ms iPad).  **Fix:** Add "Press Enter to create" placeholder or an explicit Add button.

**Resolution:** Folder creation is a prompt dialog with an optimistic dispatch (`AssetBrowser.createFolder`, in the code before this run) and the folder appears in the tree; a separate success message was not added. Final walk: confirmed by live measurement on desktop-1920 and android-tablet (run final-live2, assets.json): the New folder dialog has visible Cancel and Create buttons, 44 px high. By picture on desktop-1920 and ipad-landscape (final/rest-assets/{profile}/gm/10-create-folder): the trigger is an icon button and the folder appears in the tree.

#### rest-assets-08: Slow, silent feedback for folder creation on iPad and for entering the world

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-08 before](screenshots/rest-assets-08-before.webp)

Video: [rest-assets/ipad-landscape/gm](media/before/rest-assets/ipad-landscape/gm/video.webm) @ 00:02

**Observed:** iPad create-folder 815 ms and enter-world 698 ms, desktop enter-world 496 ms: all under 1 s but several times the 0.1 s threshold, with no spinner or pending state in the screenshot taken after. Same as gm-scene-prep-09 (Enter world takes 0.5 to 1 s with no pending state).  **Fix:** Add a short pending indicator on the field or button.

**Resolution:** already in the code before this run: folder creation is a prompt dialog with an optimistic dispatch. Final walk: confirmed by live measurement on desktop-1920 and android-tablet (run final-live2, assets.json): the dialog closes 5-12 ms after Enter, so no pending state is needed. The walk's feedback for create-folder is 236 ms (desktop-1920) and 449 ms (ipad-landscape).


#### rest-assets-09: Map canvas loads blank, then the scene pops in

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-09 before](screenshots/rest-assets-09-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:02

**Observed:** On iPad the canvas is solid black at step 5, an empty grid at step 7, and at step 8 the beige map and two tokens have appeared. Desktop likewise: step 7 empty, step 8 populated, with no loading or placeholder state. Whether the upload caused the background to appear is not shown (inferred unlikely). Desktop layoutShift 0.033 at step 1. Same as gm-scene-prep-08 (blank stage, no loading state).  **Fix:** Show a loading overlay until the scene is ready.

**Resolution:** `3e9d4466`, `5eaed073`: the stage reveals the map once its pictures load, and it redraws when a texture finishes loading after the first frame. Confirmed in the after walk (verification-rest.md).

#### rest-assets-10: Small controls and chips for touch

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-10 before](screenshots/rest-assets-10-before.webp)

Video: [rest-assets/ipad-landscape/gm](media/before/rest-assets/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** Kind/sort selects, grid/list toggles and Favorites are about 28-32 px tall; tag chips and their x are about 11-12 px type; the folder drag handle and pencil are ~12 px glyphs; the favourite star overlay is faint and tiny. Tiles have min-height 44px in AssetGrid.css (source), so tiles are fine.  **Fix:** 44 px minimum targets on coarse pointers.

**Resolution:** `ff0f2ee6`, `15f36a36`: every control gets a 44 px touch hit area, and the asset browser folds its controls into one row. Confirmed in the after walk (verification-rest.md).

#### rest-assets-11: Upload control is the native file input and its result row sits below the grid

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-11 before](screenshots/rest-assets-11-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The native "Choose Files / No file chosen" input sits mid-panel with no drop-zone cue (wording differs between Chromium and WebKit). The completion row appears under the grid, at the panel edge on desktop and not visible on iPad (no new tile or row visible there).  **Fix:** Put the status row directly under the upload control.

**Resolution:** `7bd48527`: the upload result row sits under the upload control. Upload is a styled primary button. Final walk: confirmed by picture on desktop-1920 and ipad-landscape (final/rest-assets/{profile}/gm/07-open-asset-browser, 08-upload-image): upload is a blue icon button in the toolbar and the row "synthetic-upload.png" with a check sits directly under it. The button shows no word, and its accessible name was not checked.


#### rest-assets-12: Low-contrast placeholders, favourite stars and cryptic filter controls

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-12 before](screenshots/rest-assets-12-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Grey placeholders ("Add tag filter", "New folder...") on dark inputs are faint; stars over thumbnails are nearly invisible. The circular "VFX" chip and the blue ".*" regex button have no visible label and ".*" looks like a primary action. "All assets" loses its button look when a folder is selected. Same as gm-scene-prep-18 (low-contrast text).  **Fix:** Raise placeholder contrast, label or tooltip VFX and the regex toggle.

**Resolution:** `1e0f876d` (favourite star readable over pictures), `ee095ce2` (placeholders), `842ea95a` (the regex toggle has an accessible name and an unboxed off state). Final walk: confirmed by eye, as the finding was judged, on desktop-1920 and ipad-landscape (final/rest-assets/{profile}/gm/07-open-asset-browser, 09-choose-horizontal-layout): the search placeholder is readable, the favourite star sits on a dark backing over thumbnails, the regex toggle is a plain ".*" and "All assets" is plain text when a folder is selected. The VFX chip sits in the filter popover and was not pictured. The star backing covers part of audio tile names (see Final walk: new findings).


#### rest-assets-13: Tool rail labels are truncated

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-assets-13 before](screenshots/rest-assets-13-before.webp)

Video: [rest-assets/desktop-1920/gm](media/before/rest-assets/desktop-1920/gm/video.webm) @ 00:00

**Observed:** "Select", "Regio(n)", "Meas(ure)", "Temp(late)", "cente(r)" are cut at the 48 px rail in every screen of the flow (outside the asset browser). Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).  **Fix:** Widen the rail or use icons with tooltips.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-rest.md).

## rest-settings-keys: Settings and keybindings

### Strengths

- Every step's feedback is well under 1 s on both profiles; in-flow steps are 44 to 157 ms on desktop and 122 to 226 ms on iPad, so no progress indicator is needed. Evidence: docs/ux-audit/media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png
- Theme change applies live: panels, chat and top bar flip from dark to light on selection with zero layout shift (230 ms). Evidence: docs/ux-audit/media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- The Settings panel opens in a clear order: heading, role, language, theme, an accent-coloured primary action ("New custom theme"), then a grouped Performance fieldset with a legend. Evidence: docs/ux-audit/media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png
- Game settings rows show each control with an "Engine default" caption, so the user can see where a value comes from. Evidence: docs/ux-audit/media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- The iPad login field shows a clear blue focus ring, and the keyboard estimate does not cover the username or password field (an estimate, not a real keyboard). Evidence: docs/ux-audit/media/before/rest-settings-keys/ipad-landscape/gm/02-type-username-keyboard.png
- Top bar, tool strip and panel tabs are identical on both profiles and keep their place when the theme changes. Evidence: docs/ux-audit/media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png

### Findings

#### rest-settings-keys-01: Settings and Game settings content is clipped with no scroll, so Save profile, game settings and keybindings are unreachable

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-01 before](screenshots/rest-settings-keys-01-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:03

**Observed:** The Settings panel cuts off mid-row ("Antialiasing" half visible at the 1048 px edge on desktop). After Game settings opens, Settings shrinks to a sliver ending at the "Performance" legend and Game settings is cut at the next "Engine default". No scrollbar or hint. Keybindings and Save profile never appear; steps 08, 12 and 13 are blocked on both profiles. The panel does not scroll (observed: a wheel changed no scrollTop; content about 4,478 px inside a 308 px container). Same as gm-first-run-01 (Settings panel clipped, does not scroll).  **Fix:** Make each panel body its own vertical scroll container (overflow-y auto, min-height 0).

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-02: Opening Game settings docks it under Settings and squeezes Settings to about 40 px of content

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-02 before](screenshots/rest-settings-keys-02-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Step 11 adds Game settings as a third stacked panel in the right column. Chat keeps a large empty area (about 190 px blank above the Settings tab on desktop) while Settings loses its content and Game settings gets a short strip. The Settings panel jumped from y 545 (step 07) to y 377 (step 11) on desktop, unannounced. Same as gm-first-run-04 (default dock split) and gm-session-combat-audio-05 (second panel squeezes the dock).  **Fix:** Open settings-type panels as tabs in the same dock group, or give a new panel the whole column height. [proposal](findings/rest.md#p-rest-settings-keys-02)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-03: No section navigation or saved/undo feedback in Settings

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-03 before](screenshots/rest-settings-keys-03-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Across all screenshots no Keybindings heading, Rebind or Reset control, and no "Saved" toast appears after the theme change; it applies instantly with no sign it is saved and no undo. Keybinding discoverability depends on scrolling that the panel does not offer.  **Fix:** Add a section navigation (Profile, Appearance, Performance, Keybindings) at the top of Settings, and a saved indicator. [proposal](findings/rest.md#p-rest-settings-keys-03)

**Resolution:** `7bd48527`: the profile Save shows a Saved note. Final walk: partly confirmed. By picture on desktop-1920 (final/rest-settings-keys/desktop-1920/gm/07-open-settings, 08-save-profile, 14-show-settings): a section navigation row sits at the top, the panel scrolls, and a green "Saved" note shows beside Save. On ipad-landscape only the opened panel is pictured: the nav row is one line cut at "Pe" with no scroll cue, and the save steps are skipped by WebKit, so Saved is unconfirmed there.


#### rest-settings-keys-04: Game settings body has no inner padding; text sits flush against the panel edge

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-04 before](screenshots/rest-settings-keys-04-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** In Game settings the heading and labels start at x=988, the panel edge, while Settings text starts at x=1003 (15 px inset). On iPad 624 vs 640.  **Fix:** Use the same padding token as Settings on the Game settings root.

Fixed: the panel host now pads every panel slot with one --panel-padding token, so Game settings and Settings share the same inset.

**Resolution:** `70894e5b`, `2289ae5b`: the panel host pads every panel, and the settings use the category layout. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-05: Game settings rows read as unlabeled: the "Engine default" caption sits on its own line, detached from its control

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-05 before](screenshots/rest-settings-keys-05-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Each setting takes two equal-weight lines (label+select, then "Engine default") at the same size and colour with no extra space between pairs, so it is hard to see which caption belongs to which setting. A reset button (reset-to-system in source) is not visible in any screenshot.  **Fix:** Make the provenance caption smaller and muted, indent it under the control, and add more space between groups than within them.

**Resolution:** `70d6f399`, `89afbd73`, `d50c9ff5`: world defaults show in categories with reset arrows, a combat rule source shows only when it is not the engine default, and the shortened setting labels apply. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-06: In the light theme, icons and tab titles in panel headers and top bar are very faint

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-06 before](screenshots/rest-settings-keys-06-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** After switching to Slate (light), the top-bar wrench icon and the Chat, Settings and Game settings tab icons and titles render in pale lavender/grey on a near-white bar and look disabled. Judged by eye, not pixel-sampled; likely below 3:1.  **Fix:** Use the primary or secondary text token for tab titles and icons in light mode; verify 4.5:1 for text and 3:1 for icons.

**Resolution:** already in the code before this run: panel tab text uses `--text-muted`, a tested 4.5:1 pairing. The top-bar icon colour is `--text-muted` too (the top bar's icon rule), but its contrast was not re-measured. Final walk: confirmed by live measurement on desktop-1920 and ipad-landscape (run final-live, settings.json): after switching to Slate (light) the tab text measures 6.88:1 (Options, Chat) and 14.32:1 (User settings), and the top-bar title, settings and launcher text 16.09:1. By picture on desktop-1920 (final/rest-settings-keys/desktop-1920/gm/09-change-theme). The theme step is skipped on the iPad pictures.


#### rest-settings-keys-07: Settings controls are small for touch, and the Performance radios render at very different sizes

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

![rest-settings-keys-07 before](screenshots/rest-settings-keys-07-before.webp)

Video: [rest-settings-keys/ipad-landscape/gm](media/before/rest-settings-keys/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** Language and Theme selects are about 24-25 px tall and "New custom theme" about 40 px. The Performance radios appear as large 44 px circles with their labels not visible, where desktop shows small radios with labels beside them. Emulated WebKit; real device sizing could differ.  **Fix:** Set a 44 px minimum height on selects, radios and their labels for coarse pointers.

**Resolution:** `ff0f2ee6`, `44ddd3d0`, `73625e3a`: controls get a 44 px touch hit area, and checkbox and radio are drawn by the app with one bright edge. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-08: The map behind the panels is blank or black on iPad while the panel opens

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

![rest-settings-keys-08 before](screenshots/rest-settings-keys-08-before.webp)

Video: [rest-settings-keys/ipad-landscape/gm](media/before/rest-settings-keys/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** At step 07 the iPad stage is solid black with no grid or tokens (desktop shows a dark grid). By step 09 it is dark navy with a grid and no tokens, while desktop shows a tan grid with two blue tokens. No loading indicator on the stage. iPad step 09 feedback 474 ms vs desktop 230 ms. Unclear whether slow or failed to render (WebGL in emulated WebKit may be the cause); unverified. Same as gm-scene-prep-08 (blank stage, no loading state).  **Fix:** Show a loading placeholder on the stage until the first frame is drawn.

**Resolution:** `0f90c12c`, `3e9d4466`: the drawing buffer is preserved so WebKit shows the map on an idle canvas, and the stage reveals the map once its pictures load. Confirmed in the after walk (verification-rest.md).

#### rest-settings-keys-09: The Theme select list opens over, and hides, the Role and Language rows

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920 |

![rest-settings-keys-09 before](screenshots/rest-settings-keys-09-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The native option list opens upward over the Role line ("Role: gr" is cut) and the Language label, in a small OS-style font. This is the browser's native picker in a screenshot and may differ elsewhere.  **Fix:** None required; optionally style selects to the theme.

**Resolution:** `73625e3a`, `d55a86a1`: selects, fields and choice controls share one themed control recipe, and short lists use the app dropdown. Final walk: confirmed by live measurement on desktop-1920 and ipad-landscape (run final-live, settings.json): the Theme select opens a role listbox (163x120 and 163x132 px), option contrast 8.78:1, and the list sits above the select inside the panel. By picture on desktop-1920 (final/rest-settings-keys/desktop-1920/gm/09-change-theme): the select shows "Slate (light)" with a chevron.

#### rest-settings-keys-10: Settings and Game settings are two panels with near-identical titles, and each repeats its tab title as a heading

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-settings-keys-10 before](screenshots/rest-settings-keys-10-before.webp)

Video: [rest-settings-keys/desktop-1920/gm](media/before/rest-settings-keys/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Two panels titled "Settings" and "Game settings" are launched separately, each with a heading repeating the tab title, wasting about 60 px of the tight panel height. Icons are wrench versus gear.  **Fix:** Drop the duplicated in-panel heading or rename to "My settings" and "World settings". Merging is not proposed.

**Resolution:** `c9177dda`, `7dcb09b2`, `2289ae5b`: the World Settings panel is named for what it holds, panel headings show only when the tabs collapse to icons, and user settings use the category layout. Confirmed in the after walk (verification-rest.md).

## rest-backups: Backups

### Strengths

- The Settings panel opens in 81 ms on desktop and 170 ms on iPad, which feels instant. Evidence: docs/ux-audit/media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- Settings docks beside chat without covering the map; the heading, role line and Language/Theme labels are legible with good contrast on the dark theme. Evidence: docs/ux-audit/media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- The iPad layout keeps the same arrangement as desktop with tablet-friendly sizes (blue "New custom theme" about 44 px tall, larger radios and selects). Evidence: docs/ux-audit/media/before/rest-backups/ipad-landscape/gm/07-open-settings.png
- Login and enter-world give feedback within 0.1-0.7 s with no layout shift on iPad. Evidence: docs/ux-audit/media/before/rest-backups/ipad-landscape/gm/05-enter-world.png

### Findings

#### rest-backups-01: The Backups section cannot be reached: the Settings panel does not scroll

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Blocker | small | fixed | desktop-1920, ipad-landscape |

![rest-backups-01 before](screenshots/rest-backups-01-before.webp)

Video: [rest-backups/desktop-1920/gm](media/before/rest-backups/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The Settings panel shows Role, Language, Theme, New custom theme and Performance, then is cut off at the panel bottom (desktop: "Antialiasing" row sliced at the status bar; iPad: Performance radios cut mid-circle). The create-backup target was offscreen and the step blocked; steps 08-12 look identical to step 07, so nothing about backups ever appears. The panel does not scroll (observed: a wheel changed no scrollTop at 1920 and 1366). Same as gm-first-run-01 (Settings panel clipped, does not scroll).  **Fix:** Make the settings panel body scroll (overflow auto, min-height 0 in the dock content) with a visible scrollbar.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Final walk: partly confirmed. The walk's create-backup step is still blocked on desktop-1920 (offscreen button.btn-primary; steps 9-12 skipped) and skipped by WebKit on ipad-landscape (final/rest-backups/{profile}/gm/08-create-backup). Measured live on desktop-1920 and ipad-landscape (run final-live, settings.json): the Server chip jumps the panel's scroller so "Back up now" sits at y 1668 and 1462, below the 472 and 343 px viewport, and scrolling reaches it (in view at scrollTop 800 on both). It is reachable, but only after a long scroll (see Final walk: new findings).

#### rest-backups-02: Settings panel is squeezed into the lower half of the right column under an empty chat

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | big | fixed | desktop-1920, ipad-landscape |

![rest-backups-02 before](screenshots/rest-backups-02-before.webp)

Video: [rest-backups/desktop-1920/gm](media/before/rest-backups/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Opening Settings splits the right column; Chat keeps about 500 px of empty space while Settings gets about 500 px (desktop, 545-1048) or about 380 px (iPad, 422-802) of a very long form. Same as gm-first-run-04 (default dock split).  **Fix:** Give new panels the larger share, or open Settings as a floating or full-height panel; or allow the splitter to be dragged (not verified here). [proposal](findings/rest.md#p-rest-backups-02)

**Resolution:** `5c5a9ebc`, `2d57e2e6`: the default dock is a large map with the side panels as tabs of one group, and Reset layout restores it. Confirmed in the after walk (verification-rest.md).

#### rest-backups-03: No cue that the settings content continues below the fold

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920, ipad-landscape |

![rest-backups-03 before](screenshots/rest-backups-03-before.webp)

Video: [rest-backups/ipad-landscape/gm](media/before/rest-backups/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** The last visible row is clipped mid-line ("Antialiasing" on desktop, radio circles on iPad) with no scrollbar, fade or "more" cue. A user cannot know a Backups section exists.  **Fix:** Visible scrollbar plus a section index at the top of Settings.

**Resolution:** `516656d3`, `08807495`: docked panels and floating sheets scroll inside their group. Final walk: partly confirmed. The panel has a section nav at the top, and the last row is clipped mid-line, but no scrollbar or fade shows in the pictures (final/rest-backups/{profile}/gm/07-open-settings, 08-create-backup). Measured live on desktop-1920 and ipad-landscape (run final-live, settings.json): scrollbar width 15 px on desktop and 0 (overlay) on ipad-landscape, so the iPad panel has no in-panel position cue (see Final walk: new findings).

#### rest-backups-04: Settings form has weak hierarchy and unstyled native controls on desktop

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 |

![rest-backups-04 before](screenshots/rest-backups-04-before.webp)

Video: [rest-backups/desktop-1920/gm](media/before/rest-backups/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Language and Theme render as small native selects (about 20 px high) beside the large blue "New custom theme" button; the render-scale slider shows its value "1.00" detached to the right. The heading "Settings" repeats the tab title directly above it.  **Fix:** Use one control height for selects and buttons, drop the duplicate heading, group rows in labelled sections with consistent spacing.

**Resolution:** `73625e3a`, `6a5d9598`, `460c1c43`: selects share the input recipe and height, and each Settings section is its own view with shared title classes. `7dcb09b2`, `c9177dda`: panel headings show only when the tabs collapse to icons, which removes the duplicate Settings heading. The render-scale value beside its slider was not re-checked. Confirmed in the after walk (verification-rest.md).

#### rest-backups-05: Small touch targets on iPad in selects and the panel menu

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

![rest-backups-05 before](screenshots/rest-backups-05-before.webp)

Video: [rest-backups/ipad-landscape/gm](media/before/rest-backups/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** The Language select (about 40 x 24 px) and the panel kebab glyph are small; the Settings tab strip is about 40 px tall. Emulated touch, not a real device.  **Fix:** Raise tap area to at least 44 px for selects and the panel menu on coarse pointers.

**Resolution:** `ff0f2ee6`, `f041652f`, `d55a86a1`: controls get a 44 px touch hit area, the panel menu and close buttons sit in the group header, and short lists use the app dropdown. Confirmed in the after walk (verification-rest.md).

#### rest-backups-06: Left tool rail truncates labels

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920 |

![rest-backups-06 before](screenshots/rest-backups-06-before.webp)

Video: [rest-backups/desktop-1920/gm](media/before/rest-backups/desktop-1920/gm/video.webm) @ 00:01

**Observed:** "Select / Move", "Meas", "Temp", "Regio", "Cente on my token" are cut or wrapped inside a rail about 50 px wide. Not specific to backups but visible on this flow's screens. Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).  **Fix:** Icons with tooltips, or a wider rail.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-rest.md).

#### rest-backups-07: Layout shift at app open on desktop

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | skipped | desktop-1920 |

![rest-backups-07 before](screenshots/rest-backups-07-before.webp)

Video: [rest-backups/desktop-1920/gm](media/before/rest-backups/desktop-1920/gm/video.webm) @ 00:01

**Observed:** layoutShift 0.033 at step 1 (under the 0.1 "good" threshold). Not visible in the opened screenshots. Same as gm-first-run-15 / gm-session-table-22 (small layout shift on first paint).  **Fix:** None required; monitor.

**Resolution:** Not a code defect: a shift of 0.033 is under the 0.1 good bound and the finding says none required; the cause is the same as gm-session-table-22, fixed in `bbc118b6`.


### Not judged

Not judged (no finding): backup action feedback, create progress, restore and delete confirmations and empty states could not be judged because no screenshot reaches the Backups section. Source suggests a progress toast and a restore confirmation with "Restore and stop" (BackupManager.svelte lines 86 and 121-125, read via grep only); unverified. Re-run after the scroll fix.

## rest-panels: Panel layout and arrangement

### Strengths

- The launcher lists every panel in one short list with an icon and a plain label, opening at the top left under its trigger. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Panel operations answer fast on desktop: launcher 62 ms, open-notes 76 ms, pop-out 105 ms, close 111 ms against a 5 ms floor. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png
- Opening Notes gives clear, immediate arrangement feedback; the active tab is distinguishable (brighter label, raised background). Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/07-open-notes.png
- Dragging the Notes tab produced a coherent split: Chat on top with its composer, Notes below with its own tab strip, nothing clipped. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/08-drag-tab-to-other-dock.png
- Resizing the stage/dock sash reflows the chat composer live; no control is cut off. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/11-resize-split.png
- Pop-out keeps the panel content intact in a bordered floating window; docking back and closing restore a clean Chat-only layout with no gap. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/12-dock-panel-back.png
- Layout stability: layoutShift is 0 for every step after the first on desktop. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/13-close-panel.png
- Disabled Send and empty-name Create buttons are visibly dimmed compared with active blue buttons. Evidence: docs/ux-audit/media/before/rest-panels/desktop-1920/gm/07-open-notes.png

### Findings

#### rest-panels-01: Floating window cannot be moved by its titlebar

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | desktop-1920 (observed); ipad-landscape not observable (touch-drag unavailable) |

![rest-panels-01 before](screenshots/rest-panels-01-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:02

**Observed:** After pop-out the Notes window sits at the same position after the "move" step; the drag at the titlebar centre was blocked because the titlebar is covered by the top resize handle (coveredBy div.dv-resize-handle-top). The titlebar is a thin empty strip above the tab strip. On iPad the step was skipped by the tool; only the direct measurement supports the problem there.  **Fix:** Put the resize handle outside the titlebar (or shrink it and raise the titlebar above it) so the whole titlebar drags; on touch keep a 44 px handle only on edges that do not overlap the titlebar.

**Resolution:** already in the code before this run: the blank floating titlebar is gone and windows move by the tab row (`dockview.test.ts`, `panels-floating.spec.ts`). Final walk: confirmed by picture on desktop-1920 (final/rest-panels/desktop-1920/gm/10-pop-out-panel, 11-move-floating-panel): the Notes window moves from about (150,137) to (473,272) by its tab row. The touch-drag step is skipped on the WebKit iPad, so ipad-landscape is not observable.


#### rest-panels-02: Tool rail overflows the viewport on iPad

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Major | small | fixed | ipad-landscape (desktop fits almost to the status bar) |

![rest-panels-02 before](screenshots/rest-panels-02-before.webp)

Video: [rest-panels/ipad-landscape/gm](media/before/rest-panels/ipad-landscape/gm/video.webm) @ 00:01

**Observed:** The rail is cut at "Cente / on" at the bottom edge of the 834 px viewport; the emote buttons and the rest of "Center on my token" are not visible. On desktop the rail ends at the fourth emote, touching the status bar. Same as gm-session-table-06 and player-join-01 (tool rail runs off the bottom).  **Fix:** Collapse the snap settings and emotes into a menu on short viewports, or make the rail a scroll container.

**Resolution:** `715cdd65`: the tool rail scrolls vertically with a fading edge, and the `.toolrail` cell in the core-ui layout is a scroll container; scrolled to the end, the last button is inside the cell on iPad landscape, android-tablet and desktop-1366 (measured). The after walk (verification-rest.md) judged the rail not fixed because it did not scroll the rail. Final walk: partly confirmed. Measured live on desktop-1366, ipad-landscape and android-tablet (run final-live, gm-a.json): the rail scrolls (content 780 px against scroller heights of 696, 750 and 556 px) and its last button is reachable (bottom 732, 786 and 592 against the scroller's 736, 790 and 596). No fading-edge mask was found on the scroller (maskImage none; an overlay cue was not checked). The walk has no rail-scroll step; on ipad-landscape the rail ends cut at the bottom in the picture (final/rest-panels/ipad-landscape/gm/07-open-notes).


#### rest-panels-03: Tool rail labels are clipped

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-03 before](screenshots/rest-panels-03-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:00

**Observed:** Rail buttons show cut-off words: "Select / Move" wraps over three lines and the right edge cuts the "t", "Regio", "Meas", "Temp", "Cente on my token", "Snap: cell cente". Wrapped labels make buttons uneven in height. Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).  **Fix:** Widen the rail to fit the longest label or use icons with short labels/tooltips, and stop wrapping inside the button.

**Resolution:** `715cdd65`, `4502ba57`, `6c7f9f55`: the tool rail is icon-first with accessible names, scrolls vertically with a fading edge and names its tools on touch screens. Confirmed in the after walk (verification-rest.md).

#### rest-panels-04: No way to reset the panel layout

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | fixed | desktop-1920, ipad-landscape |

![rest-panels-04 before](screenshots/rest-panels-04-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:01

**Observed:** After dragging, popping out and resizing, nothing offers to restore the default arrangement. The Panels menu lists only panels (run note "reset-layout: no such control").  **Fix:** Add "Reset layout" at the bottom of the Panels menu with a confirmation or an undo toast. [proposal](findings/rest.md#p-rest-panels-04)

**Resolution:** `5c5a9ebc`, `66e183d1`: the launcher lists Reset layout and Save layout. Confirmed in the after walk (verification-rest.md).

#### rest-panels-05: Launcher shows no open state; items toggle

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-05 before](screenshots/rest-panels-05-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Chat is open but its menu item looks identical to closed panels (no check, dot or highlight). Measured directly, tapping an open panel's item minimizes it, which the menu does not signal.  **Fix:** Mark open panels with a check or highlight and label the action (hide vs open).

**Resolution:** `d0ca4e9b`, `bba7ea4a`: launcher rows show a check and the visible words Hide or Open. Final walk: confirmed by picture on desktop-1920 and ipad-landscape (final/rest-panels/{profile}/gm/06-open-launcher): open panels show a blue check, a highlighted row and the word Hide; closed ones show Open. On ipad-landscape the launcher menu runs past the bottom of the viewport (see Final walk: new findings).


#### rest-panels-06: Close, dock and pop-out live only behind a tiny tab menu

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-06 before](screenshots/rest-panels-06-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:02

**Observed:** Panel tabs show only a name and a three-dot glyph (about 4 px wide on screen); there is no close control on the tab or floating window. The script uses button.sc-tab-menu-btn for pop-out, dock back and close, and the menu itself was never captured. Touch target size is an estimate from the screenshot.  **Fix:** Enlarge the menu button's hit area to at least 44 px on touch and add an accessible tooltip.

**Resolution:** `f041652f`, `3763932a`: the panel menu and close buttons move into the group header, and panel tabs have a visible close button. Confirmed in the after walk (verification-rest.md).

#### rest-panels-07: Stage renders late, with no loading state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-07 before](screenshots/rest-panels-07-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:02

**Observed:** On desktop the stage shows an empty dark grid with a single dot in steps 5-9; by step 11 a beige map and two blue tokens appear with no indicator in between. On iPad the stage is solid black in every step after entering the world (may be an emulation limit, unverified). Enter-world 419 ms desktop, 618 ms iPad. Same as gm-scene-prep-08 (blank stage, no loading state).  **Fix:** Show a "Loading scene" placeholder until the scene art is drawn.

**Resolution:** `3e9d4466`, `0265bbb9`: the stage reveals the map once its pictures load, with a spinner, and empty panels show an icon and one next step. Confirmed in the after walk (verification-rest.md).

#### rest-panels-08: Notes placement (withdrawn)

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | big | skipped | desktop-1920, ipad-landscape |

![rest-panels-08 before](screenshots/rest-panels-08-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:01

**Observed:** Notes opens as a split under Chat on both desktop-1920 and ipad-landscape, and the chat composer stays visible.  Withdrawn: the two profiles place Notes the same way; the earlier observation was wrong.

**Resolution:** skipped: withdrawn, not a defect (the observation was wrong).

#### rest-panels-09: Chat panel is a large empty area with no empty state

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-09 before](screenshots/rest-panels-09-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:00

**Observed:** Chat takes about half the width and nearly the full height; below the composer is a blank region with no "No messages yet" text. The composer sits at the top. Measured directly, the composer is pushed off the top once messages arrive; not visible here. Same as gm-session-table-05 (empty chat text) and gm-first-run-04 (default dock split).  **Fix:** Add an empty-state line and keep the composer pinned at the bottom.

**Resolution:** `0265bbb9`: an empty panel shows an icon and one next step. Confirmed in the after walk (verification-rest.md).

#### rest-panels-10: Chat composer controls are visually inconsistent

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape (worse on iPad) |

![rest-panels-10 before](screenshots/rest-panels-10-before.webp)

Video: [rest-panels/ipad-landscape/gm](media/before/rest-panels/ipad-landscape/gm/video.webm) @ 00:01

**Observed:** The "Message #General" placeholder is a small dim monospace; the Notes search placeholder is sans. On iPad the "Myself" and "Roll mode" selects and the placeholder render in a serif font. Placeholder grey on dark looks low in contrast (judged by eye). Same as gm-first-run-08 (unstyled, serif form controls).  **Fix:** Make form controls inherit the UI font and use a placeholder colour that meets 4.5:1.

**Resolution:** `6f4476d8`, `698a3845`, `51e07c8d`: the chat composer's controls wrap so Send stays on screen and the message field keeps its own row. Confirmed in the after walk (verification-rest.md).

#### rest-panels-11: Channel filters all look selected

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-11 before](screenshots/rest-panels-11-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:00

**Observed:** All, General, GM and the gear and @doc buttons share the same bright blue fill; only the bold "All" hints at selection. Same as player-join-11 (chat tabs do not show which is active).  **Fix:** Use a filled style for the active channel and an outlined or neutral style for the others.

Fixed: the chat channel filters are tabs; the active one shows the shared selected look and the others stay quiet.

**Resolution:** `a3d1aca4`: the chosen chat filter is marked as selected and the others are quiet. Confirmed in the after walk (verification-rest.md).

#### rest-panels-12: Notes panel rows are ambiguous and stretched

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-12 before](screenshots/rest-panels-12-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:01

**Observed:** The "Notes" heading repeats the tab name; the single note "Mock Briefing" is followed by "Delete" and "Move to" buttons that read like three sibling items; a grip glyph has no label; the search field spans the full 930 px width while controls cluster at the left. No Delete confirmation visible (not exercised).  **Fix:** Drop the duplicate heading, put row actions in a row-level group, and cap the content width.

**Resolution:** `c3c61646`: Delete confirms and the row actions are grouped; the duplicate heading was already hidden. Final walk: confirmed. By picture on desktop-1920 and ipad-landscape (final/rest-panels/{profile}/gm/07-open-notes, 10-pop-out-panel): the duplicate heading is gone and each row is grip, name, Move to and a red Delete last. Measured live on all five profiles (run final-live, rest-a.json): Delete opens 'Delete "Mock Briefing"?' with Cancel and Delete, parts 44x44. In a floating window and on iPad the name and Move to wrap (see Final walk: new findings).


#### rest-panels-13: The dock sash has no visible affordance

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | desktop-1920 (touch not observable) |

![rest-panels-13 before](screenshots/rest-panels-13-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The boundary between stage and chat dock is a barely visible line; nothing suggests it can be dragged (the drag worked: dock widened from x~988 to x~836). iPad step 11 skipped by the tool.  **Fix:** Add a hover and focus highlight and a larger hit area on touch.

**Resolution:** Owner decision 2026-12-05: the dock sash stays mouse and touch only, so it takes no keyboard focus and no focus highlight. The grip, the hover accent and the 44 px touch area are built (`cb6aa785`).


#### rest-panels-14: Launcher icons and labels are ambiguous

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-14 before](screenshots/rest-panels-14-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:01

**Observed:** FX and Conditions share the same sparkle icon; "Game settings" and "Settings" sit side by side with different gear/wrench icons but similar names; the trigger reads "Panels" with a hamburger. Same as player-character-20 (shared sparkle icon).  **Fix:** Give Conditions a distinct icon and rename one settings item (for example "World settings").

**Resolution:** `c87a54d6`, `af0b2806`, `824c885a`: the launcher groups panels, draws each panel's icon from one shared set and orders the Content group. Confirmed in the after walk (verification-rest.md).

#### rest-panels-15: Floating window shows a blank titlebar above the tab strip

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-15 before](screenshots/rest-panels-15-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:02

**Observed:** The popped-out Notes window has an empty ~22 px bar, then a second bar with the tab; the title is not in the titlebar. On iPad a "v 1" tab-list badge also shows in the right of the strip. Same as player-character-16 (sheet window has an empty title strip).  **Fix:** Put the panel name in the titlebar or merge the two bars; hide the single-tab badge.

**Resolution:** already in the code before this run: the blank titlebar is removed and floating windows move by their tab row (`1f757a91`). The single-tab badge on iPad was not re-checked. Final walk: confirmed by picture on desktop-1920 and ipad-landscape (final/rest-panels/{profile}/gm/10-pop-out-panel, 11-move-floating-panel): the floating Notes window has one bar, the tab with its menu and close buttons, with no blank strip and no single-tab badge on iPad.


#### rest-panels-16: Top bar details are cryptic

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-landscape |

![rest-panels-16 before](screenshots/rest-panels-16-before.webp)

Video: [rest-panels/desktop-1920/gm](media/before/rest-panels/desktop-1920/gm/video.webm) @ 00:00

**Observed:** The header shows the raw world UUID, and three identical "U" avatar circles told apart only by a coloured dot. Same as gm-first-run-06 and player-join-12 (raw world id, identical "U" badges).  **Fix:** Show the world name and use distinct initials or names in tooltips.

**Resolution:** already in the code before this run: the top bar shows the world name (`ctx.worldName`); identical initial avatars are player-join-12, fixed in `d0ca4e9b`. Final walk: partly confirmed. By picture on desktop-1920 and ipad-landscape (final/rest-panels/{profile}/gm/07-open-notes): the top bar shows "Shadowcat world Synthetic Test World", no UUID. The three avatars all read "U" (the seeded users share an initial) and are told apart by colour and a status dot. Measured live on all five profiles (run final-live, rest-a.json): each avatar is a button with title and aria-label such as "ux-player-a (offline)", and hover shows no tooltip element.


#### rest-panels-17: iPad panel operations take about 0.4-0.5 s

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | skipped | ipad-landscape |

![rest-panels-17 before](screenshots/rest-panels-17-before.webp)

Video: [rest-panels/ipad-landscape/gm](media/before/rest-panels/ipad-landscape/gm/video.webm) @ 00:03

**Observed:** Pop-out 394 ms, dock back 482 ms, close 389 ms against 105, 163 and 111 ms on desktop (floor 10.9 ms); over 0.1 s, under 1 s, no transition visible between screenshots. Emulated, so absolute values may be inflated.  **Fix:** Add a brief transition or pressed state so the tap registers.

**Resolution:** Not a code defect: emulated iPad timings the finding itself calls possibly inflated; the pressed state it asks for exists.


### Harness notes

- rest-notes-tables (desktop-1920, ipad-landscape): Step 10 edit-note-body aimed at a button the UI clips (UI cause, see rest-notes-tables-01); not a script fault, but dependent steps 11-12 are skipped.
- rest-notes-tables (desktop-1920, ipad-landscape): Step 17 name-table aimed at a field below the panel fold (UI cause, rest-notes-tables-02). Steps 18-21 skipped as dependents, so create-table, add-row and row text are untested.
- rest-notes-tables (ipad-landscape): Step 15 open-weather-table blocked (UI cause, rest-notes-tables-02); step 16 draw skipped on iPad, so the draw is unchecked there.
- rest-notes-tables (desktop-1920, ipad-landscape): Step 22 close-table-sheet skipped because it depends on create-table, although the Mock Weather sheet opened at step 15 was open and closable. The dependency is wrong; the note sheet from step 09 was never closed either.
- rest-notes-tables (desktop-1920, ipad-landscape): run.json notes say "type-row-text ... the sheet shows no visible sign that the row text was saved" though the step was skipped; the note is stale or inconsistent.
- rest-notes-tables (ipad-landscape): The keyboard estimate covers only the single typed field; no *-keyboard.png was listed for step 08.
- rest-assets (ipad-landscape): Step 10 move-asset-to-folder skipped, "touch-drag not available on webkit" (tool limit). Steps 11, 13, 14, 15, 16 skipped as dependents.
- rest-assets (ipad-landscape): Step 12 open-asset-preview blocked. The UI cause is the clipped panel (rest-assets-01), but the script also targeted the first asset-tile after the drag step was skipped, a tile below the fold; the preview, tag, search and delete flow has no iPad evidence.
- rest-assets (desktop-1920): Step 15 delete-asset blocked on a UI cause (rest-assets-01); step 16 skipped. The delete confirmation (PreviewPane.svelte:252-272, source) was never seen on screen.
- rest-assets (desktop-1920): Step 10 drag shows no intermediate drag frame; only the end state is available.
- rest-assets (desktop-1920, ipad-landscape): The walk never scrolls inside the panel (scrolled=false everywhere), so clipped content could not be reached even where a scroll container exists.
- rest-settings-keys (desktop-1920, ipad-landscape): Steps 08 save-profile, 12 toggle-a-setting and 13 (rebind on desktop, reset-keybinding on iPad) blocked as offscreen; the cause is a non-scrolling panel (rest-settings-keys-01), not a script fault. No scroll was tried (scrolled false).
- rest-settings-keys (desktop-1920, ipad-landscape): Blocked-step selectors are generated Svelte class hashes (button.svelte-snej7z, button.svelte-8dbhub); brittle, a data-testid would be sturdier.
- rest-settings-keys (desktop-1920): Step 14 reset-keybinding skipped because step 13 was blocked; not a UI problem by itself.
- rest-settings-keys (ipad-landscape): The iPad script has no rebind step and goes from toggle-a-setting to reset-keybinding, so the profiles do not compare step for step; the reset step has no precondition that a binding was changed.
- rest-settings-keys (desktop-1920, ipad-landscape): Step 09 change-theme: "native picker emulated"; the script sets the select value, so the touch select flow on iPad was not exercised.
- rest-settings-keys (desktop-1920, ipad-landscape): Only the gm role exists, so user-versus-game settings permission differences were not walked.
- rest-backups (desktop-1920, ipad-landscape): Step 08 create-backup targeted button.svelte-180kttk, offscreen (UI cause, rest-backups-01); the selector is a generated Svelte class hash, brittle.
- rest-backups (desktop-1920, ipad-landscape): Steps 09-12 skipped as dependents; their screenshots are repeats of step 07 and carry no new information.
- rest-backups (desktop-1920, ipad-landscape): Run note "open-backups: no such control" is correct: there is no separate backups entry point (see rest-backups-03); not a harness fault.
- rest-backups (ipad-landscape): WebKit cannot scroll in this tool, so a scroll step could not be exercised there even if the panel scrolled.
- rest-panels (ipad-landscape): Steps 8, 10, 11 skipped, "touch-drag not available on webkit" (tool limit). Tab-drag, window-move and sash-resize have no iPad evidence.
- rest-panels (ipad-landscape): Step 8 and step 11 screenshots are identical to their predecessors (7 and 10) because nothing was done.
- rest-panels (ipad-landscape): The stage is black from step 5 on, likely emulated WebKit without a working scene renderer (unverified); the iPad stage is not evaluated.
- rest-panels (desktop-1920): Step 10 blocked with a UI cause (rest-panels-01), not a harness fault.
- rest-panels (desktop-1920, ipad-landscape): The mid-drag state (drop-zone previews) is not captured, only the end state; the tab menu opened in steps 9, 12, 13 is never captured, so its labels cannot be judged.
- rest-panels (desktop-1920, ipad-landscape): Chat was already open, so the launcher was used only for Notes. The script assumes both profiles start from the same layout, and Notes opens the same way on both (rest-panels-08 was withdrawn).

## Final walk: new findings

Problems the final walk, its picture verdicts and its live checks found that are not one of the findings above. The owner decided each one; the Resolution line gives the commits (range 3a047b2a..HEAD) and the run notes are in `findings/verification-final2.md`. Evidence paths are under `docs/ux-audit/media/final` (not committed) or name the run.

#### final-walk-01: Scene-created and scene-activated notices cover the Panels launcher's Inspector item and the stage for about 15 s

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

**Observed:** After a scene is created, the notice "Scene N created  View" stands at the top left of the stage (245x62 at (65,100)) for 13.8-14.9 s (keyed, closes at 15 s). Measured live on all five profiles (run final-live2, scenes.json): it covers the stage canvas, the Inspector item of the open Panels launcher, and Options on both iPads and android-tablet. The walk's open-inspector step was blocked ("covered by sc-notify-message") on all five profiles and left the launcher open, which blocked 12 later gm-scene-prep steps until the walk dismissed the notice first. The "is now active for everyone" notice also stays at the stage top left through steps 8-15 of gm-session-table.  **Fix:** draw the launcher menu above the notice stack, or place notices clear of the launcher column, and let a tap on a covered launcher item reach the item.

Evidence: docs/ux-audit/media/final/gm-scene-prep/desktop-1920/gm/08-create-scene.png; docs/ux-audit/media/final/gm-session-table/ipad-landscape/gm/08-activate-keep.png; docs/ux-audit/media/final/gm-session-table/desktop-1920/gm/12-view-as-hero-a.png; run final-live2, data/*/scenes.json; run final, gm-scene-prep run.json step open-inspector.

**Owner decision (2026-12-06):** Notices move to the stage's bottom-right corner, stacks growing upward (measured best on all five PC/tablet profiles, run notice-spot); phones keep the top spot under the top bar, briefly covering the open menu's top item. Needs an inside-the-element corner anchor in the card placement model.

**Resolution:** `c67c0869`, `68d480c6`, `112a7aa9`: notices stand in the stage's bottom-right corner and grow upward; phones keep the top spot. The world-invite card (which met the stack on ipad-portrait) stays centred on the stage below Open Scenes, shifted 6em left on PC and tablet so it clears the stack, because the owner's earlier ruling keeps it centred. Walked in run final2 (verification-final2.md): the card stands below Open Scenes, about 6em left of the stage centre, on desktop-1920 and ipad-portrait.

#### final-walk-02: The actors, notes and scene-browser tours show "nothing to show" on a phone

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | phone 390x844 (an extra live-check profile, not one of the five) |

**Observed:** Replaying the scene-browser, actors and notes tours at 390x844 with touch shows "This tour has nothing to show on the current screen." for each (run final-live, phone.json). The tours are offered but have no step to show at the phone layout.  **Fix:** hide or disable a tour entry that has no step for the current layout, or give the phone layout its own steps.

Evidence: run final-live, data/android-tablet/phone.json (the phone viewport was added to that spec; the walk has no phone profile).

**Owner decision (2026-12-06):** Each tour names the panel it belongs to (optional field in the tour description); Replay opens or fronts that panel, then starts the tour. Applies on every layout, not just phones.

**Resolution:** `648b8b3f`, `a0af21aa`: each tour names its panel and Replay opens it first; the settings, scene-browser, notes and actors tours also give their cards a phone spot that clears the target.

#### final-walk-03: Sign in stays under the keyboard on ipad-landscape and android-tablet

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape, android-tablet (ipad-portrait is clear) |

**Observed:** With the on-screen keyboard emulated by a viewport shrink (run final-live2, join.json), the password field stays visible and Enter submits, but the Sign in button is below the keyboard top and is not scrolled into view: y 596-640 against a 484 px viewport on ipad-landscape, y 498-542 against 371 px on android-tablet. On ipad-portrait the button (y 776-820 against 836 px) stays clear. Not device-verified.  **Fix:** scroll the submit button into view with the focused field, or keep the field and button together above the keyboard.

Evidence: run final-live2, data/ipad-landscape/join.json and data/android-tablet/join.json (p14_kb.signInBox, vhShrunk); docs/ux-audit/media/final/player-join/android-tablet/player-a/03-type-password.png (estimate only).

**Owner decision (2026-12-06):** The shared keyboard helper also scrolls the focused field's form submit button into view when it fits; the focused field keeps priority. Helps every form.

**Resolution:** `31d6a439`: the keyboard helper also reveals the focused form's submit button when it fits.

#### final-walk-04: The presented-note toast stack covers the note's title bar

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

**Observed:** When the GM presents a note, the toast "The GM is presenting: Mock Briefing" (305x62 at (65,100), dismiss 44x44, gone 4.6 s after 700 ms; measured live, run final-live2, play.json) stands where the note sheet opens, so the stack covers the sheet's title bar and its first field label on every profile (the sheet is 221 px wide and 26 px high on desktop-1920, 62 px on android-tablet in the overlap).  **Fix:** open the sheet clear of the toast column, or move the toast.

Evidence: docs/ux-audit/media/final/player-play/desktop-1920/player-a/22-read-presented-note.png; docs/ux-audit/media/final/player-play/ipad-portrait/player-a/22-read-presented-note.png; docs/ux-audit/media/final/player-play/android-tablet/player-a/18-read-presented-note.png; run final-live2, data/*/play.json.

**Owner decision (2026-12-06):** Settled by final-walk-01's move; measure a presented note on all five profiles after it lands and fix any remaining overlap then.

**Resolution:** Settled by the notice move (`c67c0869`). Measured in run final2 on the five profiles (verification-final2.md): the stack stays clear of the sheet's title bar. On ipad-portrait it overlaps the Note field instead.

#### final-walk-05: A stale "It's X's turn" toast stays beside a tracker that names another combatant

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366 |

**Observed:** In the final walk's presented-note step, the toast "It's Mock Hero A's turn!" is still on screen while the tracker reads "Mock Hero B's turn" on desktop-1920 and "Mock Foe's turn" on desktop-1366. The toast names a turn that has passed. Logged in docs/OPEN_BUGS.md.  **Fix:** clear a turn toast when the turn moves on, or key it so a newer turn replaces it.

Evidence: docs/ux-audit/media/final/player-play/desktop-1920/player-a/22-read-presented-note.png; docs/ux-audit/media/final/player-play/desktop-1366/player-a/22-read-presented-note.png.

**Owner decision (2026-12-06):** The tracker closes its own-turn notice when the turn moves on; a new own turn replaces it.

**Resolution:** `c67c0869`, `694f6d90`: the combat tracker closes its own-turn notice when the turn moves on and a new own turn replaces it. Logged bug moved to CLOSED_BUGS.md.

#### final-walk-06: The "Moved to" toast stays on screen for many steps

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920 |

**Observed:** After an asset is moved to a folder, the toast "Moved to Synthetic Assets" stays on screen through steps 12-17 (search, delete, confirm), at least six later steps. It sits over the canvas, not over a panel control.  **Fix:** close a plain notice after a few seconds, as the keyed notices do at 15 s.

Evidence: docs/ux-audit/media/final/rest-assets/desktop-1920/gm/11-move-asset-to-folder.png through 17-confirm-delete.png.

**Owner decision (2026-12-06):** A notice with no level named becomes info (closes after 5 s); the five unlevelled failure notices (folder tree, asset bulk bar, asset preview, table sheet, tables panel) are marked error; the module guide states the default.

**Resolution:** `c67c0869`: a notice with no level is info; the five unlevelled failure notices are errors; the module guide states the default (`bd84906e`).

#### final-walk-07: The asset sort labelled "Newest" lists the newest asset last

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape (observed); all profiles share the code |

**Observed:** After the walk uploaded "synthetic-upload.png", the asset query response lists it last under the sort labelled "Newest", and the DOM order matches it. Inferred from the response order and the DOM; not tested with a second sort or a second asset. Logged in docs/OPEN_BUGS.md.  **Fix:** check the sort direction behind "Newest" and list the newest first, or rename it.

Evidence: run final, rest-assets ipad-landscape (trace network body lists synthetic-upload.png last; error-context snapshot).

**Owner decision (2026-12-06):** All three asset sorts get a direction toggle. "Newest" is renamed "Date modified". Each asset keeps one date, "modified": set at upload and on file replace (rename, tags and folder moves do not count); existing assets take their upload date. Accepted side effect: the chat fx command's pick among same-named assets follows that date. Proposed starting directions (not yet confirmed by the owner): Date newest first, Name A to Z, Size largest first.

**Resolution:** `3f1f248b`, `406a227b`: the three sorts take a direction toggle and "Newest" is "Date modified"; an asset keeps one modified date (upload and file replace). The date column edits the baseline migration `0001_init.sql` in place under the no-migration directive, so a local database made earlier must be recreated and existing assets do not take their upload date by migration; flagged for the owner. Logged bug moved to CLOSED_BUGS.md.

#### final-walk-08: The windowed asset list does not attach a just-uploaded tile on a narrow panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | ipad-landscape |

**Observed:** The asset listing is windowed: only tiles near the scroll window are in the DOM. On the narrow ipad-landscape panel the uploaded tile was not attached (the error snapshot lists 5 tiles without it), so the walk's tap on it waited with no end until the 900 s test timeout. The upload row under the toolbar does show the file. Related to the newest-last order above.  **Fix:** scroll the new tile into the window after an upload, or list the newest first.

Evidence: run final, rest-assets ipad-landscape error-context.md; docs/ux-audit/media/final/rest-assets/ipad-landscape/gm/08-upload-image.png.

**Owner decision (2026-12-06):** Not reproduced on any profile at HEAD; dropped.

#### final-walk-09: The launcher menu runs past the bottom of the screen on ipad-landscape

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-landscape |

**Observed:** The Panels launcher list ends at "Modules"; the Layouts group (Save layout, Reset layout), visible on desktop-1920, is cut off at the viewport bottom with no scroll cue in the picture.  **Fix:** cap the menu height to the viewport and let it scroll, with a cue.

Evidence: docs/ux-audit/media/final/rest-panels/ipad-landscape/gm/06-open-launcher.png; docs/ux-audit/media/final/rest-panels/desktop-1920/gm/06-open-launcher.png.

**Owner decision (2026-12-06):** Generalised by the owner: every scrollable container fades each edge with more content, in any direction, through one shared ui-kit piece, plus a build check that fails when a scroll area does not use it.

**Resolution:** `be8abcd3`, `7e2cdecd`, `ac87e0b2`: every scroll area fades the edge with more content through one ui-kit action and `pnpm lint:scroll-fade` fails one that does not; framed overlays fade an inner scroller, scrolling textareas fade too, and popovers and context menus render under the document body so the mask cannot clip them. A `<select>` list is drawn by the OS and cannot be masked; dockview's own scrollers are library markup. Walked on ipad-landscape (verification-final2.md).

#### final-walk-10: The combat tracker's "Add selected tokens" button is below the visible area on android-tablet

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

**Observed:** The walk's add-hero-a, add-hero-b and add-foe steps (gm-session-combat-audio 11, 13, 15; player-play 12, 14, 16) are blocked "offscreen: combat-tracker:add-selected", and the steps that depend on them were skipped (6 in gm-session-combat-audio, 3 in player-play). The red delete button at the panel's right edge is cut off by the viewport. A live run (run final-live, combat.json) completed combat on android-tablet by its own steps, so the button is reachable some way; a plain scroll was not measured.  **Fix:** keep the add button inside the tracker's visible area at 1024x640, or make the tracker body scroll to it.

Evidence: run final, gm-session-combat-audio android-tablet run.json steps 11, 13, 15; docs/ux-audit/media/final/gm-session-combat-audio/android-tablet/gm/11-add-hero-a.png.

**Owner decision (2026-12-06):** Covered by the edge-fade rule and final-walk-13's split change; re-measure the first-add state on android-tablet afterwards.

**Resolution:** `36e9e60f`, `6572581f`: the tracker header wraps inside a narrow dock, the body keeps one row, and the short-screen two-thirds share also applies when panels register after boot. Walked on android-tablet after the fix: add-hero-a, add-hero-b and add-foe ok (verification-final2.md). The first walk failed this check.

#### final-walk-11: The account-name field and Create backup in User settings need a long scroll

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920, desktop-1366, android-tablet |

**Observed:** The walk's type-account-name step (gm-first-run step 20) is blocked on desktop-1920, desktop-1366 and android-tablet because the input lies beyond the walk's 10-wheel scroll budget, and rest-backups create-backup (step 8) stays blocked on desktop-1920 (offscreen button.btn-primary). Measured live (run final-live, settings.json): the Server chip jumps the scroller, "Back up now" sits at y 1668 in 1853 px of content below a 472 px viewport, and scrolling reaches it. The section chips help, but the panel shows no position cue (a 15 px scrollbar on desktop, an overlay one on iPad).  **Fix:** shorten the path to these controls (grouping, a sticky section nav that stays in view) and show a scroll cue.

Evidence: run final, gm-first-run run.json step 20 and rest-backups run.json step 8; docs/ux-audit/media/final/rest-backups/desktop-1920/gm/08-create-backup.png; run final-live, data/*/settings.json.

**Owner decision (2026-12-06):** Settings redesign: a pinned section search over a separately scrolling section list (sections with subsections) beside a pinned settings search over the separately scrolling settings; under about 640 px the section list becomes a pinned "Section › Subsection ▾" button above the settings search. One scroll area, not two nested. User settings and server settings each get Export, Import (replaces only the file's settings after a confirmation; module settings for modules not enabled or not installed are kept unused; version-mismatched settings applied when still valid, else skipped; a summary lists both), Reset all and Reset this section (each confirmed). Export carries each module's version. Layout reference: campaign/ux-audit/reference/settings-layout-editor-preferences.png.

**Resolution:** `b480e1ad`, `05e157ac`, `1d424226`: pinned section and settings searches over separate scroll areas, a pinned section button under about 640 px, and Export, Import, Reset all and Reset this section for user and world settings. The Dice page's Reset covers the per-channel overrides and the roll mode and leaves the three registries (authored content) alone; the Scene page's Reset resets only the scene it shows.

#### final-walk-12: The panel sash is covered by another sash when the walk resizes a split

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | skipped | desktop-1920 |

**Observed:** The walk's resize-split step (rest-panels step 12) is blocked on desktop-1920: "div.dv-sash is covered by div.dv-sash". Two sashes overlap at the point the pointer reaches, so a user's drag may grab the wrong one. The step is skipped on ipad-landscape (touch drag unavailable on WebKit). Not measured further.  **Fix:** check the sash stacking and hit areas where two splits meet.

Evidence: run final, rest-panels desktop-1920 run.json step 12.

**Owner decision (2026-12-06):** Owner: leave it (2x4 px junction).

#### final-walk-13: The chat message list is about 50 px high in a 288x214 panel on android-tablet

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | android-tablet |

**Observed:** After the compact composer (gm-session-combat-audio-08), the list at 288x214 is 50 px high (it was 12 px) and scrolls (scrollHeight 212), so about one message is visible. The other profiles' lists are 282, 126, 194 and 147 px. The dock's default split gives the group 214 px and its minimum is 100.  **Fix:** give the chat group a larger default share on a short tablet, or let the composer take less.

Evidence: run final-live2, data/*/chat-gm.json (list height 50 px at 288x214; 12 px before the fix, run final-live, data/android-tablet/chat*.json).

**Owner decision (2026-12-06):** On short screens (under about 700 px tall) the default split gives the Chat/Actors/Combat group about two-thirds of the column; a user's own split is kept.

**Resolution:** `8f56b007`, `55b40bb2`, `6572581f`: on screens under about 700 px tall the main group takes two thirds of the column, new dockview groups take the layout-tree fractions, and a dragged size is kept.

#### final-walk-14: The login Password input is narrower than the Username input

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

**Observed:** The Password input is about 156-160 px wide beside "Show password", while the Username input spans the card, so the two fields do not line up. Seen in the pictures of every profile checked.  **Fix:** put "Show password" under the field or give the input the full card width.

Evidence: docs/ux-audit/media/final/gm-session-table/ipad-portrait/gm/03-type-password.png; docs/ux-audit/media/final/gm-session-table/ipad-landscape/gm/03-type-password.png; docs/ux-audit/media/final/player-join/android-tablet/player-a/04-log-in.png.

**Owner decision (2026-12-06):** An eye button inside the password box (show / hide, spoken label), so the box spans the card; applies to all four screens that share PasswordField.

**Resolution:** `31d6a439`: the eye button sits inside the password box on all four screens that share the field.

#### final-walk-15: The asset preview pane crowds a short desktop panel and clips the folder row

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | desktop-1920 |

**Observed:** With the preview pane open the docked asset panel is so short that the folder row is cut ("All assets" clips at y about 797) and the pane holds most of the panel. Seen before `690bebd3`, which changed only the narrow-panel layout; the desktop case was not re-measured.  **Fix:** limit the pane's height so the folder row stays visible, or let the panel scroll.

Evidence: docs/ux-audit/media/final/rest-assets/desktop-1920/gm/13-open-asset-preview.png; 14-add-tag.png; 15-search-assets.png; 16-delete-asset.png.

**Owner decision (2026-12-06):** The asset browser's search, filters and folder row stay pinned at the top; the preview picture is capped to about a third of the panel height.

**Resolution:** `406a227b`, `40072ee1`: search, filters and folder row stay pinned, the preview is capped to about a third of the panel, and the panel fills its slot so the toolbar stays above the status bar.

#### final-walk-16: The favourite star's backing covers audio tile names

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920 |

**Observed:** On audio tiles the dark square behind the star covers part of the file name ("mock-ambien..." is cut).  **Fix:** move the star clear of the name or shrink the backing on tiles without a picture.

Evidence: docs/ux-audit/media/final/rest-assets/desktop-1920/gm/07-open-asset-browser.png; 08-upload-image.png; 09-choose-horizontal-layout.png.

**Owner decision (2026-12-06):** The favourite star moves to the top-left corner on every tile.

**Resolution:** `406a227b`: the favourite star stands at the top-left of every grid tile. The list view's in-row star is not a tile and keeps its place.

#### final-walk-17: Note rows wrap the name and "Move to" in a narrow panel

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-landscape, desktop-1920 (floating window) |

**Observed:** In the narrow docked panel on ipad-landscape and in the floating Notes window on desktop-1920, the note name ("Mock Briefing") and "Move to" each wrap onto two lines in the row.  **Fix:** let the name truncate and keep "Move to" on one line, or stack the actions under the name.

Evidence: docs/ux-audit/media/final/rest-notes-tables/ipad-landscape/gm/07-open-notes.png; docs/ux-audit/media/final/rest-panels/desktop-1920/gm/10-pop-out-panel.png; docs/ux-audit/media/final/rest-panels/ipad-landscape/gm/10-pop-out-panel.png.

**Owner decision (2026-12-06):** Note rows: Move to and Delete move into a "..." row menu; the name takes the row and truncates with a tooltip.

**Resolution:** `621f4caa`, `9128fb9b`: note rows keep the name on one line and hold Move to and Delete in a "..." menu; a row whose user can do neither shows no button.

#### final-walk-18: The tour offer card covers half the empty-stage text and a token on ipad-portrait

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Minor | small | fixed | ipad-portrait |

**Observed:** In gm-first-run on ipad-portrait the offer card covers the left half of the empty-stage sentence ("ose a background in Scenes..." is all that shows), and in player-join it overlaps a token near x 305, y 224 at the card's right edge. Measured live (run final-live): the card is 240x178 at (65,100) and overlaps only the stage canvas on all five profiles.  **Fix:** place the card where it covers no stage content at 834 px wide, or shrink it.

Evidence: docs/ux-audit/media/final/gm-first-run/ipad-portrait/gm/12-see-tour-offer.png; docs/ux-audit/media/final/player-join/ipad-portrait/player-b/08-see-tour-offer.png.

**Owner decision (2026-12-06):** The tour offer card moves to the stage bottom-right with the notices; measure on all five profiles before calling it done.

**Resolution:** `c67c0869`: the tour offer stands in the stage's bottom-right corner with the notices. Walked on ipad-portrait (verification-final2.md): not covering the sentence, about 1 to 2 px clear.

#### final-walk-19: The chevron on the world button has 1.64:1 contrast

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet |

**Observed:** The chevron on the worlds-screen button measures 1.64:1 against the blue (run final-live, gm-a.json), as the "(gm)" suffix did before `e91a3977`. It is decorative, so a text ratio may not apply.  **Fix:** give the chevron the on-accent colour, as the suffix has.

Evidence: run final-live, data/*/gm-a.json.

**Owner decision (2026-12-06):** The chevron takes the button's on-accent colour.

**Resolution:** `31d6a439`: the chevron takes the button's on-accent colour.

#### final-walk-20: The worlds-row "..." trigger is a small dim glyph

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | desktop-1920, ipad-portrait, android-tablet |

**Observed:** With Delete moved into a row menu, the trigger is a "..." glyph about 38 px right of the world button, small and dim with no visible button edge, so it is a weak target on touch.  **Fix:** draw the trigger with a visible edge or fill and the 44 px hit area on touch.

Evidence: docs/ux-audit/media/final/gm-scene-prep/android-tablet/gm/04-log-in.png; docs/ux-audit/media/final/gm-scene-prep/desktop-1920/gm/04-log-in.png; docs/ux-audit/media/final/gm-scene-prep/ipad-portrait/gm/04-log-in.png.

**Owner decision (2026-12-06):** A visible outline on the worlds screen's "..." trigger only; list rows keep plain dots.

**Resolution:** `31d6a439`, `9128fb9b`: the worlds screen's "..." trigger has an outline in the control-edge colour; list rows keep plain dots.

#### final-walk-21: The Settings panel on iPad shows no scroll cue

| Severity | Size | Status | Profiles |
|---|---|---|---|
| Polish | small | fixed | ipad-landscape |

**Observed:** The section navigation is a single line cut at "Pe" with no scroll cue, and the panel's scrollbar is an overlay (width 0, measured live in run final-live, settings.json), so nothing shows that more sections lie below.  **Fix:** wrap the section chips or show a fade or arrow at the cut edge.

Evidence: docs/ux-audit/media/final/rest-settings-keys/ipad-landscape/gm/07-open-settings.png; docs/ux-audit/media/final/rest-backups/ipad-landscape/gm/07-open-settings.png.

**Owner decision (2026-12-06):** Superseded by final-walk-11's Settings redesign (section list replaces the chip row); check on both iPads after it lands.

**Resolution:** `b480e1ad`, `05e157ac`: replaced by the Settings redesign; both iPads walked (verification-final2.md): ipad-portrait shows the section list (it fits, no cut) beside a settings page that fades at the bottom, ipad-landscape the pinned section button.
