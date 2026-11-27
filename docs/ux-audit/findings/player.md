# Player flows: UX audit findings

Merged from the nine per-device observation files in findings/observations/ (player-join, player-character, player-play on desktop, ipad, android). Findings are merged across profiles. Paths are relative to docs/ux-audit/.
Severity rule used when profiles disagree: the highest filed severity is kept unless a "Note" line says otherwise. iPad and android results are emulated, not real devices. "Same as <id>" cross-references findings already filed in findings/gm.md or elsewhere in this file.

## player-join: Log in or accept an invite, land in the world

### Strengths

- Login screen is minimal: wordmark, two labelled fields, one full-width primary button (media/before/player-join/desktop-1920/player-a/01-open-app.png; media/before/player-join/ipad-portrait/player-b/01-open-app.png; media/before/player-join/android-tablet/player-a/01-open-app.png).
- Keyboard focus is clearly visible: blue 2 px ring on login and invite fields (media/before/player-join/desktop-1920/player-a/03-type-password.png; media/before/player-join/ipad-portrait/player-b/02-type-username.png; media/before/player-join/android-tablet/player-a/02-type-username.png).
- Feedback is fast: typing 27-130 ms on desktop, 52-116 ms on android, log-in 107-225 ms; the keyboard estimate never covers the typed field on iPad and the invite field on android.
- The path is short: login, world (returning player, 4 steps) or login, code, Join (invite, about 6 steps), landing directly in the world; the role "(player)" shows next to the world name and in the status bar.
- Both entry paths are on one screen, with a "No worlds yet." empty state (media/before/player-join/ipad-landscape/player-b/04-log-in.png).
- The tour offer is non-blocking, gives three choices, and after "Not Now" says where to find the tour again ("open Settings and choose Replay tours") (media/before/player-join/desktop-1366/player-b/09-decline-tour.png).
- Consistent dark theme and one blue accent across login, worlds and world; the world holds up at 1366 with nothing overflowing (media/before/player-join/desktop-1366/player-a/05-enter-world.png).

### Findings

#### player-join-01 [Major] [small] Left tool rail clips its labels and runs off the bottom of short viewports

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player-a and player-b)
- Observed: The 48 px rail cuts its text: "Select / Move" wraps over three lines and is clipped, "Measure" reads "Meas", "Custom" reads "Cus", "Center on my token" wraps to four lines in dimmer grey, "Send" is cut. On ipad-landscape and android-tablet the rail is also taller than the viewport: the last emote buttons are cut by the status bar and Custom/Send emote are not shown. Whether the rail scrolls was not testable on iPad WebKit and is not counted as a separate finding.
- Evidence: media/before/player-join/desktop-1920/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): src/modules/scene-tools/src/ToolRail.svelte has a fixed narrow width with text labels (not read in detail).
- Fix: Icons with accessible names and tooltips, or a rail wide enough for short labels; ellipsis instead of wrapping; let the rail scroll or use two columns on short viewports, with an edge cue.
- Status: open
- Same as gm-first-run-03, gm-scene-prep-04
- Note: Severity Major as desktop and android filed it; ipad-portrait filed Minor and the ipad-landscape cut-off Major, merged here.

#### player-join-02 [Major] [small] Chat composer row crowds the message field and its selects and "@doc" are unlabelled

- Profiles: ipad-portrait, android-tablet, desktop-1920, desktop-1366
- Observed: The composer packs "Myself", "Roll mode", the message input, "@doc" and "Send" into one row. On ipad-portrait the message input is about 68 px wide and its placeholder wraps over two lines; on ipad-landscape it is about 250 px. On android-tablet the grey native selects do not match the app buttons and the placeholder "Message #General" is clipped at the top. On desktop the two selects and "@doc" have no label or tooltip, the placeholder is monospace, and the empty chat area has no "No messages yet" text.
- Evidence: media/before/player-join/ipad-portrait/player-b/07-join-world.png (step 07)
- Fix: Give the message input the flexible width and move the selects and "@doc" to a second row or a menu at narrow widths; style the selects with the app tokens; add labels or tooltips and an empty-state line.
- Status: open
- Same as gm-session-table-02, gm-scene-prep-11
- Note: Severity Major from ipad-portrait; android filed Minor, desktop Minor (selects and empty chat were part of its chat finding).

#### player-join-03 [Minor] [small] Top bar shows the raw world id instead of the world name

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: After landing the top bar reads "shadowcat  world <uuid>" while the worlds list a step earlier showed "Synthetic Test World".
- Evidence: media/before/player-join/desktop-1920/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): src/modules/topbar/src/TopBar.svelte:46 renders t("topbar.world", { world }) from ctx; whether ctx.world is an id or a name was not confirmed.
- Fix: Show the world name; keep the id as a tooltip or in settings.
- Status: open
- Same as gm-first-run-06

#### player-join-04 [Minor] [small] Tour offer covers the lower tool rail and part of the map

- Profiles: desktop-1920, desktop-1366, ipad-landscape, ipad-portrait, android-tablet (player-b; android player-a also shows it)
- Observed: The offer sits bottom-left over the rail and hides the last tool buttons and, at 1366, part of a token. The "Got it" follow-up covers the same area. On ipad-landscape it spans about x 12-366, y 693-795.
- Evidence: media/before/player-join/desktop-1920/player-b/08-see-tour-offer.png (step 08)
- Fix: Anchor the offer where it covers nothing interactive, such as above the status bar over the chat area.
- Status: open
- Same as gm-first-run-12

#### player-join-05 [Minor] [small] Declining the tour needs a second dismiss, and "Disable Tutorials" is unexplained

- Profiles: desktop-1920, desktop-1366, android-tablet (second dismiss); ipad-portrait, ipad-landscape (wording only)
- Observed: "Not Now" swaps the offer for a second popover with "Got it", so the first screen is clear only after two taps. "Disable Tutorials" sits beside "Not Now" with the same weight and does not say what it removes; on a 42 px-tall button this is a risky mis-tap.
- Evidence: media/before/player-join/desktop-1920/player-b/09-decline-tour.png (step 09)
- Fix: Put the "Settings > Replay tours" hint in the first offer and let "Not Now" dismiss directly (or auto-dismiss the hint as a toast); rename to "Turn off tutorials" in a quieter style.
- Status: open
- Note: Desktop labelled this big (removing a flow step); sized small here because the text-only alternative the desktop file names, and the android fix, need no flow change. Severity Minor from desktop; android Polish.

#### player-join-06 [Minor] [small] Invite code field has no persistent label and truncates the code

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player-b)
- Observed: The field is labelled only by a placeholder that vanishes on typing. At about 200 px a pasted 32-character code shows only a slice, so it cannot be checked before joining.
- Evidence: media/before/player-join/desktop-1920/player-b/06-type-invite-code.png (step 06)
- Fix: Visible label, field widened to the available width, monospace face, trim spaces on paste.
- Status: open

#### player-join-07 [Minor] [small] Create world and Join with an invite code carry equal weight for a player with an invite

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The worlds screen stacks two identical blue primary buttons, "Create world" first, with matching inputs and no heading on either; nothing says "Got an invite? Enter it here".
- Evidence: media/before/player-join/desktop-1920/player-b/05-open-invite-entry.png (step 05)
- Cause (inferred from source): WorldSelect.svelte renders the create form unconditionally; role is not read for create (android file, unverified).
- Fix: Headings above each form; when the player has no worlds lead with the invite field and style Create world as secondary. (A link-based invite accept would add a flow step and is not proposed here.)
- Status: open
- Same as gm-first-run-10
- Note: Severity Minor from desktop, ipad; android filed Polish. Size stays small: ipad named a big variant only for a link-based accept, which is out of this finding.

#### player-join-08 [Minor] [small] Existing world row does not look like something to press

- Profiles: ipad-portrait, ipad-landscape, android-tablet (player-a)
- Observed: A returning player sees "Synthetic Test World (player)" as a dark row with no chevron, button styling or "Enter" label, in the same style as the form below; the role is a small grey "(player)".
- Evidence: media/before/player-join/ipad-portrait/player-a/04-log-in.png (step 04)
- Cause (inferred from source): WorldSelect.svelte renders the row as a button with class "enter" (android file, inferred).
- Fix: Add an "Enter" button or chevron and make this row the primary action.
- Status: open

#### player-join-09 [Minor] [small] Joining or entering a world shows no busy state or confirmation

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: After Join the next frame is the finished world, with no "Joined {world} as player" notice. Join took 562 / 488 ms on desktop, 1018 / 933 ms on ipad and 498 ms on android; enter-world 308-826 ms. Screenshots are taken after the step, so a transient spinner is unverified.
- Evidence: media/before/player-join/desktop-1920/player-b/07-join-world.png (step 07); video.webm @ 00:01.4 (desktop-1920 player-b join click, not watched)
- Fix: Disable and relabel the button while the request runs ("Joining...") and show a one-line notice naming the world and role.
- Status: open
- Same as gm-scene-prep-09, gm-first-run-14

#### player-join-10 [Minor] [small] The stage is a blank black canvas on arrival with no loading or empty message

- Profiles: ipad-portrait, ipad-landscape, android-tablet (player-a)
- Observed: The scene area is solid black or an empty dark grid after entering, with no text such as "No scene is active yet". At 308 ms after the tap android player-a showed an empty canvas while the invite path at 498 ms already showed the grid.
- Evidence: media/before/player-join/ipad-portrait/player-b/09-decline-tour.png (step 09)
- Fix: Add a loading state and an empty-state line in the canvas.
- Status: open
- Same as gm-session-table-05, gm-scene-prep-08

#### player-join-11 [Minor] [small] Chat channel tabs do not show which one is active

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: "All", "General" and "GM" are all solid primary blue; only "All" is bolder, and the same blue marks actions such as Send and "@doc".
- Evidence: media/before/player-join/ipad-portrait/player-b/09-decline-tour.png (step 09)
- Fix: Neutral fill for unselected tabs and the accent for the selected one.
- Status: open
- Same as gm-first-run-13
- Note: Severity Minor from desktop and ipad; android filed Polish.

#### player-join-12 [Minor] [small] Presence badges are identical "U" circles

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Three circular badges all read "U" with a tiny status dot; who is online cannot be told. The test accounts may share an initial (unverified).
- Evidence: media/before/player-join/desktop-1920/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): src/modules/topbar/src/Presence.test.ts line 10 says one badge is rendered per world member; initials come from the member name (desktop file, unverified).
- Fix: Distinct colour per member and the full name on hover, focus or tap.
- Status: open
- Same as gm-session-table-12
- Note: Severity Minor from desktop and android; ipad filed Polish.

#### player-join-13 [Minor] [small] Touch targets on the login and worlds screens are under 44 to 48 px

- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: Login fields are about 38-39 px tall, "Log in", Join, Create world and tour buttons about 42 px. This passes WCAG 2.2 AA (24 px) but is below the 44 pt Apple and 48 px Android guidance; the 16 px gap between rows limits mis-taps.
- Evidence: media/before/player-join/ipad-portrait/player-b/04-log-in.png (step 04)
- Fix: Minimum 44 px (48 px on Android) height for controls at touch widths.
- Status: open
- Same as gm-first-run-15
- Note: Severity Minor from ipad; android filed Polish.

#### player-join-14 [Minor] [small] The keyboard estimate covers the Log in button

- Profiles: android-tablet (player-a, player-b)
- Observed: With the estimated keyboard up, its band starts at y 371 and cuts across "Log in" (y 348-390); the field is clear. The keyboard is a fixed dark band, so this is an estimate. Enter-to-submit was not tested.
- Evidence: media/before/player-join/android-tablet/player-a/03-type-password-keyboard.png (step 03)
- Fix: Place the card higher or scroll the button into view on focus; confirm Enter submits.
- Status: open
- Same as gm-first-run-09 (same pattern, GM admin form)

#### player-join-15 [Minor] [big] Default panel arrangement gives half the width to an empty chat and leaves the map small

- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: On landing, the map takes the left half (about 930 px of 1920; about 487 px on android, about 7 grid columns) and chat the other half, almost entirely empty. At 1920 the map region is smaller than the dead chat area, and the composer sits at the top of the panel.
- Evidence: media/before/player-join/desktop-1920/player-a/05-enter-world.png (step 05); also media/before/player-join/android-tablet/player-b/07-join-world.png
- Fix: Default split that favours the map (about 70/30) with the composer at the foot of chat.
- Status: proposed
- Same as gm-first-run-04, gm-scene-prep-03, gm-session-table-03

#### player-join-16 [Polish] [small] Empty world list gives no direction to the invite field

- Profiles: desktop-1920, desktop-1366 (player-b)
- Observed: A new invitee sees "No worlds yet." in dim grey and nothing pointing to the invite field below.
- Evidence: media/before/player-join/desktop-1920/player-b/05-open-invite-entry.png (step 05)
- Fix: "No worlds yet. Paste the invite code from your GM below to join one."
- Status: open

#### player-join-17 [Polish] [small] Login and worlds screens use unrelated column geometry

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Login is a centred card pinned near the top (64 px from the top on a 1080 px viewport) while the worlds list is a frameless left-aligned column; the wordmark appears on login only and about two thirds of the screen is empty.
- Evidence: media/before/player-join/desktop-1920/player-a/01-open-app.png (step 01)
- Fix: One container width and vertical start for both screens and the same wordmark.
- Status: open
- Same as gm-first-run-10

#### player-join-18 [Polish] [small] Small grey text and placeholders look low in contrast

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Labels (about 12-14 px), "(player)", placeholders, "No worlds yet." and the disabled Send button are mid-grey on dark. Ratios were not measured.
- Evidence: media/before/player-join/desktop-1920/player-a/01-open-app.png (step 01)
- Fix: Measure against 4.5:1 and lift the label and placeholder tokens; labels to 14 px.
- Status: open
- Same as gm-scene-prep-18

#### player-join-19 [Polish] [small] A small layout shift when the login screen first renders

- Profiles: desktop-1920, desktop-1366, android-tablet (Chromium only)
- Observed: layoutShift 0.033 / 0.046 on desktop and 0.0613 on android at step 1, below the 0.1 good threshold; there is no loading state before the form.
- Evidence: media/before/player-join/desktop-1920/player-a/01-open-app.png (step 01); run.json step 1 layoutShift
- Fix: Render the card at its final size from the first frame.
- Status: open
- Same as gm-session-table-22

#### player-join-20 [Polish] [small] Login fields get no initial focus

- Profiles: android-tablet
- Observed: No field has focus on arrival, so the user must tap before typing.
- Evidence: media/before/player-join/android-tablet/player-a/01-open-app.png (step 01)
- Fix: Focus the username field on load.
- Status: open

#### player-join-21 [Polish] [small] Unexplained red outline along the top and left of the map

- Profiles: android-tablet
- Observed: A thin red-pink line runs along the top and left edge of the map area; nothing says what it means. The desktop file notes red wall lines on the 1920 map only, from shared world state (see Harness issues).
- Evidence: media/before/player-join/android-tablet/player-b/07-join-world.png (step 07)
- Fix: If it marks focus or a state, use the focus colour and a label; otherwise remove.
- Status: open

## player-character: Open own actor sheet and find own token

### Strengths

- The Actors panel has a live-filter search with a clear button and visible focus ring; typing "Hero" narrowed the list at once (67/64 ms) (media/before/player-character/desktop-1920/player-a/08-search-own-actor.png).
- The Panels launcher lists every panel with icon and label, so Actors is findable (media/before/player-character/desktop-1920/player-a/06-open-launcher.png).
- Feedback is fast on all profiles: every step under 1 s, most under 0.5 s; layoutShift is 0 or below 0.1 on every step.
- Locate on scene brings tokens into view with the grid visible (media/before/player-character/ipad-portrait/player-a/12-find-own-token.png; media/before/player-character/android-tablet/player-a/12-find-own-token.png).
- The sheet opens as a floating window over the map without hiding chat or the list, has a 44 px close control, and closing restores the panels exactly (media/before/player-character/ipad-portrait/player-a/11-close-sheet.png).
- Select tool shows clear state (solid blue); a selected token gets a yellow ring and a Quick edit strip with an explanation appears (media/before/player-character/android-tablet/player-a/14-select-own-token.png).
- Actor rows are full-width 44 px tap targets with plain verbs "Open sheet" and "Locate on scene"; the search text persists after the sheet closes (media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png).
- Layout is stable from 1920 to 1366 with no horizontal overflow.

### Findings

#### player-character-01 [Blocker] [small] The actor sheet window clips its form and the body does not scroll

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player-a)
- Observed: The floating sheet window is about 520 px tall (about 420 x 520 on desktop) and ends mid-field at "Height (cells)"; the field below is half visible and nothing further is reachable. Step 10 "scroll-sheet" is recorded blocked on every profile with equal client and scroll heights (985 on desktop, 1006 on iPad, 989 on android), the step 9 and step 10 screenshots are identical, and the window shows no scrollbar, fade or resize handle. A direct measurement on Chromium confirmed that the panel offers no working scroll, so this is observed, not open. On android the window also runs past the 640 px viewport. iPad scroll behaviour is not counted separately.
- Evidence: media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09)
- Cause (inferred from source): ActorSheet.svelte:217 sets .sheet to height 100% with overflow auto, but a direct measurement found a body of about 1,000 px clipped by a window of about 520 px that never becomes a scroll container. The sheet source was not opened by the desktop reviewer.
- Fix: Make the sheet body the scroll container (overflow-y auto, header fixed), cap the window height to the visible area minus the status bar, show a scrollbar or bottom fade, and allow resizing.
- Status: open
- Same as gm-first-run-01, gm-scene-prep-01
- Note: Severity Blocker (ipad-portrait/landscape filed Blocker; desktop and android filed Major): the sheet is the destination of this flow and most of it is unreachable, and a direct measurement confirms no working scroll. Matches gm-first-run-01 and gm-scene-prep-01 which are also Blocker.

#### player-character-02 [Major] [small] The docked Actors panel clips its list and cannot scroll

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The panel opens in the lower half of the right dock below an empty Chat. At 1920 the list ends with a cut row; at 1366 only about two actors fit and the next row is cut; on android only the search box, "Mock Hero A", "Open sheet" and a half-cut "Locate on scene" fit; on iPad landscape "Open sheet" of the second and third rows is cut. A wheel changed no scrollTop at 1920 or 1366 (measured directly). Search is the only way past the clip.
- Evidence: media/before/player-character/desktop-1366/player-a/07-open-actor-browser.png (step 07)
- Cause (inferred from source): The dock group clips with overflow hidden and the panel content never becomes a scroll container (measured directly); the dock group wrapper is shared so a fix touches every docked panel without changing structure.
- Fix: Give the panel content min-height 0 and overflow-y auto so the list scrolls inside the dock, with a minimum visible list height.
- Status: open
- Same as gm-scene-prep-01, gm-session-combat-audio-05

#### player-character-03 [Major] [small] A player cannot tell which actor is theirs

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: Mock Hero A, Mock Hero B and Mock Foe appear as identical rows with identical Open sheet and Locate buttons: no "yours" badge, no sort-to-top, no "only mine" filter. The player finds their actor only by already knowing the name. The run hides this because the script types "Hero" and picks a row by script.
- Evidence: media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07)
- Cause (inferred from source): ActorsPanel.svelte lines 540-565 render name, Open sheet and Locate on scene with no ownership indicator for non-GM roles; app-placed tokens may carry no owner (inferred from source, not confirmed), so a badge could show nothing in this data (unverified for actors).
- Fix: Show "(you)" or a badge on owned actors, sort owned actors first, consider an "Only mine" toggle.
- Status: open

#### player-character-04 [Major] [small] The player's token cannot be told from the others after Locate on scene

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: After Locate the map shows two identical blue discs with no name label and no pulse or ring on the located one (Locate took 420/412 ms desktop, 660/582 ms ipad, 423 ms android). On desktop and android a tap then gives a yellow ring and an olive fill, which reads as another faction rather than "selected" and is easy to miss on the beige ground. On iPad the step 14 tap showed no visible selection on the map; the located token was not at the canvas centre there, so the script may have missed it (see Harness issues).
- Evidence: media/before/player-character/desktop-1920/player-a/12-find-own-token.png (step 12)
- Fix: Pulse or ring the located token when Locate lands, keep its fill unchanged when selected, and show the actor name on hover and select. Persistent name labels or ownership rings on all tokens would be a new visual convention (big) and are not proposed here.
- Status: open
- Note: Severity Major from desktop and ipad; android filed Minor. Sized small because the file's small option (a short highlight) fixes the observed gap; the persistent-label alternative named as big by the desktop file is left out.

#### player-character-05 [Major] [small] "Center on my token" is clipped, looks disabled and gives no reason

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The rail item that answers "find my token" renders as "Cente / on / my / token" over four lines in dim grey, like a disabled control, and stays grey after the token is located and selected. Nothing says why. The flow only works through the Actors panel. The script never uses this control.
- Evidence: media/before/player-character/android-tablet/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): en.ts line 537 defines "Center on my tokens" as a text label that does not fit the column; tokens placed through the app are inferred to get no owner field, so the "mine" lookup is empty (see player-character-BUG-01). The disabled state was not confirmed in source.
- Fix: Icon with tooltip or a widened button; when inactive show a reason such as "no token assigned to you".
- Status: open
- Same as gm-scene-prep-17
- Note: Severity Major from desktop and android; ipad filed Minor.

#### player-character-06 [Major] [small] Left tool rail clips its labels and runs off the bottom

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The 48 px rail breaks "Select / Move" over three lines and clips its edge letters, "Meas", "Cus" and "Send emote" are cut. At 1366 and on iPad landscape the rail is cut at the bottom with more emote buttons below the fold and no scroll cue; on android it continues past y 608 and the emotes are 32 px wide.
- Evidence: media/before/player-character/desktop-1366/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): Fixed narrow rail width with text labels (scene-tools toolbar, not opened).
- Fix: Icons with tooltips or a wider rail (about 64 px) with labels beneath, 44 px targets, and a scroll or two-column fallback on short viewports.
- Status: open
- Same as gm-first-run-03, gm-scene-prep-04
- Note: Severity Major from desktop; ipad and android filed Minor.

#### player-character-07 [Major] [small] The stage is blank with no loading or empty message until the player locates their token

- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: From entering the world (steps 05 to 11) the stage is solid black or an empty dark grid with one unlabelled cream dot and a red-pink edge along the top and left; the grid and tokens appear only after Locate at step 12. Nothing says no scene is shown, that it is loading, or that Locate will bring the map in. Enter-world took 610/640 ms on iPad and 382 ms on android.
- Evidence: media/before/player-character/ipad-portrait/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): Unverified: the camera may start off the scene or the scene may still be loading.
- Fix: Show a loading state or an empty-state message ("Nothing in view - tap Center on my token"); explain or remove the red edge and dot. If the default camera must change instead, that would be big and is not proposed.
- Status: open
- Same as gm-session-table-05, gm-scene-prep-08
- Note: Severity Major from ipad; android filed Minor.

#### player-character-08 [Major] [big] The sheet opens on token setup fields, not on anything character-like

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The first fields are Name, Display name, Faction, Shape, Width (cells), Height (cells). For a player looking for their character these are token set-up fields, and nothing character-like shows in the first 520 px. What lies below the fold is unverified.
- Evidence: media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09)
- Fix: Put player-relevant content first, or label sections ("Token settings"); rearrange across sheet modules.
- Status: proposed
- Note: Severity Major from ipad; desktop and android filed Minor. Sized big per ipad (reordering sheet content spans modules); android noted a labels-and-order part as small, which is the window-frame finding.

#### player-character-09 [Minor] [small] Each actor is three stacked full-width rows with look-alike buttons

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The name, "Open sheet" and "Locate on scene" are three same-styled full-width rows (44 px each, about 136 px per actor), so the name cannot be told from the actions, nothing ties the buttons to the actor above, and the action labels do not repeat the actor name. This cost is what makes the panel clip (see the Actors panel finding). "Locate on scene" is cut at the panel edge on android.
- Evidence: media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07)
- Cause (inferred from source): ActorsPanel.svelte lines 545-565 and 553/560 put three buttons in each li; .open-sheet and .locate-on-scene share one style (lines 776-787).
- Fix: Group each actor in one bordered card: name as heading, two compact buttons side by side, aria-labels that include the actor name.
- Status: open
- Note: Severity set to Minor, the middle of desktop Minor, ipad Polish and android Major, because the clipping cost is already carried by the Actors panel finding.

#### player-character-10 [Minor] [small] Selecting a token inserts a Quick edit block that pushes the actor list down

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Between steps 13 and 14 a "Quick edit" block appears above the list and moves the rows down by about 100 px (desktop) to about 150 px (iPad); at 1366 and on android the Open sheet and Locate buttons drop into the clipped region. run.json reports layoutShift 0, so it is visible only in screenshots.
- Evidence: media/before/player-character/desktop-1366/player-a/14-select-own-token.png (step 14)
- Fix: Put Quick edit below the list or in a reserved region so rows do not move under the pointer.
- Status: open

#### player-character-11 [Minor] [small] Search is the only way past the clipped list and it is not offered as the way

- Profiles: ipad-portrait, ipad-landscape
- Observed: The player must know to type in the field; there is no result count or "no more results" indicator.
- Evidence: media/before/player-character/ipad-portrait/player-a/07-open-actor-browser.png (step 07)
- Fix: Show a count ("2 of 3 actors") and make the list scroll.
- Status: open

#### player-character-12 [Minor] [small] Native selects look unthemed, short and in a different font

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: In the sheet "Faction" and "Shape" are default selects about 18 px tall next to 42 px inputs; in chat "Myself" and "Roll mode" are the same grey style, in a serif face on iPad. The chat input is about 68 px wide in iPad portrait and its placeholder wraps over two lines.
- Evidence: media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09)
- Fix: One input recipe (surface, border, radius, 44 px minimum height, inherited font) for selects as for text inputs; flexible width for the chat input.
- Status: open
- Same as gm-first-run-08, gm-scene-prep-16
- Note: Severity Minor from android; desktop and ipad filed Polish.

#### player-character-13 [Minor] [small] A small "Keep selected after placing" checkbox appears in the player's Actors panel

- Profiles: ipad-portrait (also visible at the bottom of the desktop-1920 panel)
- Observed: A roughly 12 px checkbox for a placement setting a player probably cannot use sits at the foot of the panel; whether the label is tappable is unverified.
- Evidence: media/before/player-character/ipad-portrait/player-a/08-search-own-actor.png (step 08)
- Cause (inferred from source): actors.keepAfterPlace string exists (en.ts:283).
- Fix: Enlarge the target with its label; hiding it by role would be a behaviour change and is not proposed.
- Status: open

#### player-character-14 [Minor] [small] The estimated keyboard covers the actor search field on tablets

- Profiles: ipad-landscape, android-tablet
- Observed: run.json step 8 keyboard.covered is true: iPad landscape fieldBottom 578.5 vs keyboardTop 483.7; android fieldBottom 481.5 vs keyboardTop 371.2. The keyboard is an estimate, not a real one. On iPad portrait the field is clear (758.5 vs 835.8). The Actors panel docked low in the right column is the likely cause.
- Evidence: media/before/player-character/ipad-landscape/player-a/08-search-own-actor-keyboard.png (step 08)
- Fix: Scroll or lift the focused search field above the keyboard; confirm on a real device.
- Status: open
- Same as gm-first-run-09
- Note: Severity Minor (ipad) rather than android's Major, because both are estimates; size small (scroll into view) rather than android's big (re-dock Actors), since scroll-into-view fixes the observed overlap.

#### player-character-15 [Minor] [small] Locate on scene gives no pressed state or arrival marker

- Profiles: ipad-portrait, ipad-landscape
- Observed: feedbackMs 660 (portrait) and 582 (landscape), the slowest step; below 1 s so no progress bar is required, but the button shows no pressed state and the located token gets no highlight. Enter-world (610/640 ms) is similar with no loading state.
- Evidence: media/before/player-character/ipad-portrait/player-a/12-find-own-token.png (step 12)
- Fix: Add a pressed state and a short pulse on arrival.
- Status: open

#### player-character-16 [Minor] [small] The sheet window frame has an empty title strip, a repeated name and the close control inside the content

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: An empty 22 px title strip sits above a tab labelled "Sheet" (with an unlabelled "1" and chevron or menu button), then the actor name as a heading, so the name appears up to three times; the close button is inside the content, not on the frame. On iPad the window sits over both chat and the Actors list the player came from.
- Evidence: media/before/player-character/desktop-1920/player-a/09-open-own-sheet.png (step 09)
- Fix: Use the actor name as the tab title, put the close in the frame, remove the empty strip.
- Status: open
- Note: Severity Minor from desktop and android; ipad filed Polish.

#### player-character-17 [Minor] [big] The default dock gives an empty Chat the upper half and squeezes the Actors panel

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: An empty chat takes the full upper half of the right dock (about 500 px at 1920, 345 px at 1366) and Actors gets the remainder, which is why its list clips.
- Evidence: media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07)
- Fix: Change the default panel arrangement so the working panel gets the larger share.
- Status: proposed
- Same as gm-first-run-04, gm-scene-prep-03, gm-session-table-03
- Note: Severity Minor from ipad; desktop filed Polish.

#### player-character-18 [Minor] [big] There is no direct "My character" route; the sheet is reached only through the Actors list

- Profiles: desktop-1920, desktop-1366
- Observed: The Panels menu lists Chat, Actors, Combat, Factions, Notes, Tables, FX, Conditions, Audio, Settings, with no Sheet or Character entry. Actors is not open on entering (only Chat). The player needs Panels, Actors, search, Open sheet (4 steps), then 3 more to select the token. Nothing on the map or status bar says which character is theirs.
- Evidence: media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06)
- Fix: Add a "My character" button, or open the sheet by double-clicking the player's own token.
- Status: proposed

#### player-character-19 [Polish] [small] Quick edit condition buttons are emoji-only

- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: Nine emoji buttons under "Toggle a condition on the selected token(s)." have no visible text and several (snail, lightning bolt, ghost) are ambiguous; tooltips were not seen.
- Evidence: media/before/player-character/desktop-1920/player-a/14-select-own-token.png (step 14)
- Fix: Visible tooltips, accessible names and a clear active state.
- Status: open

#### player-character-20 [Polish] [small] FX and Conditions share one sparkle icon in the Panels menu

- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: Both rows use the same sparkle icon.
- Evidence: media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06)
- Fix: Give each a distinct icon.
- Status: open

#### player-character-21 [Polish] [small] The top bar shows the raw world id and the presence chips all read "U"

- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: The header reads "world <uuid>" while the worlds list named it "Synthetic Test World"; the three presence chips are indistinguishable.
- Evidence: media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05)
- Fix: Show the world name (id as tooltip) and distinct names or initials on chips.
- Status: open
- Same as gm-first-run-06, gm-session-table-12 (see also player-join-03 and player-join-12)

#### player-character-22 [Polish] [small] An empty chat has no empty-state text and a monospace placeholder

- Profiles: desktop-1920, desktop-1366
- Observed: The empty chat shows no "no messages yet" hint, and the placeholder "Message #General" is small monospace unlike other text.
- Evidence: media/before/player-character/desktop-1920/player-a/05-enter-world.png (step 05)
- Fix: Add an empty-state line and use the UI font for the placeholder.
- Status: open
- Same as gm-session-table-05

#### player-character-23 [Polish] [small] Actor order differs between runs and between filter states

- Profiles: desktop-1920
- Observed: At 1920 the unfiltered list starts with Mock Hero B then A; at 1366 it starts with A; after filtering at 1920 the order flips to A then B.
- Evidence: media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07)
- Fix: Sort by name by default.
- Status: open

#### player-character-24 [Polish] [small] Login and worlds screens are top-heavy and the world row looks inert

- Profiles: desktop-1920, android-tablet
- Observed: The login card sits at the top with about 650 px empty below; on "Your worlds" the world row has no button styling or chevron while Create world and Join are filled blue; the login is a centred card but the worlds page a left column; placeholders look faint (not measured).
- Evidence: media/before/player-character/desktop-1920/player-a/04-log-in.png (step 04)
- Fix: One container recipe and a vertical offset; an enter signifier on the world row; secondary style for Create and Join.
- Status: open
- Same as gm-first-run-10 (see also player-join-07, player-join-08, player-join-17)

#### player-character-25 [Polish] [small] The right dock jumps up about 48 px while the sheet opens

- Profiles: android-tablet
- Observed: At step 8 the chat tab is at y 60 and the Actors tab at y 344; at step 9 the chat tab is gone and the Actors tab is at y 296; at step 11 everything is back. CLS stays 0.
- Evidence: media/before/player-character/android-tablet/player-a/09-open-own-sheet.png (step 09)
- Cause (inferred from source): Likely focus moving into the sheet scrolls the clipped dock (not verified).
- Fix: Open the sheet with focus preventScroll and keep the dock still.
- Status: open

## player-play: Move a token, roll, take a combat turn and read a presented note

### Strengths

- Feedback is fast where controls work: every ok step is under 0.5 s on desktop and android (send-roll 59 ms desktop, 44 ms at 1366; present-briefing 136/103 ms), and the roll arrives in chat in one step (media/before/player-play/desktop-1920/player-a/15-send-roll.png).
- The roll card reads well: formula in monospace, large bold total, the individual die below, author and time above (media/before/player-play/desktop-1366/player-a/15-send-roll.png).
- Own-token selection is a clear state change (olive fill and yellow ring on desktop and android, blue to green on android); the Select / Move tool turns solid blue (media/before/player-play/desktop-1920/player-a/07-select-own-token.png).
- The presented note announces itself with a toast naming it ("The GM is presenting: Mock Briefing") and opens without the player asking; the close button is a clear 44 px "x" (media/before/player-play/desktop-1920/player-a/16-read-presented-note.png).
- The composer shows a strong focus ring and the Send button is visibly disabled when empty (media/before/player-play/desktop-1920/player-a/14-type-roll.png).
- The combat tracker has a real empty state with one full-width call to action, "Create combat" (media/before/player-play/desktop-1920/gm/07-open-combat-tracker.png).
- The GM present dialog offers default access, per-user access and one clear primary "Present to players" button (media/before/player-play/desktop-1366/gm/21-open-briefing.png).
- A refused move is not silent: the player gets a toast (wording is a finding). The launcher shows only the panels the role needs, with icon plus label (media/before/player-play/android-tablet/player-a/09-open-launcher.png, android-tablet).
- GM token selection on iPad has a strong state: olive ring, name label and the "Add selected tokens" count changing (media/before/player-play/ipad-portrait/gm/12-select-hero-b.png, ipad-portrait).

### Findings

#### player-play-01 [Blocker] [small] The docked Actors panel clips and does not scroll, so the player's own "Open sheet" is unreachable

- Profiles: ipad-portrait, ipad-landscape, android-tablet (Blocker); desktop-1920, desktop-1366 (list clipped, sheet opened by script)
- Observed: Actors opens in the lower half of the dock. On android only the heading, "Quick edit" condition icons and a search field cut at the bottom edge are visible; on iPad the list shows "Mock Hero B / Open sheet / Locate on scene / Mock Foe ..." cut mid-row, and the player's own actor is not visible in either iPad profile. The scripted tap on button.open-sheet was recorded offscreen and the roll-from-sheet steps (12-13) were skipped. The step 10 and 11 iPad screenshots are identical. On desktop the list ends with a partly visible row and has no scrollbar. The walk script scrolls inside a scrollable ancestor when one exists, so an offscreen block means the panel offered no working scroll: observed, not open.
- Evidence: media/before/player-play/android-tablet/player-a/10-open-actor-browser.png (step 10, android-tablet); video.webm @ 0:18
- Cause (inferred from source): The dock group clips with overflow hidden and the panel content never becomes a scroll container (measured directly; source not read by the reviewers).
- Fix: Make each docked panel body a scroll container with a minimum height; list the player's own actor first or add a pinned "Open my sheet" row.
- Status: open
- Same as gm-scene-prep-01 (also player-character-02)
- Note: Severity Blocker from ipad and android; desktop reviewer listed the clipped list as Minor and filed the sheet clip as Blocker (next finding). Size small as the files say, with the caveat that the dock group wrapper is shared.

#### player-play-02 [Blocker] [small] The floating actor sheet clips its body and does not scroll, so roll-from-sheet cannot be reached

- Profiles: desktop-1920, desktop-1366
- Observed: The sheet window (about 520 px tall) shows Name, Display name, Faction, Shape and Width, and the Height field is cut at the bottom edge; no scrollbar or affordance. The scripted tap on the roll button was recorded "offscreen: button.svelte-cbc1b3 is outside the visible area". No roll control is visible in the visible part (what lies below is unverified); the player falls back to typing /roll in chat. iPad and android never reached the sheet in this flow (see the finding above); the same clip is measured on those profiles in player-character.
- Evidence: media/before/player-play/desktop-1920/player-a/11-open-own-sheet.png (step 11); also media/before/player-play/desktop-1920/player-a/12-roll-from-sheet.png (step 12, blocked); video.webm @ 00:18
- Cause (inferred from source): Measured directly: the body of about 1,000 px is not a scroll container inside the window of about 520 px.
- Fix: Make the sheet body overflow:auto with a bounded height, or size the window to content up to the viewport; put roll controls at the top of the sheet.
- Status: open
- Same as player-character-01, gm-scene-prep-01

#### player-play-03 [Major] [small] The chat composer drifts down the panel as messages arrive and is clipped by the neighbouring panel

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player and GM)
- Observed: Before any message the composer sits directly under the tabs (y 136-180 at 1920, about y 159 on iPad portrait); after the roll it sits at y 322-366 (about 185 px lower on iPad) under the card and its Edit/Delete buttons, and keeps moving as messages accumulate. With a roll card and the Combat panel docked below, the GM composer shows only as a 10 px sliver (desktop-1366 gm, desktop-1920 gm after Notes opens, android gm) and on iPad landscape step 17 the Edit/Delete buttons are cut in half and the composer is gone. The chat tab header also scrolls off the top. layoutShift reads 0, so the move is only visible in screenshots.
- Evidence: media/before/player-play/desktop-1366/gm/10-select-hero-a.png (step 10)
- Cause (inferred from source): Measured directly: chat pushes its tab header and composer off the top after messages arrive; the message list sits above the composer in normal flow (not confirmed in Composer.svelte).
- Fix: Scrolling message log with the composer pinned at the panel bottom and follow-the-bottom behaviour.
- Status: open
- Same as gm-session-table-01
- Note: Severity Major from ipad, android and desktop O7; desktop O6 filed Minor. Size small (desktop O6 and android; matches gm-session-table-01); ipad and desktop O7 called it big because of panel minimum heights, which is covered by the layout proposal.

#### player-play-04 [Major] [small] The chat message field collapses to a sliver between the selects and buttons in portrait

- Profiles: ipad-portrait
- Observed: The composer row packs "Myself", "Roll mode", "@doc", "Send" and a message field about 68 px wide; the typed "/roll 1d20+2" and the placeholder wrap over two lines. As GM, with extra buttons, the field shrinks to "Me / ssa". In landscape the field is about 250 px and reads fine.
- Evidence: media/before/player-play/ipad-portrait/player-a/14-type-roll.png (step 14)
- Cause (inferred from source): Composer.svelte lines 534-548 give buttons and selects flex 0 0 auto (select max-width 8em) and the textarea flex 1 1 auto, so it takes only what is left.
- Fix: Wrap the selects and "@doc" onto a second row in narrow panels so the field gets the full panel width.
- Status: open
- Same as gm-session-table-02, player-join-02

#### player-play-05 [Major] [big] The default arrangement gives the stage about half the window, hides part of the map behind the docked panels and squeezes the panels into short slabs

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: At 1920 the stage is about 935 px wide with an empty chat on the right; on iPad only about 6 columns (portrait) or 11 (landscape) are visible, and on android about 485 px of 1024 shows roughly 7 columns by 8 rows, with the second token half hidden by the status bar and no pan, zoom or fit control. With Chat, Actors and Combat open together each panel gets about 130-250 px and is cut mid-content (iPad landscape step 17; GM chat card cut at "1d20"). The scripted taps on the foe cell (15,7) and the status-bar-covered cell were blocked; those are harness limits (the script does not pan the map), not findings. This finding is the separate small-stage observation.
- Evidence: media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05)
- Cause (inferred from source): Not read by the reviewers; the stage canvas is full width under the dock and the dock group clips (measured directly).
- Fix: Narrower default dock (about 30 percent) so the stage keeps most of the window, fit the scene on entry with a recentre control, and a tabbed or collapsed dock on tablets.
- Status: proposed
- Same as gm-first-run-04, gm-scene-prep-03, gm-session-table-03, gm-session-combat-audio-05 (see also player-join-15, player-character-17)
- Note: Severity Major and size big agree across the three files; merges desktop O3, ipad O5 and O7, android O5 (its fit-on-entry fix is small, kept inside this proposal).

#### player-play-06 [Major] [small] Left tool rail clips its labels and runs off the window with no scroll

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The 48-52 px rail cuts "Select / Move", "Meas", "Cus", "Send emot", and for the GM "Regio" and "Snap: cell cente"; "Center on my token" wraps over four lines in dim grey and looks disabled with no reason. At 1366 and on iPad landscape the rail is cut after the first emotes; at 1920 the GM rail runs off the bottom. Rail buttons on android are about 43 x 45 px.
- Evidence: media/before/player-play/desktop-1366/player-a/05-enter-world.png (step 05)
- Fix: Icon buttons with accessible names and tooltips, a wider or scrolling rail, a stated reason when a tool is disabled.
- Status: open
- Same as gm-first-run-03, gm-scene-prep-04 (see also player-character-06)
- Note: Severity Major from desktop; ipad and android filed Minor.

#### player-play-07 [Major] [small] Combat tracker rows read "Unnamed", no turn is named or highlighted and the player's own row is not marked

- Profiles: ipad-portrait, ipad-landscape (seen on screen); desktop and android only by direct measurement, not seen on screen
- Observed: Every combatant row reads "Unnamed". The header reads "Round 1 Current turn" with no name after it and no row is highlighted; after one Advance it reads "Round 2" with still no highlighted row. For the player the rows are full-width blue bars with the initiative number floating at the right, so they look like buttons. The desktop and android GM combat steps stopped before any combatant was added, so the rows were not reached there. The GM Advance step on iPad landscape was recorded no-feedback because the script waited for "Mock Hero A" (see Harness issues).
- Evidence: media/before/player-play/ipad-landscape/player-a/17-open-combat-tracker.png (step 17)
- Cause (inferred from source): CombatantRow.svelte:185 renders row.name ?? ctx.t("combatTracker.unnamed"); model.ts:24 says the name is null for a redacted or unnamed document; a turn highlight exists (class:turn={isTurn}, CombatantRow.svelte:178) but no turn was set.
- Fix: Show the token or actor name, show the current combatant in the header, give the player's own row a "You" tag, style rows as list items not blue buttons.
- Status: open
- Same as gm-session-combat-audio-02, gm-session-combat-audio-03

#### player-play-08 [Major] [small] "No route to that point." names no cause and offers no recovery

- Profiles: desktop-1920, desktop-1366, android-tablet (player)
- Observed: Dragging the own token produced only the toast "No route to that point." and the token stayed. The walls are visible but nothing marks the blocked target or says whether the cause is a wall, the movement budget, range or permission. run.json records no feedback within 15000 ms for the step although the toast appears. iPad skipped the drag (touch-drag unavailable on WebKit).
- Evidence: media/before/player-play/desktop-1920/player-a/08-drag-own-token.png (step 08); video.webm @ 00:03
- Fix: Name the cause ("A wall blocks that route", "Out of movement range", "You cannot move this token"), flash the target cell and show a ghost path before drop.
- Status: open

#### player-play-09 [Major] [small] A presented note opens as an editor-style window titled "Sheet"

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player)
- Observed: The window tab says "Sheet"; the title appears up to three times (heading "Mock Briefing", a field labelled "Note", a fieldset also labelled "Note"), the body sits in a bordered box and a "Sort order 0" input (an author-side field) is shown to the player; the lower third is empty and on android the window runs past the viewport.
- Evidence: media/before/player-play/desktop-1920/player-a/16-read-presented-note.png (step 16); video.webm @ 00:23
- Cause (inferred from source): NoteSheet.svelte:319 renders an h2 with the name, :367-368 a fieldset with legend sheetNote.title, :392-393 the sort input; fields are gated by canEditSource/canEditKind (lines 133-134, 349, 376), so the player view is the same component.
- Fix: Window title = note title; body as readable text; hide Sort order and the duplicate title for readers; fit the window to the viewport with a scrolling body. A dedicated read-only reader component is optional and not proposed.
- Status: open
- Note: Severity Major from desktop; ipad and android filed Minor. Size small, not desktop's big: ipad and android name a field-hiding text fix, and the reader component is left out as optional.

#### player-play-10 [Minor] [small] Presenting a note gives the GM no confirmation and changes Default access silently

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (gm)
- Observed: After "Present to players" the button only lightens; nothing says who received the note. Default access reads "No access" before (1920) and "Can view" after, with the Per-user checkboxes still empty; at 1366 step 21 already reads "Can view". The only confirmation is the toast on the player's screen.
- Evidence: media/before/player-play/desktop-1920/gm/22-present-briefing.png (step 22); compare media/before/player-play/desktop-1920/gm/21-open-briefing.png
- Fix: Inline notice or toast "Presented to 2 players", and say that presenting grants view access.
- Status: open
- Note: Severity Minor (ipad, android) rather than desktop's Major: GM-side gap while the player is notified (strength seen in all profiles). See also BUG-03.

#### player-play-11 [Minor] [small] The GM combat tracker is crowded, run-together and clipped

- Profiles: desktop-1920, desktop-1366, android-tablet (gm)
- Observed: Status "Not started No turn" runs together; Pause, Advance, Sort and End are active before combat starts and no Begin control shows on android; "Delete" wraps onto its own row; the heading and rows sit flush at the panel edge; "Add selected tokens (0)" is disabled with no reason and cut at the bottom; the combatant list is below the fold on android.
- Evidence: media/before/player-play/desktop-1920/gm/08-create-combat.png (step 08)
- Fix: Panel padding, "Not started - no turn", disable or hide controls that cannot apply, a primary "Begin combat", rows grouped by purpose.
- Status: open
- Same as gm-session-combat-audio-07
- Note: Severity Minor from desktop and gm-session-combat-audio-07; android filed Major for the combat steps the player depends on.

#### player-play-12 [Minor] [small] The player's combat tracker shows GM controls

- Profiles: ipad-landscape
- Observed: The player's tracker shows "Notation [1d20]" and a "Roll all" button beside the round line; whether they work for a player was not tested.
- Evidence: media/before/player-play/ipad-landscape/player-a/17-open-combat-tracker.png (step 17)
- Cause (inferred from source): CombatTrackerPanel.svelte:41 has a role check (owner === selfId && role !== "gm") for part of the UI; not traced further.
- Fix: Hide or disable GM-only controls for players.
- Status: open

#### player-play-13 [Minor] [small] Toasts do not clear, stack and cover the top bar

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The "No route" toast from step 08 is still on screen at steps 10-17 on desktop (about 15 s) and about 19 s later on android; a second toast then stacks under it. Toasts cover the presence avatars and the settings wrench, and the presenting toast outlives the note on iPad. The toast close X on android is about 24 px.
- Evidence: media/before/player-play/desktop-1920/player-a/16-read-presented-note.png (step 16)
- Fix: Auto-dismiss errors after about 5-8 s and offset the stack below the top bar; add an "Open again" action to the presenting toast.
- Status: open
- Note: Severity Minor from desktop and android; ipad filed Polish.

#### player-play-14 [Minor] [small] Roll card shows an unlabelled die chip, an empty button and Edit/Delete in the same loud blue

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Under the total a bare chip ("19", "12", "9") has no label; the formula is small grey monospace; the GM sees an empty dark button between "Remove this die" and "Replace this die's face". Edit and Delete sit about 4 px apart in saturated blue, with nothing distinguishing the destructive one; the timestamp has no date. Whether Delete confirms or undoes was not exercised.
- Evidence: media/before/player-play/desktop-1920/player-a/15-send-roll.png (step 15)
- Fix: Label the die result, remove or label the empty control, secondary or overflow styling for message actions, danger style and spacing for Delete.
- Status: open
- Same as gm-session-combat-audio-08, gm-session-table-07

#### player-play-15 [Minor] [small] Chat tabs and controls share one blue, the selects are unlabelled and use a different font

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: "All", "General" and "GM" are all filled blue with only a bolder "All" for the active tab; the same blue marks "@doc", Send, Edit, Delete and tool state. "Myself" and "Roll mode" give no label for what they set and render in a serif default at about 11-12 px; the placeholder "Message #General" is dim monospace.
- Evidence: media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05)
- Fix: Active tab filled and inactive muted, filled blue reserved for the primary action, labels for the selects, inherited app font.
- Status: open
- Same as gm-first-run-13, gm-first-run-08
- Note: Severity Minor from desktop and android; ipad filed Polish.

#### player-play-16 [Minor] [small] The stage is empty and unlabelled when the world is entered

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: Right after enter-world (320-500 ms desktop, 755-1172 ms iPad) the stage is a dark grid with one small dot or a black rectangle, no map or tokens, no spinner or "Loading scene" text; the map appears later.
- Evidence: media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05)
- Fix: A "Loading scene" placeholder or skeleton until the scene art is ready.
- Status: open
- Same as gm-session-table-05, gm-scene-prep-08

#### player-play-17 [Minor] [small] Selecting a token takes 0.4 to 1.6 s and shows no pressed state

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player)
- Observed: select-own-token feedbackMs 425/437 (desktop), 483 (android), 1420-1604 net on iPad (floors 73-109). On iPad step 7 both tokens still look identical, with no ring or label; the GM's selection on iPad showed the olive ring and name (1270-1334 ms).
- Evidence: media/before/player-play/ipad-portrait/player-a/07-select-own-token.png (step 07)
- Fix: Show the selection ring at touch-down; a progress cue if the wait can pass 1 s.
- Status: open
- Note: Severity Minor, below ipad's Major: only the emulated iPad run passed 1 s and emulation overhead cannot be ruled out; desktop and android are under 0.5 s.

#### player-play-18 [Minor] [small] Launcher, panel and note taps take 0.4 to 0.9 s with no pressed state

- Profiles: ipad-portrait, ipad-landscape
- Observed: Launcher, panel and note taps need 429-858 ms (floors 8-109 ms) and closing a note 685/934 ms; below 1 s but well above 0.1 s, with no visible pressed state. Emulation overhead is a possible cause (unverified).
- Evidence: media/before/player-play/ipad-portrait/player-a/09-open-launcher.png (step 09)
- Fix: Add a pressed state on the controls.
- Status: open
- Same as gm-scene-prep-09

#### player-play-19 [Minor] [small] Each actor is three same-weight rows, and the player also sees the foe

- Profiles: desktop-1920, desktop-1366
- Observed: "Mock Hero A", "Open sheet" and "Locate on scene" each fill a full-width row of equal weight, then "Mock Foe", "Open sheet"; nothing groups the actions with their actor. The list is clipped at the panel bottom. The player sees "Mock Foe" in the list; whether that is intended could not be determined (open question).
- Evidence: media/before/player-play/desktop-1920/player-a/10-open-actor-browser.png (step 10)
- Fix: One card per actor with the name and two compact action buttons on the right.
- Status: open
- Same as player-character-09

#### player-play-20 [Minor] [small] Actor sheet controls differ in height and style, and the window title says only "Sheet"

- Profiles: desktop-1920, desktop-1366
- Observed: Text inputs are about 40 px tall and filled; the Faction and Shape selects are about 18 px tall with the browser default look; labels sit tight to fields; a blank 22 px bar sits above the "Sheet" tab, which reads "Sheet" for actors and notes alike.
- Evidence: media/before/player-play/desktop-1920/player-a/11-open-own-sheet.png (step 11)
- Fix: One control height and input recipe for selects; show the document name in the window title.
- Status: open
- Same as player-character-12, player-character-16

#### player-play-21 [Minor] [big] A player must choose the Select / Move tool first, with no hint, before a token can be moved

- Profiles: android-tablet (player)
- Observed: After entering the world no tool is active; the player taps Select / Move (step 6), then the token (step 7), then drags (step 8): three steps for one move, with no tap-to-move alternative visible.
- Evidence: media/before/player-play/android-tablet/player-a/06-choose-select-tool.png (step 06, android-tablet)
- Fix: Default players to Select / Move.
- Status: proposed
- Note: Sized big because the suggested change alters default tool behaviour; the android file allows small if only a hint is added.

#### player-play-22 [Minor] [small] Touch targets and text on tablets are small

- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: GM checkboxes ("Ghost other levels", "Also pause audio", "Hide Group") are about 12-16 px; launcher rows about 36 px; android toast close about 24 px, status-bar "Enable audio" about 20 px, login inputs 38 px, selects at about 12 px text; rail buttons about 43 x 45 px. Primary buttons and tabs are 44 px or more.
- Evidence: media/before/player-play/android-tablet/player-a/09-open-launcher.png (step 09, android-tablet)
- Fix: 44 px minimum rows and checkbox hit areas, 16 px input text.
- Status: open
- Same as gm-first-run-15

#### player-play-23 [Minor] [small] Notes panel rows put Delete beside the note name and its fields clip

- Profiles: desktop-1920, desktop-1366 (gm)
- Observed: "Mock Briefing", "Delete" and "Move to" are equal-weight buttons in one row with no visible confirmation; at 1366 the "Note name / Create" row is cut off at the window bottom with no scrolling.
- Evidence: media/before/player-play/desktop-1366/gm/20-open-notes.png (step 20)
- Fix: Delete and Move in a row menu, confirm or offer undo on delete.
- Status: open

#### player-play-24 [Polish] [small] The top bar shows the raw world id and identical "U" avatars, and the world row does not look clickable

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The bar reads "world <uuid>" (cut with an ellipsis for the GM on iPad) instead of "Synthetic Test World"; three presence avatars all show "U"; on iPad portrait the GM's "Pause game" wraps and "Also pause audio" overlaps the avatars; on the world list the row is styled like a text field with no arrow.
- Evidence: media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05)
- Fix: Show the world name, names or initials with a tooltip on avatars, an icon-only pause on narrow widths, a button style on the world row.
- Status: open
- Same as gm-first-run-06, gm-session-table-12 (see also player-join-03, player-join-12)

#### player-play-25 [Polish] [small] A small layout shift when the login screen and the presented note appear

- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: layoutShift 0.033/0.046 at open-app on desktop, 0.061 on android and 0.048 when the note arrives on android (desktop 0.008/0.022); all below the 0.1 good threshold.
- Evidence: run.json steps 1 and 16 (player-a, android-tablet); media/before/player-play/desktop-1920/player-a/01-open-app.png (step 01)
- Fix: Reserve space for the login card and the presented-note window.
- Status: open
- Same as gm-session-table-22

## Functional bugs

### player-character-BUG-01: "Center on my token" stays greyed although the player has a token (inferred cause)

- Profiles: android-tablet (greyed also on desktop and ipad)
- Observed: The button is greyed at steps 5, 13 and 14 although the player's token exists and is located and selected.
- Evidence: media/before/player-character/android-tablet/player-a/14-select-own-token.png (step 14)
- Cause (inferred from source): Inferred from source: tokens placed through the app carry no owner, so the "mine" lookup is empty. A grep of the stage source for the disabled state found nothing; unconfirmed.
- Steps to reproduce: 1. Log in as a player and enter the world. 2. Look at the left tool rail: "Center on my token" is grey. 3. Open Actors, press Locate on scene, choose Select, tap the token. 4. The button stays grey.

### player-play-BUG-01: A black hexagon (the 3D dice overlay) stays on the stage after a roll, darkens it and blocks taps (suspected)

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (player and gm)
- Observed: After the player rolls, a solid black hexagon with no faces or numerals covers the centre of the stage (150-230 px on iPad, hiding the player's token); the whole stage goes near black on desktop and stays through the note and its close. For the GM it persists through the combat steps and covered the cells the script tapped: GM step 10 was blocked by button.dice3d-dismiss on desktop, iPad portrait and android, and every dependent step (add tokens, roll initiative, begin combat, advance) was skipped, so no player reached a combat turn. No visible dismiss control appears in any screenshot. It may be a software-WebGL artefact of the emulated or headless runs (unverified); desktop is real Chromium. Evidence on the three device families: media/before/player-play/desktop-1920/player-a/15-send-roll.png and media/before/player-play/desktop-1920/gm/10-select-hero-a.png (desktop); media/before/player-play/ipad-portrait/player-a/15-send-roll.png and media/before/player-play/ipad-portrait/gm/10-select-hero-a.png (ipad-portrait); media/before/player-play/android-tablet/gm/10-select-hero-a.png and media/before/player-play/android-tablet/gm/09-choose-select-tool.png (android-tablet).
- Evidence: media/before/player-play/desktop-1920/gm/10-select-hero-a.png (step 10, blocked by button.dice3d-dismiss)
- Steps to reproduce: 1. Log in as the player and as the GM in the same world. 2. As the player send /roll 1d20+2. 3. Look at the stage on both screens: the black hexagon covers the centre. 4. As the GM choose Select and tap a token under it; the tap lands on button.dice3d-dismiss and nothing is selected.
- Note: Severity Major, not the Blocker the desktop file gave: the covering element is the overlay's own dismiss button, so a human tap would dismiss it; the defect is that nothing visible says so and it does not fade. Same as gm-session-combat-audio-BUG-01 (hexagon after Roll all).

### player-play-BUG-02: Tokens and combatants placed through the app carry no owner, so end-my-turn, "See as" and "Center on my token" cannot work (inferred, not seen on screen)

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Not seen on screen: the GM's begin-combat never completed, so see-my-turn and end-my-turn were not run on any profile (run.json notes). Inferred from source: tokens and combatants placed through the UI have no owner; the "See as" list offers token-level owners, so a GM cannot pick a player's view (a product finding, not a harness issue). The player-character flow shows the related greyed "Center on my token".
- Evidence: run.json notes in desktop-1920/player-a and desktop-1366/player-a; media/before/player-play/desktop-1920/gm/10-select-hero-a.png (step 10) shows the blocked setup
- Steps to reproduce: 1. GM places tokens with the place tool. 2. GM creates a combat and adds the tokens. 3. Begin combat. 4. As the player look for the turn indicator and end-my-turn control; as GM open "See as" and look for the player.
- Note: Severity Major: the turn flow is unreachable. Same as gm-session-table-04 and player-character-BUG-01.

### player-play-BUG-03: Present to players changes the note's Default access (suspected)

- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet (gm)
- Observed: Default access reads "No access" before pressing "Present to players" and "Can view" after (desktop-1920 steps 21 and 22; iPad and android likewise). Possibly intended; no message says so.
- Evidence: media/before/player-play/desktop-1920/gm/22-present-briefing.png (step 22); compare media/before/player-play/desktop-1920/gm/21-open-briefing.png
- Steps to reproduce: 1. As GM open the note, leave Default access at No access. 2. Press Present to players. 3. Re-read the Default access field.
- Note: Severity Minor; see the confirmation finding.

### player-play-BUG-04: The tracker status "Current turn" ends without a name and no row is highlighted (suspected)

- Profiles: ipad-portrait, ipad-landscape
- Observed: The header reads "Round 1 Current turn" and then nothing; after Advance it reads "Round 2" with no highlighted row. The turn highlight exists in source but no turn was set.
- Evidence: media/before/player-play/ipad-landscape/player-a/17-open-combat-tracker.png (step 17); media/before/player-play/ipad-landscape/gm/17-begin-combat.png and media/before/player-play/ipad-landscape/gm/18-advance-to-hero-a.png (steps 17, 18)
- Steps to reproduce: 1. GM creates a combat, adds tokens, rolls initiative, begins combat. 2. Read the header and rows. 3. Advance once and read again.
- Note: Severity Major. Same as gm-session-combat-audio-BUG-02. The combatant names are covered by the "Unnamed" finding.

### player-play-BUG-05: Dragging the player's own selected token returns "No route to that point." (candidate, unconfirmed)

- Profiles: desktop-1920, desktop-1366, android-tablet (player)
- Observed: The token stayed where it was and the toast appeared. The script's drag target may have been an unroutable cell (walls are visible), so this is not confirmed; the theory that missing token ownership causes it is unverified.
- Evidence: media/before/player-play/desktop-1920/player-a/08-drag-own-token.png (step 08)
- Steps to reproduce: 1. Log in as the player, enter the world, choose Select / Move. 2. Tap the own token. 3. Drag it to another cell. 4. Read the toast.
- Note: Severity Major as android filed it; desktop treated it as a message problem plus a harness issue. See the "No route" finding.

player-join: no functional bug was seen in any of its three observation files (WorldSelect.svelte redeem() has no try/catch per the android file; not reproduced).

## Proposals

<a id="p-player-join-15"></a>

### P-player-join-15: Default panel arrangement gives half the width to an empty chat and leaves the map small

- Problem: On arrival a player sees a half-width empty chat and a small map, so the thing they came to play is the smaller area.
- Screenshots: media/before/player-join/desktop-1920/player-a/05-enter-world.png (step 05); also media/before/player-join/android-tablet/player-b/07-join-world.png
- Proposed change: Default dock split of about 70% stage and 30% chat, composer pinned to the bottom of chat, on desktop and tablet widths.

```
Before: [rail][ map 50% | chat 50% (composer at top) ]
After:  [rail][ map ~70%          | chat ~30% ]
                                  [ messages ]
                                  [ composer ]
```
- What it affects: Default panel layout for every role; saved layouts should stay as the user left them. Shares the layout setting with the GM flows.
- Recommendation: Adopt; set one default for all roles and tune per width class.

<a id="p-player-character-08"></a>

### P-player-character-08: The sheet opens on token setup fields, not on anything character-like

- Problem: A player opens "their sheet" and sees token set-up fields (faction, shape, width, height) before anything about the character.
- Screenshots: media/before/player-character/ipad-portrait/player-a/09-open-own-sheet.png (step 09)
- Proposed change: Reorder the sheet so player-facing content comes first and token set-up moves into a collapsed or later "Token settings" section.

```
Before: [Sheet] Name | Display name | Faction | Shape | Width | Height | ...
After:  [Mock Hero A]
        Character content (first)
        > Token settings (Faction, Shape, Width, Height)
```
- What it affects: Actor sheet layout for all roles; GM editing flows; any system sheet extension that adds sections.
- Recommendation: Adopt after the owner confirms which fields a player should edit (open question 2).

<a id="p-player-character-17"></a>

### P-player-character-17: The default dock gives an empty Chat the upper half and squeezes the Actors panel

- Problem: Chat is empty on arrival yet takes half of the right dock, so the Actors panel a player needs is squeezed and clips.
- Screenshots: media/before/player-character/desktop-1920/player-a/07-open-actor-browser.png (step 07)
- Proposed change: Open only the panels the flow needs and give the active panel the larger share; chat collapses to its composer and latest messages when empty.

```
Before: dock = [ Chat (50%, empty) ]
               [ Actors (50%, clipped) ]
After:  dock = [ Actors (about 70%) ]
               [ Chat (about 30%) ]
```
- What it affects: Default dock layout for all roles and widths; saved user layouts stay as they are.
- Recommendation: Adopt together with the layout proposal in player-join (player-join-15).

<a id="p-player-character-18"></a>

### P-player-character-18: There is no direct "My character" route; the sheet is reached only through the Actors list

- Problem: Reaching the player's own sheet and token takes 4 steps through a general-purpose Actors list.
- Screenshots: media/before/player-character/desktop-1920/player-a/06-open-launcher.png (step 06)
- Proposed change: Add a "My character" entry in the top bar or Panels menu that opens the sheet and centres the token in one step; double-click on the player's own token also opens the sheet.

```
Top bar: [Panels v] [My character] ...
Click "My character" -> sheet opens + camera centres on own token
```
- What it affects: Top bar or Panels menu, ownership lookup (depends on the owner field), onboarding tour copy.
- Recommendation: Adopt once ownership of actors and tokens is reliably set (see player-character-BUG-01).

<a id="p-player-play-05"></a>

### P-player-play-05: The default arrangement gives the stage about half the window, hides part of the map behind the docked panels and squeezes the panels into short slabs

- Problem: The player and GM see about half a stage; panels beside it are short, clipped and mostly empty (chat).
- Screenshots: media/before/player-play/desktop-1920/player-a/05-enter-world.png (step 05)
- Proposed change: Default dock of about 30 percent width, scene fitted to the visible stage on entry, and on tablets a tabbed dock showing one panel at a time.

```
Before: [rail][ stage 50% (cut by dock) | Chat (empty) | Actors/Combat slivers ]
After:  [rail][ stage ~70%, scene fitted     | tabs: Chat | Actors | Combat ]
                                              [ active panel, scrolls ]
```
- What it affects: Default panel layout for all roles, tablet layout, scene fit on entry; saved layouts stay as the user left them.
- Recommendation: Adopt as one layout change shared with the GM and player-join proposals.

<a id="p-player-play-21"></a>

### P-player-play-21: A player must choose the Select / Move tool first, with no hint, before a token can be moved

- Problem: A player has to switch to Select / Move before anything can be moved, a step the GM-oriented tool rail does not explain.
- Screenshots: media/before/player-play/android-tablet/player-a/06-choose-select-tool.png (step 06, android-tablet)
- Proposed change: Open the world with Select / Move active for players; the rail keeps the other tools one tap away.

```
Before: enter world -> tap Select/Move -> tap token -> drag
After:  enter world (Select/Move already on) -> tap token -> drag
```
- What it affects: Default tool per role, the guided tour copy, any keybinding that assumes no active tool.
- Recommendation: Adopt for the player role; keep the GM default as is.

## Harness issues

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

## Open questions for the owner

- Should a player see other players' actors and the foe in the Actors panel, with Open sheet buttons? Permission or intended visibility could not be told from the screenshots.
- Which sheet fields should a player edit (Faction, Shape, Width, Height)? What lies below the clipped part of the sheet is unverified.
- Was the black dice hexagon a headless or software-WebGL artefact? A real device run would say.

## Decisions

- Merged equal problems across profiles into one finding per flow; the same problem in two flows is listed in both with a cross-reference.
- Highest filed severity kept on disagreement unless a Note line says otherwise.
- Unnamed combatants kept as a finding, owner-less tokens as a bug, following gm.md.
- The dice overlay was filed once as a suspected bug (player-play-BUG-01); no separate persistence finding.
- Blocked foe and out-of-stage cell steps are harness limits (the script does not pan the map); the small stage is its own finding with a proposal.
