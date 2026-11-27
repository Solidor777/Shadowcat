# Observations: player-join on ipad

All results are from emulated tablets (Playwright WebKit touch emulation), not real iPads. Keyboard figures are estimates, not a real on-screen keyboard. Screenshot pixel measurements below assume 1 screenshot px = 1 CSS px (portrait image is 834 px wide, landscape 1194 px).
Paths are relative to C:\Dev\Shadowcat\docs/ux-audit/media/before/player-join/. Roles: player-a (existing account, already seated in a world), player-b (new player: logs in, joins with an invite code). Source was not read; no "Cause (inferred from source)" lines are given.

## Run facts
| Profile | Role | Engine | Outcome | floorMs | Notes (run.json) |
|---|---|---|---|---|---|
| ipad-portrait | player-a | webkit, emulated | complete (5 steps) | 74.6 | no step notes; layoutShift 0 all steps; keyboard.covered false |
| ipad-portrait | player-b | webkit, emulated | complete (9 steps) | 6.9 | no step notes; layoutShift 0; keyboard.covered false (fieldBottom 259-343, keyboardTop 835.8) |
| ipad-landscape | player-a | webkit, emulated | complete (5 steps) | 77.6 | no step notes; layoutShift 0; keyboard.covered false |
| ipad-landscape | player-b | webkit, emulated | complete (9 steps) | 9.0 | no step notes; layoutShift 0; keyboard.covered false (fieldBottom 259-343, keyboardTop 483.7) |

No step was blocked, skipped or no-feedback. No *-keyboard.png was viewed because keyboard.covered is false for every step. Layout shift is Chromium-only per the brief, so the 0 values on WebKit are not evidence either way.

## Strengths
- S1: Login card is minimal and clear: product name, two labelled fields, one full-width primary button. Evidence: ipad-portrait/player-b/01-open-app.png (step 01); ipad-landscape/player-b/01-open-app.png (step 01).
- S2: Focused fields show a clear blue focus ring, so the active field is obvious while typing. Evidence: ipad-portrait/player-b/02-type-username.png (step 02); 03-type-password.png (step 03); 05-open-invite-entry.png (step 05).
- S3: Invite entry is findable: the "Your worlds" page offers a separate "Invite code" field with a self-describing button "Join with an invite code", right after login (a new player needs login then one screen then join). Evidence: ipad-portrait/player-b/04-log-in.png (step 04).
- S4: The "No worlds yet." empty state tells a new player their state instead of showing a blank list. Evidence: ipad-landscape/player-b/04-log-in.png (step 04).
- S5: The tour offer is non-blocking, offers "Take Tour / Not Now / Disable Tutorials", and after "Not Now" tells the player where to find it later ("open Settings and choose Replay tours") with a single "Got it". Evidence: ipad-portrait/player-b/07-join-world.png (step 07); 09-decline-tour.png (step 09).
- S6: Fast feedback on simple taps: open-invite-entry feedbackMs 90 (portrait, floor 6.9) and 153 (landscape, floor 9.0); log-in 225/214 ms; decline-tour 171/158 ms. Evidence: ipad-portrait/player-b/run.json steps 4, 5, 9; ipad-landscape/player-b/run.json steps 4, 5, 9.
- S7: On landing, the player's role ("player") is shown in the status bar and the chat is already open and usable, so the player arrives somewhere active. Evidence: ipad-portrait/player-b/09-decline-tour.png (step 09).
- S8: The keyboard estimate never covers the field being typed in, with 140 px or more of clearance (landscape: fieldBottom 342.9 vs keyboardTop 483.7; portrait: 342.9 vs 835.8). Evidence: ipad-landscape/player-b/run.json step 6 keyboard; ipad-portrait/player-b/run.json step 6 keyboard.
- S9: Consistent dark theme and one blue accent across login, worlds list and shell. Evidence: ipad-portrait/player-b/01-open-app.png (step 01), 04-log-in.png (step 04), 07-join-world.png (step 07).

## Problems

### O1: Landscape tool rail runs off the bottom and is covered by the tour toast
- Profiles: ipad-landscape
- Severity: Major
- Dimension: tablet
- Observed: The left tool rail (Select/Move, Measure, Ping, FX, Center on my token, then the emote buttons) is taller than the 834 px landscape viewport. The last visible emote button is cut by the status bar (around y 790), and the Custom and "Send emote" buttons visible in portrait are not shown at all. In step 07 the tour toast also sits on top of the lower rail buttons. I could not scroll on WebKit in this tool, so whether the rail scrolls is unverified; the screenshot shows no scrollbar or overflow cue.
- Evidence: ipad-landscape/player-b/07-join-world.png (step 07); ipad-landscape/player-b/09-decline-tour.png (step 09). Compare ipad-portrait/player-b/09-decline-tour.png (step 09), where the rail ends at about y 970.
- Fix size: small (matches: a missing overflow behaviour / sizing inside one component; keeps structure). If the fix instead moves tools to another panel, big.
- Suggested change: let the rail scroll or wrap to two columns when the viewport is short, and show a fade or scroll cue at the clipped edge.

### O2: Chat message field is tiny in portrait
- Profiles: ipad-portrait
- Severity: Major
- Dimension: rendered
- Observed: In the first screen after joining, the composer row packs "Myself", "Roll mode", a message input, "@doc" and "Send" into 834 px. The message input is about 68 px wide and shows its placeholder wrapped over two lines ("Message / #General"), while the two selects and "@doc" take most of the width. Typing the main action (a message) goes into the smallest control. In landscape the input is about 250 px wide (ipad-landscape/player-b/07-join-world.png).
- Evidence: ipad-portrait/player-b/07-join-world.png (step 07); ipad-portrait/player-b/09-decline-tour.png (step 09).
- Fix size: small (matches: spacing/size inside one component, no structure change).
- Suggested change: give the message input the flexible width and move the selects and "@doc" to a second row or collapse them into a menu at narrow widths.

### O3: Tool rail labels are truncated and wrap inside the narrow rail
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: The rail is about 48 px wide; "Select / Move" wraps over three lines and is clipped at the right edge, "Measure" reads "Meas", "Custom" reads "Cus", and "Send emote" and "Center on my token" wrap and are clipped. The "Center on my token" label is in a dimmer grey than its neighbours and looks disabled without saying why.
- Evidence: ipad-portrait/player-b/09-decline-tour.png (step 09); ipad-landscape/player-b/07-join-world.png (step 07).
- Fix size: small (matches: text and labels, size).
- Suggested change: use icons with accessible labels, or widen the rail and use short labels that fit; explain or hide the dimmed control.

### O4: Tour toast covers the rail in landscape; "Disable Tutorials" wording
- Profiles: ipad-landscape (cover); both (wording)
- Severity: Minor
- Dimension: rendered
- Observed: In landscape the toast (x 12-366, y 693-795) overlaps the lower emote buttons. "Disable Tutorials" sits next to "Not Now" with the same weight, and its scope (all tours, forever?) is not stated, so a mis-tap on a 42 px-tall button next to "Not Now" has an unclear result.
- Evidence: ipad-landscape/player-b/07-join-world.png (step 07); ipad-portrait/player-b/07-join-world.png (step 07).
- Fix size: small (matches: text and labels; spacing).
- Suggested change: place the toast where it does not cover controls; rename to "Turn off tutorials" and give it a quieter style than "Not Now".

### O5: Empty black canvas on arrival with no loading or empty message
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: flow
- Observed: The scene area is solid black on arrival and after dismissing the tour, with no text such as "Waiting for the GM to show a scene". A new player cannot tell whether the scene is loading, empty, or broken. The same black area appears for player-a.
- Evidence: ipad-portrait/player-b/09-decline-tour.png (step 09); ipad-portrait/player-a/05-enter-world.png (step 05); ipad-landscape/player-a/05-enter-world.png (step 05).
- Fix size: small (matches: a missing loading or empty state).
- Suggested change: add an empty-state message in the canvas ("No scene is active yet") and a loading state while the scene loads.

### O6: Header shows a raw world UUID instead of the world name
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: The top bar reads "shadowcat  world b129c454-4fc8-4f99-9fe6-5e8952d0cd65" while the worlds list named the world "Synthetic Test World" (player-a step 04). The player loses the human name the moment they land.
- Evidence: ipad-portrait/player-b/09-decline-tour.png (step 09); ipad-portrait/player-a/04-log-in.png (step 04); ipad-landscape/player-b/07-join-world.png (step 07).
- Fix size: small (matches: text and labels).
- Suggested change: show the world name in the header (UUID only as a tooltip or in settings).

### O7: Worlds page gives a new invited player two equal primary actions, with "Create world" first
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: flow
- Observed: A player who arrives to accept an invite lands on "Your worlds / No worlds yet." with "Create world" above "Join with an invite code", both identical blue buttons and the same size. Nothing says "Got an invite? Enter it here". The invite path works (flow completed) but needs the player to choose between two same-weight forms. The invite itself is a typed code, with no link-based accept, so the player copies a long code onto a tablet.
- Evidence: ipad-portrait/player-b/04-log-in.png (step 04); ipad-landscape/player-b/04-log-in.png (step 04).
- Fix size: small for ordering and button style within the screen; big if a link-based invite accept is added (new flow step).
- Suggested change: when the player has no worlds, lead with the invite field and style "Create world" as a secondary button.

### O8: Invite code field has no label and clips long codes
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: "Invite code" is only a placeholder, which vanishes once typing starts (06). The field is about 207 px wide; a 32-character code shows only its tail (portrait: "...07f21c43ace8ed2b7a0136" with the start clipped; landscape shows only the first part), so the player cannot check the whole code before tapping Join.
- Evidence: ipad-portrait/player-b/06-type-invite-code.png (step 06); ipad-landscape/player-b/06-type-invite-code.png (step 06).
- Fix size: small (matches: text and labels, size).
- Suggested change: add a visible label, widen the field to the available width, and use a monospace face.

### O9: Join world takes about 1 s with nothing to see in the evidence
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: responsiveness
- Observed: The join tap to arrival in the world is 1018 ms (portrait, floor 6.9, so about 1011 ms over floor) and 933 ms (landscape, floor 9.0, about 924 ms over). That is at the roughly 1 s mark where a progress indicator is expected (Nielsen 1993). The screenshot is taken at arrival, so whether a busy state shows on the button during the wait is unverified; video.webm @ 00:03 (portrait, videoOffsetMs 3657) and video.webm @ 00:03 (landscape, 3649) would show it, but I cannot watch video.
- Evidence: ipad-portrait/player-b/run.json step 7 (feedbackMs 1018, floorMs 6.91); ipad-landscape/player-b/run.json step 7 (feedbackMs 933, floorMs 9.0).
- Timing: 1018 ms / 933 ms vs floor 6.9 / 9.0. Other player-a steps: enter-world 788 ms and 826 ms vs floor 74.6 / 77.6.
- Fix size: small (matches: a missing loading state) if no indicator exists.
- Suggested change: disable the button and show "Joining..." while the request runs.

### O10: Touch targets under 44 px
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: tablet
- Observed (measured from the screenshots): login fields about 39 px tall (y 221-260), "Log in" about 42 px, invite input and "Join with an invite code" about 42 px, "Create world" about 42 px, tour buttons about 42 px, and the chat message input and composer selects roughly 44 px or under. These sit below the 44 pt Apple guideline; the spacing between the two worlds-page rows is 16 px, which limits mis-taps. Emulation does not show finger accuracy.
- Evidence: ipad-portrait/player-b/01-open-app.png (step 01); 04-log-in.png (step 04); 07-join-world.png (step 07).
- Fix size: small (matches: touch target size).
- Suggested change: set a 44 px minimum height on form controls and buttons at tablet widths.

### O11: Existing world row has no visible way to enter it
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: flow
- Observed: For a returning player the world appears as a dark row "Synthetic Test World (player)" next to the same-styled form below. It has no chevron, button styling or "Enter" label, so it reads as information rather than a control. The role is shown as a small grey lowercase "(player)". The run did enter it (step 05, button.enter), so this is a discoverability risk, not a blocker.
- Evidence: ipad-portrait/player-a/04-log-in.png (step 04).
- Fix size: small (matches: text and labels, signifier).
- Suggested change: add an "Enter" button or chevron on the row.

### O12: Chat filter buttons do not show which one is selected
- Profiles: ipad-portrait, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: "All", "General" and "GM" are all filled with the same blue as primary buttons; only "All" differs, by bold text. Selection is carried by weight only, and the blue is the same as actions such as "Send"/"@doc", so tabs and actions are not distinguishable.
- Evidence: ipad-portrait/player-b/09-decline-tour.png (step 09); ipad-landscape/player-b/09-decline-tour.png (step 09).
- Fix size: small (matches: color/contrast with existing theme tokens).
- Suggested change: use a neutral fill for unselected tabs and the accent for the selected one.

### O13: Presence avatars all read "U"
- Profiles: ipad-portrait, ipad-landscape
- Severity: Polish
- Dimension: rendered
- Observed: Three presence avatars in the top bar all show "U" with small grey/green dots; the dot is the only differentiator. Possibly an artifact of the test usernames ("ux-..."); unverified.
- Evidence: ipad-portrait/player-b/07-join-world.png (step 07); ipad-portrait/player-a/05-enter-world.png (step 05; the dots differ from player-b's view).
- Fix size: small (matches: text/labels).
- Suggested change: add a name tooltip or tap-to-show label; confirm initials logic.

### O14: Small grey text and placeholders look low contrast
- Profiles: ipad-portrait, ipad-landscape
- Severity: Polish
- Dimension: rendered
- Observed: By eye (contrast ratios not measured), the "Username"/"Password" labels, the "No worlds yet." line, placeholders, "(player)" and the disabled "Send" button are mid-grey on dark at about 13-14 px. The disabled "Send" button is nearly the same value as its background.
- Evidence: ipad-portrait/player-b/01-open-app.png (step 01); 04-log-in.png (step 04); 07-join-world.png (step 07).
- Fix size: small (matches: color and contrast with existing theme tokens).
- Suggested change: measure these against 4.5:1 and lift the label and placeholder tokens.

### O15: Content sits in the top third; layout alignment differs between screens
- Profiles: ipad-portrait, ipad-landscape
- Severity: Polish
- Dimension: rendered
- Observed: The login card is centred horizontally in the top 415 px while "Your worlds" is left-aligned to a column starting about x 177 (portrait) / 357 (landscape) with a heading edge that does not match the login card. About two thirds of each screen is empty. The change in alignment between login and worlds makes the two look like different apps.
- Evidence: ipad-portrait/player-b/01-open-app.png (step 01) vs 04-log-in.png (step 04); ipad-landscape/player-b/01-open-app.png vs 04-log-in.png.
- Fix size: small (matches: spacing/alignment inside one screen).
- Suggested change: use one container recipe for both screens and centre content vertically or add a top offset.

## Functional bugs
None seen in these runs. Both roles reached the world on both profiles.

## Harness issues
- Step 08 see-tour-offer (ipad-portrait and ipad-landscape, player-b): the screenshot is identical to step 07, because the tour toast was already on screen when step 07 was captured (feedbackMs 57/52). The step adds no information.
- Step 05 open-invite-entry (both profiles, player-b): input "tap", target input; it only focuses the field, so the name suggests more happens than does. Screenshot shows focus only.
- Type steps (02, 03, 06): feedbackMs (for example 1109 and 1812 ms on portrait player-a) likely includes the time to type the text, so minus-floor values are not a measure of UI lag; unverified from run.json alone. player-a floorMs (74.6 / 77.6) is about ten times player-b's (6.9 / 9.0), so the two roles' timings are not directly comparable.
- Keyboard screenshots were not viewed (covered false everywhere), so the keyboard estimate is only checked via run.json numbers.

## Decisions
- Took 1 screenshot px = 1 CSS px for pixel measurements.
- Merged both profiles into one problem when the screenshot shows the same defect; listed profiles per problem.
- Rated O1 Major although I could not test scrolling, since the screenshot shows controls cut off with no cue; the rating drops if the rail scrolls.
- Did not read UI source; no causes are claimed.
- Did not use desktop or android-tablet runs (out of scope).
- Counted video timing only as an offset, not as something watched.
