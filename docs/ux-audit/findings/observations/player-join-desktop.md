# Observations: player-join on desktop

Scope: player-join (log in or accept an invite, land in the world) on desktop-1920 and desktop-1366, roles player-a (existing member, logs in and enters the world) and player-b (logs in, joins with an invite code, sees the tour offer). All four runs are real Chromium, not emulated. No tablet profile is judged here. Skills read first: ux-foundation, web-ux-design, ui-design-craft.

Paths below are relative to `C:\Dev\Shadowcat\`. "P/" = `docs/ux-audit/media/before/player-join/`. A screenshot is cited as P/<profile>/<role>/<file>.

## Run facts

| Profile / role | Engine | Outcome | floorMs | Run notes |
|---|---|---|---|---|
| desktop-1920 / player-a | chromium (emulated: false) | complete (5 steps) | 5.52 | none |
| desktop-1920 / player-b | chromium (emulated: false) | complete (9 steps) | 5.50 | "open-invite-entry: no separate entry control; the invite form is always on the world list" |
| desktop-1366 / player-a | chromium (emulated: false) | complete (5 steps) | 5.18 | none |
| desktop-1366 / player-b | chromium (emulated: false) | complete (9 steps) | 5.17 | none |

Timing (feedbackMs, floor about 5 ms, so feedbackMs minus floor is about feedbackMs). No step is scrolled, covered, blocked, skipped or no-feedback; every step outcome is ok. keyboard is null on every step, so no keyboard-estimate screenshots exist. layoutShift is 0 except step 1.

| Step | 1920 a | 1366 a | 1920 b | 1366 b |
|---|---|---|---|---|
| 1 open-app | 221 (shift 0.033) | 216 (shift 0.046) | 212 (shift 0.033) | 210 (shift 0.046) |
| 2 type-username | 51 | 50 | 70 | 65 |
| 3 type-password | 67 | 37 | 75 | 53 |
| 4 log-in | 121 | 107 | 128 | 130 |
| 5 enter-world (a) / open-invite-entry (b) | 314 | 267 | 37 | 27 |
| 6 type-invite-code (b) | | | 394 | 135 |
| 7 join-world (b) | | | 562 | 488 |
| 8 see-tour-offer (b) | | | 10 | 9 |
| 9 decline-tour (b) | | | 50 | 43 |

Not exercised by the script: wrong password, bad or used invite code, empty submit, any error message. Error recovery cannot be judged from this evidence.

## Strengths

- S1. The login screen is minimal and clear: a wordmark, two labelled fields (Username, Password), one full-width primary button. One task, one obvious action. Evidence: P/desktop-1920/player-a/01-open-app.png (step 01); P/desktop-1366/player-a/ same step.
- S2. Keyboard focus is clearly visible: the focused password field gets a bright blue 2 px ring, and the focused invite-code field does too. Evidence: P/desktop-1920/player-a/03-type-password.png (step 03); P/desktop-1920/player-b/05-open-invite-entry.png (step 05).
- S3. Password is masked and the typed username is readable; fields and primary button are large (about 40 px tall) and easy to hit. Evidence: P/desktop-1920/player-a/03-type-password.png (step 03).
- S4. The joined role is shown next to the world name on the list ("Synthetic Test World (player)"), and the status bar shows "player" in the world. Evidence: P/desktop-1920/player-a/04-log-in.png (step 04); P/desktop-1920/player-a/05-enter-world.png (step 05).
- S5. A world member with one world gets one click from list to world, and the invite join lands directly in the world with no intermediate confirmation page: the invite flow is short (login, paste code, join). Evidence: run.json steps 5-7 for player-b; P/desktop-1920/player-b/07-join-world.png (step 07).
- S6. Responsiveness is good on every step: all feedbackMs values are under 0.6 s, and typing and field focus are 27-130 ms. Evidence: run.json timing entries above (every step <= 562 ms).
- S7. The tour offer is non-blocking (a small popover, the world stays usable), offers three clear choices, and declining tells the user where to find the tour again ("open Settings and choose Replay tours"). Evidence: P/desktop-1366/player-b/08-see-tour-offer.png (step 08); P/desktop-1366/player-b/09-decline-tour.png (step 09).
- S8. Consistent dark theme and one blue accent across login, world list and world; same button and input geometry on login and world list. Evidence: P/desktop-1920/player-a/04-log-in.png (step 04).
- S9. The world screen holds up at 1366: the map and chat split cleanly and nothing overflows the viewport. Evidence: P/desktop-1366/player-a/05-enter-world.png (step 05).

## Problems

### O1. Topbar names the world by its raw id
- Profiles: desktop-1920, desktop-1366 (both roles)
- Severity: Minor
- Dimension: rendered
- Observed: after landing, the topbar reads "shadowcat  world 3eb3ddd7-b3ed-45c2-83e0-ffb3008bc502" (1366: "world 7cc43223-..."). The world list a step earlier showed the friendly name "Synthetic Test World", which the user never sees again.
- Evidence: P/desktop-1920/player-a/05-enter-world.png (step 05); P/desktop-1366/player-a/05-enter-world.png (step 05); name shown in P/desktop-1366/player-a/04-log-in.png (step 04).
- Cause (inferred from source): src/modules/topbar/src/TopBar.svelte:46 renders t("topbar.world", { world }) with `const { world, t } = ctx` at line 17; whether ctx.world is an id or a name was not confirmed.
- Fix size: small (text label; rule: text and labels).
- Suggested change: show the world name, keep the id out of the bar (or as a title tooltip).

### O2. Left tool rail clips its labels on arrival
- Profiles: desktop-1920, desktop-1366 (both roles)
- Severity: Major
- Dimension: rendered
- Observed: the 48 px rail cuts text: "Select / Move" shows "Selec", "Meas", "Cente on my token" wraps to four lines, "Cus" and "Send" are cut. The first screen of the world shows the user tools they cannot read. The emoji buttons are fine.
- Evidence: P/desktop-1920/player-a/05-enter-world.png (step 05); P/desktop-1366/player-a/05-enter-world.png (step 05).
- Cause (inferred from source): the rail has a fixed narrow width and text labels (src/modules/scene-tools/src/ToolRail.svelte); not read in detail.
- Fix size: small (width, label text or icons inside one component; rule: text, spacing, size).
- Suggested change: icon plus short label with a tooltip, or widen the rail enough for the longest label; shorten "Center on my token" to an icon with tooltip.

### O3. The tour offer covers the lower toolbar
- Profiles: desktop-1920, desktop-1366 (player-b)
- Severity: Minor
- Dimension: rendered
- Observed: the offer sits at the bottom-left over the rail and hides the last tool buttons ("Send", emoji) and, at 1366, part of a token at about (360, 635). It stays until answered. The "Got it" follow-up covers the same area.
- Evidence: P/desktop-1920/player-b/08-see-tour-offer.png (step 08); P/desktop-1366/player-b/07-join-world.png (step 07); P/desktop-1366/player-b/09-decline-tour.png (step 09).
- Fix size: small (position of one popover).
- Suggested change: anchor the offer where it covers nothing interactive, such as the empty chat area or the corner above the status bar clear of the rail.

### O4. Declining the tour takes two clicks
- Profiles: desktop-1920, desktop-1366 (player-b)
- Severity: Minor
- Dimension: flow
- Observed: "Not Now" does not end the interaction. It swaps the offer for a second popover with a "Got it" button, so the user must dismiss twice before the first screen is clear. The popover also leaves "Take Tour" / "Not Now" / "Disable Tutorials" without saying what "Disable Tutorials" removes.
- Evidence: P/desktop-1920/player-b/09-decline-tour.png (step 09; run.json step 9, button data-testid tour-offer-later).
- Fix size: big (removing a flow step; rule: adding or removing flow steps). A small alternative inside the popover: fold the "where to find it" hint into the first offer's text.
- Suggested change: put the Replay tours hint in the offer text and make "Not Now" dismiss directly.

### O5. Invite code field has no persistent label and truncates the code
- Profiles: desktop-1920, desktop-1366 (player-b)
- Severity: Minor
- Dimension: rendered / flow
- Observed: the field is labelled only by a placeholder ("Invite code") that disappears on typing. At 200 px wide the pasted code shows only a slice ("787158da0e8c84d2ba9b3", and at 1366 a string starting with ":1832fde0..."), so the user cannot verify what was pasted. The field is not marked as the place to use an invite sent by a GM. There is no explanation of what an invite is.
- Evidence: P/desktop-1920/player-b/06-type-invite-code.png (step 06); P/desktop-1366/player-b/06-type-invite-code.png (step 06).
- Fix size: small (label, width; rules: text and labels, size).
- Suggested change: add a visible label, widen the field to fit the code, and trim spaces on paste.

### O6. Create world and Join compete at equal weight for a player
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: flow / rendered
- Observed: the world list shows two identical blue primary buttons ("Create world", "Join with an invite code") stacked with matching inputs. A player arriving with an invite, the point of this flow, gets no cue about which is theirs. The page offers no heading for either action. Hierarchy puts the secondary actions on par with the main content.
- Evidence: P/desktop-1920/player-b/05-open-invite-entry.png (step 05); P/desktop-1366/player-a/04-log-in.png (step 04).
- Fix size: small (button style with existing tokens, headings above each form).
- Suggested change: group each form under a short heading, make one of them the secondary style, and keep the world rows first.

### O7. Empty world list gives no direction
- Profiles: desktop-1920, desktop-1366 (player-b)
- Severity: Polish
- Dimension: flow
- Observed: a new invitee sees "No worlds yet." in dim grey and nothing pointing to the invite field below.
- Evidence: P/desktop-1920/player-b/05-open-invite-entry.png (step 05); P/desktop-1366/player-b/06-type-invite-code.png (step 06).
- Fix size: small (empty-state text).
- Suggested change: "No worlds yet. Paste the invite code from your GM below to join one."

### O8. Joining and entering give no visible progress or confirmation
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: responsiveness
- Observed: after pressing Join the next frame is the finished world. feedbackMs is 562 (1920) and 488 (1366) against a 5 ms floor: past 0.4 s, under 1 s, so a progress indicator is not required, but the screenshots show no joined confirmation (for example "Joined as player") or button busy state. Enter-world takes 314 / 267 ms with the same absence. The in-between frames were not captured (screenshots are taken after the step), so a transient spinner is unverified. The video offset for the join click is 1400 ms (video.webm @ 00:01.4 at 1920) and 996 ms at 1366; I did not watch it.
- Evidence: run.json timing: desktop-1920/player-b step 07 feedbackMs 562, desktop-1366/player-b step 07 feedbackMs 488, desktop-1920/player-a step 05 feedbackMs 314; P/desktop-1920/player-b/07-join-world.png (step 07).
- Timing: 562 ms / 488 ms for join.
- Fix size: small (busy state on the button, a joined notice).
- Suggested change: disable and relabel the button while the request runs, and show a one-line toast on arrival naming the world and role.

### O9. Login and world-list pages use unrelated column geometry
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: login is a 350 px card, centered horizontally but pinned near the top (card starts 64 px from the top of a 1080 px viewport, leaving about 650 px empty below). The world list is a frameless 480 px column, left-aligned inside its own block, with no card. Heading "Your worlds" sits on the column edge while the login heading sat inside a card. The wordmark appears on login only.
- Evidence: P/desktop-1920/player-a/01-open-app.png (step 01) vs P/desktop-1920/player-a/04-log-in.png (step 04); P/desktop-1366/player-a/04-log-in.png (step 04).
- Fix size: small (spacing, container width; rule: spacing, size).
- Suggested change: one named container width and one vertical start for both pages, and the same wordmark on both.

### O10. Small secondary text and placeholders look low in contrast
- Profiles: desktop-1920, desktop-1366
- Severity: Polish
- Dimension: rendered
- Observed: field labels ("Username", "Password", about 12 px), the "(player)" role tag, placeholders ("New world name", "Invite code"), the disabled Send button in chat, and the status-bar text are grey on dark and appear faint. I did not measure ratios; this is a visual estimate and should be confirmed with a contrast tool.
- Evidence: P/desktop-1920/player-a/01-open-app.png (step 01); P/desktop-1920/player-a/04-log-in.png (step 04); P/desktop-1920/player-a/05-enter-world.png (step 05).
- Fix size: small (color with existing theme tokens).
- Suggested change: raise those greys to the AA ratio and set labels to 14 px.

### O11. Chat composer controls are cryptic and the channel tabs do not show the active one
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered / flow
- Observed: the first thing in the right panel is three equal solid-blue chips (All, General, GM); only "All" is bold, so the current filter is not clear. The composer has two unlabelled native selects ("Myself", "Roll mode"), an "@doc" button with no explanation, and a monospace placeholder "Message #General" that does not match the rest of the UI. The big empty area beneath is unexplained, with no empty-state text.
- Evidence: P/desktop-1920/player-a/05-enter-world.png (step 05); P/desktop-1366/player-a/05-enter-world.png (step 05).
- Fix size: small (labels, selected styling, empty-state text inside the chat panel).
- Suggested change: selected-versus-unselected tab styling, labels or tooltips for the two selects and "@doc", and an empty-state line ("No messages yet").

### O12. Presence badges are identical
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: three circular badges all read "U" with a tiny status dot; the user cannot tell who is online. The wrench icon at the far right has no visible label.
- Evidence: P/desktop-1920/player-a/05-enter-world.png (step 05); P/desktop-1366/player-b/09-decline-tour.png (step 09).
- Cause (inferred from source): src/modules/topbar/src/Presence.test.ts line 10 says a badge is rendered per world member; initials come from the member name, which for the synthetic accounts may start with the same letter ("ux-player-a" style names). The test accounts may explain the identical "U". Unverified.
- Fix size: small (badge content, tooltip).
- Suggested change: distinct color per member, full name on hover and focus.

### O13. Default arrangement gives half the screen to an empty chat
- Profiles: desktop-1920, desktop-1366
- Severity: Minor
- Dimension: rendered
- Observed: on arrival the map takes the left half (about 930 px of 1920) and chat the right half, which at the first screen is almost entirely empty. At 1920 the map region is smaller than the dead area in chat; the composer sits at the top of the panel, not at the bottom.
- Evidence: P/desktop-1920/player-a/05-enter-world.png (step 05); P/desktop-1366/player-a/05-enter-world.png (step 05).
- Fix size: big (changing the default panel layout).
- Suggested change: a default split that favors the map (for example about 70/30) with the composer at the foot of the chat.

### O14. Small layout shift when the login page first renders
- Profiles: desktop-1920, desktop-1366 (all roles)
- Severity: Polish
- Dimension: responsiveness
- Observed: layoutShift 0.033 (1920) and 0.046 (1366) on open-app, with feedbackMs 221 / 216 and no other step shifting. Both are below the 0.1 level usually treated as good, but the cause is probably the card appearing after fonts or the form load. The login page shows no loading state before the form.
- Evidence: run.json step 1 layoutShift for desktop-1920/player-a, desktop-1366/player-a; P/desktop-1920/player-a/01-open-app.png (step 01).
- Timing: 221 ms / 216 ms.
- Fix size: small (reserve space for the card).
- Suggested change: render the card at its final size from the first frame.

## Functional bugs

None found in these runs. All four runs completed, every step outcome is ok, and the login, invite join and tour decline did what they were meant to. Errors (bad password, bad invite) were not exercised, so no statement is made about them.

## Harness issues

- player-b step 5 "open-invite-entry" (both profiles): there is no control to open; the invite form is always visible. The step only focuses the input, so its 27-37 ms timing and screenshot add nothing. The script notes this itself.
- player-b step 8 "see-tour-offer" (both profiles): input is "none", the step only waits, and feedbackMs (9-10 ms) is not an interaction timing.
- player-b step 6 "type-invite-code": a long code entered in one step, feedbackMs 394 (1920) vs 135 (1366) for the same action. The spread is probably timing noise; not a UI difference.
- All steps: the screenshot is taken after the transition, so any loading state between click and result (steps 4, 5, 7) is invisible; transient states are unverified. No step recorded keyboard estimates (keyboard null).
- World state differs between profiles: red wall lines appear on the 1920 map only, and two blue tokens appear only in the 1366 player-b run. This looks like a shared world that earlier flows changed, not a UI difference; the seed is not reset between profiles.
- No error path (wrong password, bad invite code) is scripted.
- Source of causes was only read lightly (Grep on entry, onboarding, topbar, scene-tools); the entry views were not opened.
