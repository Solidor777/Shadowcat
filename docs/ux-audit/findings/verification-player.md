<!-- This file replaces the stale verification-player.md from the discarded run. The write guard refused an overwrite of the existing file, so the result is written here. An implementer must move or rename this file over verification-player.md. -->

# Player-flow verification (player-join, player-character, player-play)

Scope: for the 77 player-flow findings (ids starting player-join, player-character, player-play) in docs/ux-audit/ux-audit.md: decide status (fixed, approved, declined, open) from a decision-log or ledger line; for each fixed finding compare the before screenshot (docs/ux-audit/screenshots/<id>-before.webp) with the after screenshot at the same flow, profile, role and step name; compare each after run.json with its before run.json. Read-only except this file.

Source files cited (short names): decision-log = C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/owner-decisions-log.md; progress = C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/progress.md; CLOSED_BUGS = docs/CLOSED_BUGS.md in this work tree. Numbers after the colon are line numbers I read. Before screenshots were read from this work tree; before run.json from the main checkout C:/Dev/Shadowcat/docs/ux-audit/media/before/. Each fixed finding was viewed at one flow, profile and role (the finding's own step), not at all five profiles.

Counts: status fixed 47, open 26, approved 3, declined 1 (77 total). Verdicts on the 47 fixed: confirmed 43, regressed 2 (player-join-06, player-play-22), not fixed 1 (player-play-13), no after evidence 1 (player-play-03).

Line format: id | status | source | verdict | after screenshot (path under the work tree) | one sentence.

## Findings
- player-join-01 | fixed | decision-log:32; progress:288,293 | confirmed | docs/ux-audit/media/after/player-join/desktop-1920/player-a/05-enter-world.png | Rail is a column of icon buttons with names; nothing clipped or running off at 1920 (after 05-enter-world).
- player-join-02 | fixed | decision-log:31; progress:255-256,480 | confirmed | docs/ux-audit/media/after/player-join/ipad-portrait/player-b/07-join-world.png | ipad-portrait after: message field is full width on its own row under the pickers (ux-player-b, Public, Link), Send beside it; selects are labelled by their value.
- player-join-03 | fixed | progress:278,283 | confirmed | docs/ux-audit/media/after/player-join/desktop-1920/player-a/05-enter-world.png | Top bar reads "Synthetic Test World" instead of the world id.
- player-join-04 | fixed | decision-log:38; progress:260,265,664 | confirmed | docs/ux-audit/media/after/player-join/desktop-1920/player-b/08-see-tour-offer.png | After the tour offer no longer sits on the tool rail (rail is short icons); it still overlaps the map bottom-left corner at 1920 and the Options panel on ipad-portrait, which hides no token.
- player-join-05 | open | no decision-log or ledger line found | - | none | No decision or ledger line addresses the second dismiss or the "Disable Tutorials" label.
- player-join-06 | fixed | progress:273-274 | regressed | docs/ux-audit/media/after/player-join/desktop-1920/player-b/06-type-invite-code.png | "Invite code" label is now visible above the field, but the field shrank to about 92 px at 1920 and shows only the tail of the code ("718d85fab9"), so the truncation is worse than before (invite entry 06-type-invite-code).
- player-join-07 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-08 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; world rows were rebuilt as cards (progress:319-336) but that entry does not name this finding.
- player-join-09 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-10 | fixed | decision-log:51; progress:253,757,777 | confirmed | docs/ux-audit/media/after/player-join/ipad-portrait/player-b/09-decline-tour.png | ipad-portrait after shows the map drawn at once instead of a black stage; no spinner or loading text is visible in the captured frame.
- player-join-11 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; the after frames show the active "All" tab filled and "General" and "GM" outlined, so the symptom looks reduced as a side effect (inferred).
- player-join-12 | open | no decision-log or ledger line found | - | none | overnight-fix-groups.md item M-11 records "no code defect found" for the identical "U" badges (line not re-read in this pass); the after frames still show three "U" chips.
- player-join-13 | fixed | decision-log:24; progress:434 | confirmed | docs/ux-audit/media/after/player-join/ipad-portrait/player-b/04-log-in.png | ipad-portrait worlds screen: inputs and buttons are about 43-44 px tall (measured by eye on the 834 px capture, not by script).
- player-join-14 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-15 | fixed | progress:184,191 | confirmed | docs/ux-audit/media/after/player-join/desktop-1920/player-a/05-enter-world.png | Map takes about 70 percent of the width, chat sits in the lower right with its composer at the foot; an empty "No options" panel fills the upper right half of the dock.
- player-join-16 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-17 | fixed | progress:319,324,336 | confirmed | docs/ux-audit/media/after/player-join/desktop-1920/player-a/01-open-app.png | Login card and worlds card now share one centred 352 px card with the Shadowcat brand above (01-open-app after vs worlds screen).
- player-join-18 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-19 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-20 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-join-21 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; the red outline is absent in the after 05-enter-world frames (inferred side effect of the stage paint change, not verified).
- player-character-01 | fixed | progress:154,163,553; decision-log:22 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/09-open-own-sheet.png | Sheet opens at about 760x820 titled "Mock Hero A", with all fields through Movement tags visible and nothing cut at the frame edge.
- player-character-02 | fixed | progress:154,163 | confirmed | docs/ux-audit/media/after/player-character/desktop-1366/player-a/07-open-actor-browser.png | desktop-1366 Actors panel shows search, three compact rows with a "..." menu and the "Keep selected after placing" checkbox below, no clipping.
- player-character-03 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; the after Actors list still shows three identical blue portraits with no "mine" marker.
- player-character-04 | fixed | decision-log:34; progress:710,777 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/12-find-own-token.png | After Locate one hero token carries a yellow selection box and the other does not; the "mine" ring is not separately visible in the capture, and whether the box comes from Locate or from implied selection was not determined.
- player-character-05 | fixed | progress:181 | confirmed | docs/ux-audit/media/after/player-character/android-tablet/player-a/05-enter-world.png | android-tablet rail now ends in icon buttons including a target (centre on token) button that is no longer clipped or greyed; at this size the last two icons carry no visible text label, unlike the first four.
- player-character-06 | fixed | decision-log:32; progress:288,293 | confirmed | docs/ux-audit/media/after/player-character/desktop-1366/player-a/05-enter-world.png | desktop-1366 rail is six icon buttons with short names; nothing clipped.
- player-character-07 | fixed | decision-log:51; progress:253,757,777 | confirmed | docs/ux-audit/media/after/player-character/ipad-portrait/player-a/05-enter-world.png | ipad-portrait step 05 shows a loading spinner on the stage instead of a bare black canvas; the map itself is not yet drawn in that frame.
- player-character-08 | approved | progress:153 (queued in the Task 29 list, no landing line found) | - | none | Queued for a fix, no landing line found; the after sheet still opens on Name, Display name, Faction, Shape.
- player-character-09 | fixed | decision-log:6,8; progress:644 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/07-open-actor-browser.png | Each actor is now one line with a portrait, the name and a "..." menu instead of three stacked rows.
- player-character-10 | fixed | decision-log:6,8; progress:644 | confirmed | docs/ux-audit/media/after/player-character/desktop-1366/player-a/16-select-own-token.png | desktop-1366 own token now carries a yellow selection box and a "Mock Hero A" name label, with the Inspector opened; the Inspector and Actors panels are both cut off at the bottom of the dock in this frame.
- player-character-11 | fixed | progress:154,163 | confirmed | docs/ux-audit/media/after/player-character/ipad-portrait/player-a/07-open-actor-browser.png | ipad-portrait Actors panel is three compact rows with "..." menus and nothing clipped; the empty Options panel takes about 340 px above it.
- player-character-12 | fixed | decision-log:45,76; progress:446 | confirmed | docs/ux-audit/media/after/player-character/android-tablet/player-a/09-open-own-sheet.png | Sheet fields now have visible borders and a custom dropdown arrow on Faction and Shape instead of the bare native selects.
- player-character-13 | fixed | decision-log:4; progress:624 | confirmed | docs/ux-audit/media/after/player-character/ipad-portrait/player-a/08-search-own-actor.png | ipad-portrait search for "Hero" lists two compact rows with the field focus ring visible and the map drawn; the Options panel above it is empty.
- player-character-14 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-character-15 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-character-16 | fixed | decision-log:40; progress:519,636,648 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/09-open-own-sheet.png | Sheet tab is titled "Mock Hero A" and the sheet is about 760 px wide; a stray empty checkbox shows under the movement tags.
- player-character-17 | fixed | progress:184,191 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/07-open-actor-browser.png | desktop-1920 map now fills about 70% of the width beside the right dock; Mock Hero A, B and Foe sit in one tidy list.
- player-character-18 | approved | progress:153 (queued in the Task 29 list, no landing line found) | - | none | Queued for a fix, no landing line found; the after walk still reaches the sheet only through the Actors list.
- player-character-19 | fixed | decision-log:6,8; progress:644 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/16-select-own-token.png | Own token is selected with a name label and the Inspector opens under Actors; the condition buttons now carry names, and the last button row is cut at the dock bottom.
- player-character-20 | fixed | progress:331-338 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/06-open-launcher.png | Panels menu is grouped (Play, Content, Settings, Layouts) with an icon and a plain label per entry instead of a flat list.
- player-character-21 | fixed | progress:278,283 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/05-enter-world.png | Top bar now reads "world Synthetic Test World" instead of the raw id; the three presence chips still all read "U", so only the world-id half is fixed.
- player-character-22 | fixed | progress:184 | confirmed | docs/ux-audit/media/after/player-character/desktop-1920/player-a/05-enter-world.png | Empty chat now shows "No messages yet" and a sans-serif "Message #General" placeholder.
- player-character-23 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-character-24 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; the login and worlds cards were unified (progress:319-336) but the finding is not named.
- player-character-25 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-character-BUG-01 | fixed | CLOSED_BUGS:48; progress:181 | confirmed | docs/ux-audit/media/after/player-character/android-tablet/player-a/05-enter-world.png | android-tablet rail shows the centre-on-token target icon in full colour like its neighbours instead of greyed text (from 05-enter-world frames, not a dedicated step).
- player-play-01 | fixed | progress:154,163 | confirmed | docs/ux-audit/media/after/player-play/android-tablet/player-a/10-open-actor-browser.png | android-tablet Actors panel is now three compact rows each with a "..." menu, so Open sheet is reachable from the row menu; the bottom "Keep selected" line is cut at the frame edge.
- player-play-02 | fixed | progress:154,163,553; decision-log:22 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/11-open-own-sheet.png | desktop-1920 sheet opens about 760x820 with its title in the tab and all fields through Movement visible; a stray empty checkbox sits below the movement tags.
- player-play-03 | fixed | progress:154,163 | no after evidence | docs/ux-audit/media/after/player-play/desktop-1366/gm/11-select-hero-a.png | The matched gm desktop-1366 frame shows the Combat tab in front and an empty chat, so the composer drifting under arriving messages cannot be judged; the Combat panel is cut at "Start" in that frame.
- player-play-04 | fixed | decision-log:31; progress:255-256,480 | confirmed | docs/ux-audit/media/after/player-play/ipad-portrait/player-a/16-type-roll.png | ipad-portrait step 16-type-roll shows the composer pinned at the bottom of Chat with "/roll 1d20+2" in a full-width field with a visible focus ring and a blue Send button, nothing clipped.
- player-play-05 | fixed | decision-log:18,21; progress:184,191 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/05-enter-world.png | desktop-1920 map now takes about 70% of the width and the Chat dock sits to its right with composer pinned at the bottom; the Options panel above chat is empty.
- player-play-06 | fixed | decision-log:32; progress:288,293 | confirmed | docs/ux-audit/media/after/player-play/desktop-1366/player-a/05-enter-world.png | desktop-1366 left rail is six bordered icon buttons (Select, Ruler, Ping, FX, target, expand) with no clipped text; the last two carry no visible name.
- player-play-07 | fixed | decision-log:10-11; progress:258-263,829 | confirmed | docs/ux-audit/media/after/player-play/ipad-landscape/player-a/19-open-combat-tracker.png | ipad-landscape Combat tracker shows "Combat Round 1", "Mock Hero A's turn", a ringed portrait row with initiative 19 and a next button, replacing the bare "Current turn" text; a toast overlaps the Options header.
- player-play-08 | open | no decision-log or ledger line found | - | none | progress:233 says "left unchanged per owner" in a tell-owner note, which is not a decision-log line; the after frames still show the "No route to that point." toast.
- player-play-09 | fixed | decision-log:40; progress:519,636,648 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/22-read-presented-note.png | Presented note opens in a sheet titled "Mock Briefing" in its tab, with its fields and text visible and the title no longer repeated in a bare "Sheet" tab.
- player-play-10 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-play-11 | fixed | decision-log:10-11; progress:258-263,829 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/gm/08-create-combat.png | GM combat tracker at 1920 now has icon buttons (undo, settings, add, group, list, delete in red) and a pinned Start row instead of a wrapped row of eight text buttons; the new icon buttons carry no visible name.
- player-play-12 | declined | decision-log:10,108 | - | none | Owner keeps players seeing the current-turn label and Roll all; the after player tracker still shows Notation, the group button and a next button.
- player-play-13 | fixed | progress:260,265 | not fixed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/22-read-presented-note.png | Frame 22 still shows two stacked toasts ("It's Mock Hero A's turn!" and "The GM is presenting: Mock Briefing") in the top right covering the Options panel close button; they no longer cover the top bar, and the stale "No route to that point." toast is gone.
- player-play-14 | fixed | progress:347,476,755 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/17-send-roll.png | Rolled message in desktop-1920 chat shows a red trash icon and a "..." menu at the right of the header instead of full-width Edit and Delete blue buttons; the d20 overlay is still drawn over the stage centre in this frame.
- player-play-15 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; the after frames show labelled selects in the shared font and active/inactive chat tabs told apart by fill, so part of it looks reduced as a side effect (inferred).
- player-play-16 | fixed | decision-log:51; progress:253,757,777 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/05-enter-world.png | desktop-1920 step 05-enter-world now shows the drawn map, tokens and fog at once instead of an empty dark grid with a lone dot.
- player-play-17 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; after select-own-token still takes 1493 to 2253 ms on ipad-portrait (run comparison).
- player-play-18 | open | no decision-log or ledger line found | - | none | No decision or ledger line found; open-launcher is slower on ipad profiles in the after runs (run comparison).
- player-play-19 | fixed | decision-log:6,8; progress:644 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/10-open-actor-browser.png | desktop-1920 actors are now one line each with portrait, name and "..." menu; the player still sees "Mock Foe" in the list, which the finding also names.
- player-play-20 | fixed | decision-log:40; progress:519,636,648 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/11-open-own-sheet.png | Sheet fields now share one bordered height with a custom dropdown arrow, and the tab is titled "Mock Hero A" instead of "Sheet".
- player-play-21 | fixed | decision-log:5; progress:484 | confirmed | docs/ux-audit/media/after/player-play/android-tablet/player-a/06-choose-select-tool.png | android-tablet rail now opens with Select active and labelled, with Ruler, Ping and FX named beneath it, so no tool must be found first; Options panel beside it is empty ("No options").
- player-play-22 | fixed | decision-log:24; progress:434 | regressed | docs/ux-audit/media/after/player-play/android-tablet/player-a/09-open-launcher.png | android-tablet Panels menu rows are now about 44 px tall, but the menu ends at the frame bottom with the "Settings" group header visible and its User settings, Save layout and Reset layout entries off screen (whether it scrolls was not determined).
- player-play-23 | approved | progress:130,153 (notes work approved, deferred; link to this row inferred) | - | none | Approved but deferred; no after step opens the Notes panel as a player.
- player-play-24 | fixed | progress:278,283 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/05-enter-world.png | Top bar reads "world Synthetic Test World" instead of the raw id; the presence chips still all read "U", so only the world-id half is fixed.
- player-play-25 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-play-BUG-01 | fixed | CLOSED_BUGS:62,78; progress:227 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/17-send-roll.png | No black hexagon in the after frames 17 to 21 of desktop-1920 player-a; a rendered blue d20 stays centred on the stage through those five steps instead.
- player-play-BUG-02 | fixed | CLOSED_BUGS:48,56 | confirmed | docs/ux-audit/media/after/player-play/desktop-1920/player-a/21-end-my-turn.png | desktop-1920 player-a step 21-end-my-turn is ok and its frame shows the turn passed to "Mock Hero B's turn" with that row highlighted, after step 20-see-my-turn.
- player-play-BUG-03 | open | no decision-log or ledger line found | - | none | No decision or ledger line found.
- player-play-BUG-04 | fixed | decision-log:10-11; progress:258-263,829 | confirmed | docs/ux-audit/media/after/player-play/ipad-landscape/player-a/19-open-combat-tracker.png | ipad-landscape 19-open-combat-tracker reads "Mock Hero A's turn" and desktop-1920 19 reads "Mock Foe's turn", each with the row highlighted, instead of "Current turn" with no name.
- player-play-BUG-05 | open | no decision-log or ledger line found | - | none | progress:233 says "left unchanged per owner" in a tell-owner note, which is not a decision-log line; the walk step drag-own-token is now ok on desktop and android-tablet.

## Run comparison
Method: matched steps by name (step numbers shifted between walks). Before: C:/Dev/Shadowcat/docs/ux-audit/media/before/<flow>/<profile>/<role>/run.json. After: docs/ux-audit/media/after/<flow>/<profile>/<role>/run.json (this work tree). 25 after run.json files, each with a before counterpart. Slower = (after feedbackMs - after floorMs) - (before feedbackMs - before floorMs) > 250 ms, using each run's own floorMs. Every after run has outcome "complete"; every before run had outcome "complete".

### Step-count and outcome totals per run (before -> after)
- player-join/desktop-1920/player-a: 5 steps (ok 5) -> 5 steps (ok 5); floorMs 5.5 -> 3.3
- player-join/desktop-1920/player-b: 9 steps (ok 9) -> 9 steps (ok 9); floorMs 5.5 -> 3.5
- player-join/desktop-1366/player-a: 5 steps (ok 5) -> 5 steps (ok 5); floorMs 5.2 -> 3.3
- player-join/desktop-1366/player-b: 9 steps (ok 9) -> 9 steps (ok 9); floorMs 5.2 -> 4.1
- player-join/ipad-portrait/player-a: 5 steps (ok 5) -> 5 steps (ok 5); floorMs 74.6 -> 38
- player-join/ipad-portrait/player-b: 9 steps (ok 9) -> 9 steps (ok 9); floorMs 6.9 -> 4.5
- player-join/ipad-landscape/player-a: 5 steps (ok 5) -> 5 steps (ok 5); floorMs 77.6 -> 123.6
- player-join/ipad-landscape/player-b: 9 steps (ok 9) -> 9 steps (ok 9); floorMs 9 -> 5.7
- player-join/android-tablet/player-a: 5 steps (ok 5) -> 5 steps (ok 5); floorMs 8.1 -> 3
- player-join/android-tablet/player-b: 9 steps (ok 9) -> 9 steps (ok 9); floorMs 5.4 -> 3.7
- player-character/desktop-1920/player-a: 14 steps (ok 13, blocked 1) -> 16 steps (ok 16); floorMs 4.1 -> 3.3
- player-character/desktop-1366/player-a: 14 steps (ok 13, blocked 1) -> 16 steps (ok 16); floorMs 5.6 -> 3.4
- player-character/ipad-portrait/player-a: 14 steps (ok 13, blocked 1) -> 16 steps (ok 15, skipped 1); floorMs 8.5 -> 5.6
- player-character/ipad-landscape/player-a: 14 steps (ok 13, blocked 1) -> 16 steps (ok 15, skipped 1); floorMs 11 -> 5.8
- player-character/android-tablet/player-a: 14 steps (ok 13, blocked 1) -> 16 steps (ok 16); floorMs 6.3 -> 3.6
- player-play/desktop-1920/player-a: 17 steps (ok 15, no-feedback 1, blocked 1) -> 23 steps (ok 23); floorMs 3.2 -> 3.8
- player-play/desktop-1920/gm: 22 steps (ok 13, blocked 3, skipped 6) -> 23 steps (ok 23); floorMs 3.3 -> 3.2
- player-play/desktop-1366/player-a: 17 steps (ok 15, no-feedback 1, blocked 1) -> 23 steps (ok 23); floorMs 5.7 -> 3.3
- player-play/desktop-1366/gm: 22 steps (ok 13, blocked 3, skipped 6) -> 23 steps (ok 23); floorMs 4.4 -> 3.8
- player-play/ipad-portrait/player-a: 17 steps (ok 13, skipped 3, blocked 1) -> 23 steps (ok 21, skipped 2); floorMs 73.4 -> 85.6
- player-play/ipad-portrait/gm: 22 steps (ok 15, blocked 2, skipped 5) -> 22 steps (ok 20, skipped 2); floorMs 12.9 -> 5.6
- player-play/ipad-landscape/player-a: 19 steps (ok 15, skipped 3, blocked 1) -> 23 steps (ok 21, skipped 2); floorMs 109.1 -> 64.7
- player-play/ipad-landscape/gm: 22 steps (ok 19, blocked 1, skipped 1, no-feedback 1) -> 22 steps (ok 20, skipped 2); floorMs 8 -> 3.4
- player-play/android-tablet/player-a: 17 steps (ok 13, no-feedback 1, blocked 1, skipped 2) -> 19 steps (ok 18, blocked 1); floorMs 3.4 -> 3.7
- player-play/android-tablet/gm: 22 steps (ok 13, blocked 3, skipped 6) -> 23 steps (ok 17, blocked 3, skipped 3); floorMs 5.1 -> 3.8

### Newly blocked or newly skipped steps (before was not blocked/skipped, or was skipped and is now blocked)
- player-play/android-tablet/gm: add-hero-a, add-hero-b, add-foe skipped -> blocked, "offscreen: button[data-testid=\"combat-tracker:add-selected\"] is outside the visible area" (after run.json steps add-hero-a, add-hero-b, add-foe). roll-initiative, begin-combat, advance-to-hero-a stay skipped. The before run was stopped earlier, at select-hero-a/b (covered) and select-foe (offscreen), so the GM could not add combatants before either; the select steps now pass and the block moves to the Add selected tokens button.
- player-play/android-tablet/player-a: close-presented-note ok -> blocked, "covered: button.sc-group-close-btn is covered by button.sc-notify-body" (a toast covers the close button).
- player-play/ipad-portrait/gm and player-play/ipad-landscape/gm: add-hero-b ok -> skipped, "swipe not available on webkit". This is a harness limit on webkit, not a product change; add-foe is skipped for the same reason on both.
- player-character/ipad-portrait/player-a and ipad-landscape/player-a: scroll-sheet blocked -> skipped, "swipe not available on webkit". The before block ("the sheet body does not scroll") is gone on the other three profiles, where scroll-sheet is now ok.
- player-play/ipad-portrait/player-a and ipad-landscape/player-a: roll-from-sheet skipped in both runs, after for "swipe not available on webkit" and before for a blocked dependency. drag-own-token is skipped in both for "touch-drag not available on webkit".

### Steps that went from blocked, skipped or no-feedback to ok
- player-character: scroll-sheet blocked -> ok on desktop-1920, desktop-1366, android-tablet.
- player-play player-a: drag-own-token no-feedback -> ok (desktop-1920, desktop-1366, android-tablet); roll-from-sheet blocked -> ok (desktop-1920, desktop-1366), skipped -> ok (android-tablet); open-own-sheet blocked -> ok (ipad-portrait, ipad-landscape, android-tablet); close-sheet skipped -> ok (ipad-portrait, ipad-landscape, android-tablet).
- player-play gm: select-hero-a/select-hero-b/select-foe blocked -> ok and add-hero-a/b/foe, roll-initiative, begin-combat, advance-to-hero-a skipped -> ok on desktop-1920 and desktop-1366; ipad-portrait gm select-hero-a, add-hero-a, select-foe, roll-initiative, begin-combat, advance-to-hero-a now ok; ipad-landscape gm select-foe blocked -> ok and advance-to-hero-a no-feedback -> ok.

### Steps in the after run with no before counterpart (the after walk reached further)
- player-character, all five profiles: open-inspector (ok).
- player-play player-a: open-chat, open-combat-tracker, see-my-turn, end-my-turn (ok on desktop-1920, desktop-1366, ipad-portrait; open-chat only on android-tablet; open-chat, see-my-turn, end-my-turn on ipad-landscape). player-play gm: dismiss-dice (ok) on desktop-1920, desktop-1366, android-tablet.

### Steps slower by more than 250 ms after subtracting floorMs (value is feedbackMs before -> after, then the excess)
- player-join/ipad-portrait/player-a: enter-world 788->1012 (+261)
- player-join/ipad-landscape/player-a: type-username 917->1368 (+405); log-in 465->779 (+268)
- player-character/desktop-1920/player-a: find-own-token 420->1250 (+831)
- player-character/desktop-1366/player-a: find-own-token 412->722 (+312)
- player-character/ipad-portrait/player-a: close-sheet 94->394 (+303); find-own-token 660->996 (+339)
- player-character/ipad-landscape/player-a: close-sheet 152->402 (+255); find-own-token 582->957 (+380)
- player-character/android-tablet/player-a: find-own-token 423->1277 (+857)
- player-play/desktop-1920/player-a: close-sheet 89->479 (+389)
- player-play/desktop-1366/player-a: close-sheet 64->399 (+337)
- player-play/ipad-portrait/player-a: type-password 1411->1692 (+269); select-own-token 1493->2253 (+748); open-launcher 429->721 (+280); open-launcher 429->873 (+432); open-launcher 429->1166 (+725); close-presented-note 685->1032 (+335)
- player-play/ipad-portrait/gm: type-password 1170->1565 (+402); open-launcher 780->1134 (+361); open-combat-tracker 798->1232 (+441); create-combat 768->1293 (+532); select-hero-b 1270->2417 (+1154); open-launcher 780->1227 (+454); open-notes 784->1147 (+370); open-briefing 773->1163 (+397); present-briefing 818->1341 (+530)
- player-play/ipad-landscape/player-a: type-password 1495->1849 (+398); log-in 520->805 (+329); enter-world 755->1003 (+292); select-own-token 1713->2395 (+726); type-roll 1586->2072 (+530); open-launcher 784->1313 (+573); open-combat-tracker 707->1190 (+527); close-presented-note 934->1238 (+348)
- player-play/ipad-landscape/gm: open-launcher 791->1284 (+498); open-combat-tracker 814->1223 (+414); create-combat 845->1332 (+492); select-hero-a 1334->2568 (+1239); add-hero-a 930->1487 (+562); select-hero-b 1302->2753 (+1456); roll-initiative 950->1335 (+390); begin-combat 954->1325 (+376); open-launcher 791->1337 (+551); open-notes 855->1188 (+338); open-briefing 886->1243 (+362); present-briefing 797->1317 (+525)
- Desktop player-play and android-tablet runs have no step over the line except those listed. The ipad rows come with floorMs 64 to 110 ms in several before/after runs and feedback times near 1 s on both sides, so some of the excess may be runner load rather than product change (inferred, not tested).

## New problems
Each item names where it was seen. Screenshot paths are under the work tree docs/ux-audit/media/after/.
1. Add selected tokens is off screen on android-tablet, so the GM cannot add combatants. Evidence: player-play/android-tablet/gm/run.json steps add-hero-a, add-hero-b, add-foe, outcome blocked, "offscreen: button[data-testid=\"combat-tracker:add-selected\"] is outside the visible area".
2. A toast covers the close button of the presented note on android-tablet. Evidence: player-play/android-tablet/player-a/run.json step close-presented-note, blocked, "covered: button.sc-group-close-btn is covered by button.sc-notify-body"; before the step was ok.
3. The Panels menu on android-tablet runs past the 640 px frame, so the Settings group (User settings, Save layout, Reset layout) is not visible. Evidence: player-play/android-tablet/player-a/09-open-launcher.png (this is the play-22 regressed verdict; whether the menu scrolls was not determined).
4. The Invite code field shrank to about 92 px at 1920 and shows only the tail of the code. Evidence: player-join/desktop-1920/player-b/06-type-invite-code.png (this is the join-06 regressed verdict).
5. An empty "Options" panel reading "No options" takes the top 40 to 50 percent of the right dock whenever Select is active, pushing Chat and Actors down. Evidence: player-play/desktop-1920/player-a/05-enter-world.png, player-character/ipad-portrait/player-a/08-search-own-actor.png, player-character/desktop-1366/player-a/16-select-own-token.png (there the Inspector and Actors panels are cut off at the dock bottom).
6. A stray empty checkbox sits under the movement tags at the foot of the actor sheet. Evidence: player-play/desktop-1920/player-a/11-open-own-sheet.png, player-character/desktop-1920/player-a/09-open-own-sheet.png.
7. A rendered d20 stays centred on the stage through steps 17 to 21 (about 7 s of video offset, run.json videoOffsetMs 7641 at step 17). Evidence: player-play/desktop-1920/player-a/17-send-roll.png, 19-open-combat-tracker.png, 21-end-my-turn.png. The black hexagon of play-BUG-01 is gone; this is the die itself persisting.
8. Toasts still stack over the Options panel header: "It's Mock Hero A's turn!" is still on screen at 21-end-my-turn while the tracker already reads "Mock Hero B's turn", and the same toast remains with "The GM is presenting: Mock Briefing" at 22-read-presented-note. Evidence: player-play/desktop-1920/player-a/21-end-my-turn.png and 22-read-presented-note.png (the play-13 not fixed verdict).
9. The last two rail icons (centre on token, fit view) and the combat tracker icon buttons have no visible name. Evidence: player-play/desktop-1366/player-a/05-enter-world.png, player-play/desktop-1920/gm/08-create-combat.png; the first four rail buttons show a label on android-tablet and ipad-portrait.
10. The tour "Got it" card covers the composer pickers on ipad-portrait. Evidence: player-join/ipad-portrait/player-b/09-decline-tour.png as viewed in the join-10 pass (I did not re-open it for this list).
11. Presence chips still read three identical "U" circles; the password row in the login card shows a narrow field beside a "Show password" button while the username field is full width. Evidence: any after 05-enter-world frame; player-join/desktop-1920/player-a/01-open-app.png.

## UNREACHED
- After screenshots for the 30 findings that are not fixed (26 open, 3 approved, 1 declined) were not compared against the before screenshots; I opened them only when a sentence above says so (join-21, join-11, play-15, character-03, character-08, play-12 from frames viewed for other findings).
- Each fixed finding was viewed on one profile and role only; the other profiles in the same flow were not opened (player-join player-b steps, ipad-landscape and android-tablet frames except where named).
- The after and before videos (run.json video field) were not played; videoOffsetMs and feedbackMs were read from run.json only.
- The step-level detail of task-30-fix-r1-impl.md past the first 9000 characters was not read; the blocked and skipped steps were taken from run.json instead (the counts agree with the per-profile counts I read there).
- player-play-03: the matched gm desktop-1366 frame does not show the composer, so no after evidence exists for the finding; no other after step was searched.
- docs/TODO.md and the M-xx groups in overnight-fix-groups.md and small-fix-groups.md were read earlier; line numbers for those are not cited above except where a citation is given.
- The 17 small-fix groups in small-fix-groups.md never ran (read earlier), so no finding is marked fixed from them.

## Open questions
- player-play-08 and player-play-BUG-05: progress:233 says "left unchanged per owner". Is that a decision to keep (declined) or only a hold? I marked both open.
- player-character-08, player-character-18 and player-play-23 are approved with no landing line. Did Task 29 (queue at progress:153) land them? If it did, they need an after check.
- player-play-12: after frames still show Notation, the group button and a next button to the player; the decision log says players keep what they see today. Confirm that this is the intended player view.
- player-play-19: the player still sees "Mock Foe". Is hiding actors from players in scope or declined?
- player-play-BUG-02: CLOSED_BUGS:56 says end-my-turn is not yet confirmed; the after walk step end-my-turn is ok on desktop-1920. Should CLOSED_BUGS be updated?
- Is the empty Options panel for Select (New problems 5) intended?

## Decisions
- Matched the design-audit M-xx fixes to ux-audit ids by content, not by an id mapping.
- Marked play-12 declined from decision-log:10 and 108 ("players see what they see today"), although the after frames still show GM-like controls to the player.
- Treated composite findings (character-21, play-24) as fixed for the world-id half only and said so in the sentence; presence "U" half stays open under join-12.
- Left play-08 and play-BUG-05 open: "left unchanged per owner" (progress:233) is a ledger note, not a decision-log line.
- Marked join-06 regressed (label added, field shrank), play-22 regressed (touch size up, menu clipped), play-13 not fixed (stack remains).
- Marked play-19 confirmed on the row layout while the sentence names the foe still listed.
- Marked character-04 confirmed because a selection box shows on the own token after Locate; the separate "mine" ring was not visible.
- Mapped Task 7 and Task 8 (progress:434, 446) to the touch-target and field-border findings.
- Marked approved status for character-08, character-18, play-23 from progress:153 and 130 only.
- Used the main-checkout before run.json files and the work-tree before screenshots.
- For BUG ids with no flow step, picked the after frame by flow, profile and role (character-BUG-01 android-tablet 05-enter-world; play-BUG-01/02 desktop-1920 player-a 17 and 21; play-BUG-04 ipad-landscape player-a 19).
- Counted skipped steps whose reason is "not available on webkit" as harness limits, not product regressions.

## Final walk

Final walk (run label `final`, 2026-12-05) of the 32 fixed findings in this group that were not re-walked after their fix. Evidence is cited as run label, flow, profile, role and step (the picture is `docs/ux-audit/media/final/<flow>/<profile>/<role>/<step>.png`, not committed); `run final-live`, `final-live2` and `final-fix3` are live in-page measurements kept in the campaign folder. "all five" is desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet; `{profile}` stands for each profile named in the profiles column. Tablet results are emulated, and the on-screen keyboard is a viewport shrink, not a device.

Verdicts: 22 confirmed, 4 fixed after the walk, 5 partly confirmed, 1 not walk-verified.

| finding | verdict | profiles | method | evidence |
|---|---|---|---|---|
| player-join-04 | confirmed | all five | picture and live measurement | final/player-join/{profile}/player-b/08-see-tour-offer; run final-live, data/{profile}/first-run.json |
| player-join-05 | confirmed | desktop-1920 (other profiles' step 9 not opened) | picture | final/player-join/desktop-1920/player-b/09-decline-tour, 08-see-tour-offer |
| player-join-06 | confirmed | desktop-1920, ipad-portrait, ipad-landscape | picture | final/player-join/{profile}/player-b/06-type-invite-code |
| player-join-07 | confirmed | all five | picture | final/player-join/{profile}/player-b/04-log-in, 06-type-invite-code; final/player-join/android-tablet/player-a/04-log-in |
| player-join-08 | confirmed | desktop-1920, ipad-portrait, ipad-landscape, android-tablet | picture | final/player-join/{profile}/player-a/04-log-in |
| player-join-09 | partly confirmed: the status line was caught on 2 of 5 profiles; no Entering... label seen | all five | live measurement | run final-live2, data/{profile}/join.json |
| player-join-11 | confirmed | all five | picture | final/player-join/{profile}/player-b/08-see-tour-offer |
| player-join-12 | partly confirmed: all badges read U; the name is only in title and aria, no tooltip | all five | picture and live measurement | final/player-join/{profile}/player-b/08-see-tour-offer; run final-live, data/{profile}/rest-a.json |
| player-join-14 | partly confirmed: Sign in stays under the keyboard on ipad-landscape and android-tablet | android-tablet, ipad-portrait, ipad-landscape (emulated keyboard) | live measurement | run final-live2, data/{profile}/join.json |
| player-join-16 | confirmed | desktop-1920, desktop-1366 (iPads also seen) | picture | final/player-join/{profile}/player-b/04-log-in |
| player-join-18 | confirmed | all five | live measurement | run final-live, data/{profile}/gm-a.json, rest-a.json |
| player-join-19 | fixed after the walk (`1b58bd96`) | desktop-1920, desktop-1366, android-tablet (iPads unmeasurable) | live measurement before and after the fix | run final-fix3, data/{profile}/; final/player-join/{profile}/player-a/run.json step 1 |
| player-join-20 | confirmed | android-tablet, desktop-1920 | picture | final/player-join/android-tablet/player-a/01-open-app; final/player-character/desktop-1920/player-a/01-open-app |
| player-join-21 | confirmed | android-tablet | picture | final/player-join/android-tablet/player-b/07-join-world, 08-see-tour-offer |
| player-character-01 | confirmed | all five | picture | final/player-character/{profile}/player-a/09-open-own-sheet, 10-scroll-sheet |
| player-character-03 | confirmed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape | picture | final/player-character/{profile}/player-a/07-open-actor-browser, 09-open-own-sheet, 12-find-own-token |
| player-character-11 | confirmed | ipad-portrait, ipad-landscape | picture | final/player-character/{profile}/player-a/07-open-actor-browser, 12-find-own-token |
| player-character-14 | confirmed | android-tablet, ipad-portrait, ipad-landscape (emulated keyboard) | live measurement | run final-live2, data/{profile}/char-kb.json |
| player-character-15 | confirmed | ipad-portrait, ipad-landscape | picture | final/player-character/{profile}/player-a/12-find-own-token |
| player-character-23 | confirmed | desktop-1920, desktop-1366 | picture | final/player-character/desktop-1920/player-a/07-open-actor-browser, 09-open-own-sheet |
| player-character-24 | confirmed | desktop-1920, android-tablet | picture | final/player-join/{profile}/player-a/04-log-in |
| player-character-25 | confirmed | android-tablet | picture | final/player-character/android-tablet/player-a/08-search-own-actor, 09-open-own-sheet, 11-close-sheet |
| player-play-03 | fixed after the walk (`971ee7cd`) | all five | picture (four profiles) and live measurement before and after the fix | final/player-play/{profile}/player-a/17-send-roll; run final-live2, data/{profile}/chat-playerA.json |
| player-play-07 | confirmed | desktop-1920, desktop-1366, ipad-portrait, ipad-landscape (android-tablet not reached) | picture | final/player-play/{profile}/player-a/20-see-my-turn, 22-read-presented-note |
| player-play-08 | not walk-verified: no walk or live drag reached the no-route case; the wording change is unit-tested | all five | picture; live drags | final/player-play/desktop-1920/player-a/08-drag-own-token; run final-live2, data/{profile}/play2.json |
| player-play-10 | fixed after the walk (`42794057`) | all five | picture and live measurement before and after the fix | final/player-play/{profile}/gm/23-present-briefing; run final-live, data/{profile}/present.json; run final-live2, data/{profile}/present.json |
| player-play-13 | partly confirmed: the toast stack covers the presented note's title | all five | picture and live measurement | final/player-play/{profile}/player-a/22-read-presented-note; run final-live2, data/{profile}/play.json |
| player-play-15 | partly confirmed: the selects have no visible label text | all five | picture; live measurement on desktop-1920, android-tablet | final/player-play/{profile}/player-a/17-send-roll; run final-live2, data/{profile}/sel.json |
| player-play-17 | confirmed | all five | live measurement | run final-live2, data/{profile}/play.json; final/player-play/{profile}/player-a/07-select-own-token |
| player-play-18 | confirmed | all five | live measurement | run final-live2, data/{profile}/play.json |
| player-play-22 | confirmed | desktop-1920, ipad-portrait, ipad-landscape, android-tablet | live measurement; picture | run final-live2, data/{profile}/play.json; final/player-play/{profile}/player-a/09-open-launcher |
| player-play-25 | fixed after the walk (`1b58bd96`) | desktop-1920, desktop-1366, android-tablet (iPads unmeasurable) | live measurement before and after the fix | run final-fix3, data/{profile}/; final/player-play/{profile}/player-a/run.json steps 1, 18-23 |
