# Observations: player-join on android

Scope: flow player-join (log in or accept an invite, land in the world), profile android-tablet, roles player-a and player-b. Android tablet results are from Playwright Chromium touch emulation, not a real device; the keyboard is an estimate drawn as a dark band, not a real soft keyboard. Viewport in every screenshot is 1024x640 (landscape only; portrait was not captured). Pixel sizes below are read off screenshots and assume 1 screenshot px = 1 CSS px (unverified).

## Run facts
| Profile / role | Engine | Outcome | floorMs | Run notes |
|---|---|---|---|---|
| android-tablet / player-a | chromium (emulated) | complete (5 steps: open-app, type-username, type-password, log-in, enter-world) | 8.06 | none (notes empty) |
| android-tablet / player-b | chromium (emulated) | complete (9 steps: ... log-in, open-invite-entry, type-invite-code, join-world, see-tour-offer, decline-tour) | 5.43 | none (notes empty) |

Timing (feedbackMs minus floorMs, from run.json): player-a open-app 312 (304 net), type 52, type 52, log-in 110, enter-world 308. player-b open-app 259, type 69, type 65, log-in 120, open-invite-entry 25, type-invite-code 116, join-world 498, see-tour-offer 8, decline-tour 36. No step is blocked, skipped or no-feedback; no step is scrolled or covered (coveredBy null everywhere). Keyboard.covered is false at every typed step. layoutShift is 0.0613 on step 1 for both roles, 0 elsewhere. Video offsets: join-world at video.webm @ 00:01 (1140 ms).

## Strengths
- S1. Login card is simple and clear: one heading, two labelled fields, one primary action, nothing else to decide. Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/01-open-app.png (step 01).
- S2. Focus is visible on touch: the active field gets a blue border and outer ring, in both the login and invite fields. Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/02-type-username.png (step 02); docs/ux-audit/media/before/player-join/android-tablet/player-a/03-type-password.png (step 03); docs/ux-audit/media/before/player-join/android-tablet/player-b/05-open-invite-entry.png (step 05).
- S3. Typing feedback is instant: 52-69 ms for username and password, 116 ms for the invite code, against floors of 5-8 ms. Evidence: player-a run.json step 2 (feedbackMs 52), step 3 (52); player-b run.json step 2 (69), step 6 (116).
- S4. Waits stay under 1 s with no dead time: log-in 110-120 ms, enter-world 308 ms, join-world 498 ms. Evidence: run.json steps 4, 5 (player-a); steps 4, 7 (player-b).
- S5. Both entry paths are on one screen with a plain empty state ("No worlds yet.") and the world row shows the role "(player)". Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/04-log-in.png (step 04); docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04).
- S6. The login fields stay clear of the estimated keyboard (field bottoms 259.9 and 335.9 against keyboard top 371.2), so typing never hides the field being typed in. Evidence: player-a run.json steps 2-3 keyboard; docs/ux-audit/media/before/player-join/android-tablet/player-a/03-type-password-keyboard.png (step 03).
- S7. The tour offer has three clear choices (Take Tour, Not Now, Disable Tutorials), does not block the world, and the decline tells the user where to find the tour again. Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/08-see-tour-offer.png (step 08); docs/ux-audit/media/before/player-join/android-tablet/player-b/09-decline-tour.png (step 09).
- S8. The path is short: 4 steps to the world for a returning player, 6 for an invite (login, code, join), with the world arriving straight after a successful join. Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07).

## Problems
### O1. Left tool column labels are clipped and wrap in the world view
- Profiles: android-tablet (player-a, player-b)
- Severity: Major
- Dimension: rendered
- Observed: the tool column is about 48 px wide. "Select / Move" is cut at the right edge and wraps to three lines; "Center on my token" wraps to four lines and is greyed; "Meas" is truncated from "Measure". Emoji buttons continue below and are cut by the tour popup and the status bar.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Cause (inferred from source): not read; the column width looks fixed against text labels. Unverified.
- Fix size: small (text and labels, size inside one component).
- Suggested change: use short labels or icons with tooltips, ellipsis instead of wrapping, and a column width that fits the longest label.

### O2. Tour offer covers the bottom of the tool column and the map
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: the "Take a quick tour?" popup sits over the lower tool buttons and the bottom-left of the map, hiding the emoji buttons and a token-like dot partly. It is not dismissable by tapping elsewhere (not tested).
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-join/android-tablet/player-b/08-see-tour-offer.png (step 08)
- Fix size: small (position/spacing inside one component).
- Suggested change: anchor the offer where it covers no controls, for example above the status bar over the chat area.

### O3. Default split gives the chat half the width and leaves the map about 487 px wide
- Profiles: android-tablet
- Severity: Minor
- Dimension: tablet
- Observed: on landing, chat (about 485 px) and map (about 487 px) split the width evenly while the chat is empty; the map shows about 7 grid columns.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Fix size: big (changing the default panel arrangement).
- Suggested change: give the map the larger share on a tablet-width viewport by default.

### O4. Chat composer row is crowded and its selects look unthemed
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: "Myself" and "Roll mode" selects, a one-line textarea, "@doc" and "Send" share one row. The selects use a grey native look with bold white text that does not match the app buttons. The textarea placeholder "Message #General" is clipped at the top. Selects are about 44 px tall.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05)
- Fix size: small (spacing, size, theme tokens).
- Suggested change: style the selects with the app tokens, give the textarea room for its placeholder, and wrap the row if needed.

### O5. Channel tabs do not show which is active
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: All, General and GM are all solid blue; only "All" is bolder, so the selected channel is a weak signal.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Fix size: small (color with existing tokens).
- Suggested change: use a clearly different fill for inactive tabs.

### O6. Header shows a raw world id and unnamed presence avatars
- Profiles: android-tablet
- Severity: Minor
- Dimension: rendered
- Observed: the top bar reads "world f9413339-fe68-497f-8b3a-c48ca6c2199f" and the three presence avatars each show only "U". The worlds list showed the name "Synthetic Test World" a step earlier.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04)
- Fix size: small (text and labels).
- Suggested change: show the world name and user names or initials that differ per person.

### O7. Canvas is blank with no loading state right after entering the world
- Profiles: android-tablet (player-a)
- Severity: Minor
- Dimension: responsiveness
- Observed: at 308 ms after the tap the map area is empty dark, with the tour offer already showing. The invite path at 498 ms already showed the grid.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05); docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Timing: enter-world feedbackMs 308, floorMs 8.06 (player-a); join-world feedbackMs 498, floorMs 5.43 (player-b). Both under 1 s.
- Fix size: small (a missing loading state).
- Suggested change: show a short loading state or the empty grid until the scene renders.

### O8. The estimated keyboard covers the Log in button
- Profiles: android-tablet
- Severity: Minor
- Dimension: tablet
- Observed: with the keyboard estimate up, its band starts at y 371 and cuts across the "Log in" button (y 348-390); the field itself is clear. This is an estimate, not a real keyboard.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/03-type-password-keyboard.png (step 03); docs/ux-audit/media/before/player-join/android-tablet/player-b/03-type-password-keyboard.png (step 03); keyboard fieldBottom 335.875, keyboardTop 371.2 (run.json step 3)
- Fix size: small (position/spacing inside the screen).
- Suggested change: place the card higher or scroll the button into view when a field is focused; make sure Enter submits (not tested).

### O9. Controls on login and worlds screens are under 48 px tall
- Profiles: android-tablet
- Severity: Polish
- Dimension: tablet
- Observed: inputs are about 38 px tall (y 221-259), "Log in" and world-screen buttons about 42 px, "Join with an invite code" about 42 px. This passes the WCAG 2.2 24 px minimum but is below the common 48 px touch guidance for Android.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/01-open-app.png (step 01); docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04)
- Fix size: small (touch target size).
- Suggested change: raise control height to 44-48 px on touch.

### O10. Invite code field is too narrow and has no visible label
- Profiles: android-tablet (player-b)
- Severity: Minor
- Dimension: flow
- Observed: the field is about 200 px wide and shows a 32-character code from the middle ("...f63eec64c59659ae4c73ce"); the start is cut. The label exists only as placeholder text, which disappears once typing starts.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/06-type-invite-code.png (step 06); docs/ux-audit/media/before/player-join/android-tablet/player-b/05-open-invite-entry.png (step 05)
- Fix size: small (labels, size).
- Suggested change: add a visible label and widen the field to show the whole code.

### O11. "Create world" and "Join with an invite code" carry equal weight, both shown to a player
- Profiles: android-tablet
- Severity: Polish
- Dimension: flow
- Observed: both rows use the same primary blue button and sit under a world list headed "Your worlds"; the player-a screen lists their world as a plain row that does not look like a button.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04); docs/ux-audit/media/before/player-join/android-tablet/player-b/04-log-in.png (step 04)
- Cause (inferred from source): WorldSelect.svelte renders the world row as a button (class "enter") and the create form unconditionally; role is not read for create. Unverified for visual weight.
- Fix size: small (visual weight with existing tokens).
- Suggested change: make the world row the primary action, and the create and join actions secondary.

### O12. Worlds screen is left-aligned while the login card is centered
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: login is a centered card (x 337-687); the worlds screen is a left-aligned column starting at x 272 with no card, so the layout jumps between consecutive screens. Both leave the lower third of the screen empty.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/03-type-password.png (step 03); docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04)
- Fix size: small (spacing/alignment inside one screen).
- Suggested change: put the worlds screen in the same card or the same center axis.

### O13. Joining by invite lands in the world with no confirmation of what was joined
- Profiles: android-tablet (player-b)
- Severity: Minor
- Dimension: flow
- Observed: after tapping join, the next screenshot is the world view; no message names the world or the role gained. The header shows only an id (see O6).
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Timing: join-world feedbackMs 498 (video.webm @ 00:01).
- Fix size: small (a missing confirmation state).
- Suggested change: show a short "Joined {world name} as player" notice.

### O14. Declining the tour leads to a second dismiss
- Profiles: android-tablet (player-b)
- Severity: Polish
- Dimension: flow
- Observed: "Not Now" replaces the offer with "You can take a tour any time: open Settings and choose Replay tours." plus a "Got it" button, so one more tap is needed. The hint helps (S7) but is a second prompt.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/09-decline-tour.png (step 09)
- Fix size: small (text, state).
- Suggested change: auto-dismiss the hint after a few seconds, or show it as a toast.

### O15. A 0.061 layout shift when the login screen first appears
- Profiles: android-tablet (both roles)
- Severity: Polish
- Dimension: responsiveness
- Observed: layoutShift 0.0613 on step 1 in both runs, 0 afterwards. Screenshot 01 shows the card settled, so what shifted is not visible in the capture.
- Evidence: run.json step 1 layoutShift 0.061328125 (player-a and player-b); docs/ux-audit/media/before/player-join/android-tablet/player-a/01-open-app.png (step 01)
- Timing: open-app feedbackMs 312 / 259, floorMs 8.06 / 5.43.
- Fix size: small (reserve the card space).
- Suggested change: reserve the card's size or fonts before first paint. Below the 0.1 "good" threshold, so low priority.

### O16. Login fields get no initial focus; secondary text has low contrast by eye
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: no field has focus on arrival, so the user must tap before typing. Labels ("Username", "Password"), the "(player)" role text and placeholders are grey on dark and look faint; contrast was not measured.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-a/01-open-app.png (step 01); docs/ux-audit/media/before/player-join/android-tablet/player-a/04-log-in.png (step 04)
- Fix size: small (focus order, color with existing tokens).
- Suggested change: focus the username on load; check text contrast against 4.5:1 and lift the greys that miss.

### O17. Unexplained red outline around the map
- Profiles: android-tablet
- Severity: Polish
- Dimension: rendered
- Observed: a thin red-pink line runs along the top and left edge of the map area. Nothing on screen says what it means.
- Evidence: docs/ux-audit/media/before/player-join/android-tablet/player-b/07-join-world.png (step 07); docs/ux-audit/media/before/player-join/android-tablet/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): not read. Unverified.
- Fix size: small (color).
- Suggested change: if it marks focus or a state, use the focus color and add a label; otherwise remove.

## Functional bugs
None seen on this profile. Unverified in source: WorldSelect.svelte's redeem() has no try/catch, and its own comment says a network-level fetch rejection would be unhandled (Cause, inferred from source; not reproduced on screen).

## Harness issues
- Step 5 (player-b, open-invite-entry): a tap on the invite field with no screen change; the screenshot only shows focus. Not a UI problem.
- Steps 2-3, 6 (both roles): keyboard is a fixed-size dark band (top 371.2 of 640), not a real Android keyboard, so any covered/clear verdict is an estimate.
- Player-a never uses the invite path and stops at the world with the tour offer showing; the tour is only exercised by player-b.
- Error paths (wrong password, bad invite code) were not walked, so error messages and recovery are not judged.
- Portrait orientation was not captured for android-tablet.
- Step 4 (player-a, name "log-in"): its screenshot shows the worlds list, so it records the result of the log-in, not the tap.
