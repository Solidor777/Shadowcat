# Verification: gm flows (gm-first-run, gm-scene-prep, gm-session-table, gm-session-combat-audio)

## Scope
Decide the current status of every gm finding and, for fixed ones, compare the before screenshot with the after walk at the same flow, profile, role and step; then compare after and before run.json. The brief says 77 findings; ux-audit.md holds 80 (15+BUG, 19+BUG, 22, 20+2 BUG in the four flows). All 80 are covered. Paths are relative to C:\Dev\Shadowcat\.worktrees\tk. progress.md is C:\Dev\Shadowcat\.superpowers\sdd\2026-11-25-ux-audit\progress.md; line numbers are file lines. The ledger has no gm-id to task map, so each id-to-ledger-line link below is my inference from the M-row text and plan task titles.

Counts: status fixed 64, approved 3, open 13, declined 0. Verdicts on the 64 fixed: confirmed 46, not fixed 7, regressed 1, unchecked 10, no after evidence 0.
Verdict "unchecked" is my own extra label: the walk reached the step, but I did not open that image pair. Verdict n/a is for findings that are not fixed.

## Findings
- gm-first-run-01 | status: fixed | source: progress.md L154, L163 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/19-open-settings.png | Settings now sits in a tabbed dock panel with category list and search; the invite code and Revoke are reachable at 25-create-invite; the account-name input has no after evidence (step 20 blocked by the scroll-aim budget).
- gm-first-run-02 | status: fixed | source: progress.md L202, L660 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | An "Invite your players" card with Create invite and Later appears after the tour, and the top bar carries an Invite players button.
- gm-first-run-03 | status: fixed | source: progress.md L288, L293, L670 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | The rail now shows complete icon-plus-label buttons (portrait) or icon-only buttons (1366); the 1366 rail still runs slightly past the bottom edge, which the Icon A scroll fade covers by design.
- gm-first-run-04 | status: fixed | source: progress.md L191 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | Stage, Options and Chat share the dock sensibly instead of Chat taking half.
- gm-first-run-05 | status: fixed | source: progress.md L321 (M-18), L545 | verdict: not fixed | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/17-dismiss-tour-hint.png | Chat shows "No messages yet" but the empty stage still has no guidance text, so only half the finding is addressed.
- gm-first-run-06 | status: fixed | source: progress.md L283, L634 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | Top bar shows the world name "First Run World" and Pause no longer wraps.
- gm-first-run-07 | status: fixed | source: progress.md L321, L660 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/android-tablet/gm/14-tour-next-1.png | Step 2 spotlight now frames the See all control and step 3 frames Invite players; the touch wording of the copy was not read at full size.
- gm-first-run-08 | status: fixed | source: progress.md L480, L533, L535, L859 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | Selects, composer field and buttons are themed and the composer is full width.
- gm-first-run-09 | status: fixed | source: progress.md L323 | verdict: not fixed | after: docs/ux-audit/media/after/gm-first-run/android-tablet/gm/03-type-admin-password.png | run.json still records keyboard.covered true (field bottom 381 against keyboard top 371) and 466 vs 371 for the confirm field, as before (383 vs 371).
- gm-first-run-10 | status: fixed | source: progress.md L274, L336 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/desktop-1920/gm/10-type-world-name.png | The worlds screen is now a centred card with labelled fields, a primary Create world and a secondary Join.
- gm-first-run-11 | status: fixed | source: progress.md L274, L666 | verdict: unchecked | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/03-type-admin-password.png | Ledger says landed; I did not open the before and after admin card pair.
- gm-first-run-12 | status: fixed | source: progress.md L260-L265, L895 | verdict: not fixed | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/12-see-tour-offer.png | On desktop-1366 the tour offer card still overlaps the lower tool rail; on android-tablet it is centred and clear (android 12-see-tour-offer).
- gm-first-run-13 | status: fixed | source: progress.md L295, L313 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/12-see-tour-offer.png | Chat tabs and pickers are neutral with only Send in the primary blue.
- gm-first-run-14 | status: open | source: no decision or ledger line found; WorldSelect.svelte has no pending state for create | verdict: n/a | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/11-create-world.png | Not decided.
- gm-first-run-15 | status: fixed | source: progress.md L434 | verdict: unchecked | after: docs/ux-audit/media/after/gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png | Controls look larger but sizes were not measured.
- gm-first-run-BUG-01 | status: fixed | source: docs/CLOSED_BUGS.md L990, progress.md L163 | verdict: confirmed | after: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/19-open-settings.png | Same evidence as 01: the settings panel is scrollable and reaches the invite.
- gm-scene-prep-01 | status: fixed | source: progress.md L154, L191, L859 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/16-show-game-settings.png | Dock panels now have room and the World Settings panel shows categories and search; the background picker shows at 13-pick-background.
- gm-scene-prep-02 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/10-open-scene-config.png | Configure still opens the generic World Settings panel with no scene name.
- gm-scene-prep-03 | status: fixed | source: progress.md L191 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/ipad-portrait/gm/05-enter-world.png | Stage gets most of the screen.
- gm-scene-prep-04 | status: fixed | source: progress.md L288 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/ipad-portrait/gm/05-enter-world.png | Rail labels fit.
- gm-scene-prep-05 | status: fixed | source: owner-decisions-log.md item 2, progress.md L624 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/22-configure-region.png | Region options are in the Options panel and light options in the Inspector.
- gm-scene-prep-06 | status: fixed | source: owner-decisions-log.md items 2 and 37, progress.md L624, L737 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/16-show-game-settings.png | Rail is icon-only with snap toggles after the tools; group separation is hard to see at this size.
- gm-scene-prep-07 | status: approved | source: progress.md L130, L246; no rename control in src/modules/scene-browser/src | verdict: n/a | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/12-show-scene-browser.png | Scene 2 is still named by number.
- gm-scene-prep-08 | status: fixed | source: progress.md L321 (M-18), L757, and decision 30 spinner | verdict: not fixed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/12-show-scene-browser.png | A loading spinner shows on ipad (05-enter-world) but the viewed new scene is a blank grid with no empty-state text.
- gm-scene-prep-09 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/09-view-scene.png | Not decided.
- gm-scene-prep-10 | status: fixed | source: progress.md L283, L634 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/ipad-portrait/gm/05-enter-world.png | Portrait top bar shows the world name and icon-only buttons without crop.
- gm-scene-prep-11 | status: fixed | source: progress.md L255, L480 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/ipad-portrait/gm/05-enter-world.png | Composer field is full width.
- gm-scene-prep-12 | status: fixed | source: progress.md L511 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/12-show-scene-browser.png | Scene rows are compact with a thumbnail, name, badge and a menu button.
- gm-scene-prep-13 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/08-create-scene.png | Not decided.
- gm-scene-prep-14 | status: fixed | source: progress.md L624 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/28-set-light-radius.png | Bright radius (cells) is in the Inspector; the harness step still ends "no-feedback" and stops the run.
- gm-scene-prep-15 | status: open | source: no decision found; progress.md L336 may cover it | verdict: n/a | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/05-enter-world.png | Open question: the after worlds screen still places Delete next to the world button (seen in session-table 04-log-in).
- gm-scene-prep-16 | status: fixed | source: progress.md L533, L535 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/22-configure-region.png | Selects are themed.
- gm-scene-prep-17 | status: fixed | source: owner-decisions-log.md item 18, progress.md L670 | verdict: unchecked | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/16-show-game-settings.png | Disabled Center on my token reason not inspected.
- gm-scene-prep-18 | status: fixed | source: progress.md L295 | verdict: unchecked | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/16-show-game-settings.png | Contrast not measured.
- gm-scene-prep-19 | status: fixed | source: progress.md L434 | verdict: confirmed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/12-show-scene-browser.png | Scene rows are about 56 px tall.
- gm-scene-prep-BUG-01 | status: fixed | source: progress.md L803 | verdict: not fixed | after: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/14-choose-crypt-map.png | The chosen background is blank on desktop-1366 and ipad-portrait at 14 and 18-19, and the 28-step run stops there, so the fix is not evident; it renders on the 1920 walk.
- gm-session-table-01 | status: fixed | source: progress.md L191, L255, L480 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/21-send-roll.png | Composer stays anchored at the bottom after messages arrive.
- gm-session-table-02 | status: fixed | source: progress.md L255, L480 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/ipad-portrait/gm/21-send-roll.png | Message field is wide in portrait.
- gm-session-table-03 | status: fixed | source: progress.md L191 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/05-enter-world.png | Stage is large.
- gm-session-table-04 | status: fixed | source: progress.md L181, L763, CLOSED_BUGS.md L55 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/12-view-as-hero-a.png | The menu now offers "See as ux-player-a" and the stage shows that player's vision.
- gm-session-table-05 | status: fixed | source: progress.md L545, L757 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/05-enter-world.png | Chat shows "No messages yet" and the map is drawn.
- gm-session-table-06 | status: fixed | source: progress.md L288 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/05-enter-world.png | Rail is icon-only.
- gm-session-table-07 | status: fixed | source: progress.md L476 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/ipad-portrait/gm/21-send-roll.png | The delete action is a red icon and other actions are in a menu.
- gm-session-table-08 | status: fixed | source: progress.md L313, L801 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/21-send-roll.png | Roll card shows result and "Edit roll" collapsed instead of recalc buttons.
- gm-session-table-09 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/08-activate-keep.png | Not decided.
- gm-session-table-10 | status: fixed | source: progress.md L511 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/08-activate-keep.png | Scene row is one line with a menu.
- gm-session-table-11 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/04-log-in.png | The after worlds screen still places Delete next to the world button.
- gm-session-table-12 | status: fixed | source: progress.md L283, L634 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/ipad-portrait/gm/21-send-roll.png | Top bar shows the world name and icon-only buttons.
- gm-session-table-13 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/11-drag-hero-a.png | Not decided.
- gm-session-table-14 | status: fixed | source: owner-decisions-log.md item 19, progress.md L710 | verdict: not fixed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/15-ping-stage.png | The ping marker is still a small dot and there is no hint.
- gm-session-table-15 | status: fixed | source: progress.md L321 (M-33), L763 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/12-view-as-hero-a.png | The control has a "View" caption and themed look.
- gm-session-table-16 | status: fixed | source: progress.md L737 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/10-select-hero-a.png | Rail insertion not seen in the cropped rail.
- gm-session-table-17 | status: fixed | source: progress.md L295, L446, L456 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/21-send-roll.png | Fonts and borders are consistent.
- gm-session-table-18 | status: fixed | source: progress.md L295, L670 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/05-enter-world.png | Not inspected.
- gm-session-table-19 | status: fixed | source: progress.md L274 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/02-type-username.png | Not inspected.
- gm-session-table-20 | status: fixed | source: progress.md L388, L507 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/08-activate-keep.png | Scenes has no repeated heading and a menu button.
- gm-session-table-21 | status: approved | source: progress.md L130, L246 | verdict: n/a | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/05-enter-world.png | Scenes is still not open by default.
- gm-session-table-22 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-table/desktop-1366/gm/01-open-app.png | Not decided.
- gm-session-combat-audio-01 | status: approved | source: progress.md L160 (playlist-first part back to approved), earlier fixed L154, L269 | verdict: n/a | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/26-play-playlist.png | The panel now scrolls to Now playing, Playlists and the sliders.
- gm-session-combat-audio-02 | status: fixed | source: progress.md L313, L829 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/18-next-turn.png | "Mock Hero A's turn" shows and the row is highlighted.
- gm-session-combat-audio-03 | status: fixed | source: progress.md L263 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/18-next-turn.png | Combatant is named; the initiative field label is not visible.
- gm-session-combat-audio-04 | status: fixed | source: progress.md L829 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/ipad-portrait/gm/18-next-turn.png | Row and toolbar fit the portrait panel.
- gm-session-combat-audio-05 | status: fixed | source: progress.md L191 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/16-roll-initiative.png | Panels share one tabbed dock.
- gm-session-combat-audio-06 | status: fixed | source: progress.md L288 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/16-roll-initiative.png | Rail is icon-only.
- gm-session-combat-audio-07 | status: fixed | source: owner-decisions-log.md item 5, progress.md L817-L829 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/16-roll-initiative.png | Start is primary, End Combat is red, and next is blue.
- gm-session-combat-audio-08 | status: fixed | source: progress.md L313 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/18-next-turn.png | Chat is hidden behind the Combat tab at these steps.
- gm-session-combat-audio-09 | status: fixed | source: progress.md L330 (M-12) | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/24-unlock-audio.png | Status bar shows a speaker icon after unlock.
- gm-session-combat-audio-10 | status: fixed | source: progress.md L330 (M-98) | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/24-unlock-audio.png | Channel rows are aligned with mute buttons; no numeric values shown.
- gm-session-combat-audio-11 | status: fixed | source: progress.md L634, L664 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/30-confirm-pause.png | Top bar fits and shows Unpause plus a banner "Game paused by the GM".
- gm-session-combat-audio-12 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png | Not decided.
- gm-session-combat-audio-13 | status: fixed | source: progress.md L191 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/16-roll-initiative.png | Map ends above the status bar.
- gm-session-combat-audio-14 | status: fixed | source: progress.md L434, L634 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/16-roll-initiative.png | Not measured.
- gm-session-combat-audio-15 | status: fixed | source: owner-decisions-log.md item 5 | verdict: unchecked | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/20-end-combat.png | Not compared frame by frame.
- gm-session-combat-audio-16 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/20-end-combat.png | Open question: the dialog now reads "The combat ends and its combatants are removed." with Cancel and End combat.
- gm-session-combat-audio-17 | status: fixed | source: progress.md L664 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/30-confirm-pause.png | Button reads Unpause with a play icon; the pause note card is not visible in this crop.
- gm-session-combat-audio-18 | status: fixed | source: delegated question 6B in owner-decisions-log.md | verdict: not fixed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/31-resume-session.png | After Resume the Pause button still has a highlighted background (may be hover or focus).
- gm-session-combat-audio-19 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/29-pause-session.png | Not decided.
- gm-session-combat-audio-20 | status: open | source: no decision found | verdict: n/a | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/01-open-app.png | Not decided.
- gm-session-combat-audio-BUG-01 | status: fixed | source: progress.md L172, CLOSED_BUGS.md L61 | verdict: regressed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/26-play-playlist.png | The black hexagon is gone but a large blue d20 stays over the map through end-combat, audio and pause steps.
- gm-session-combat-audio-BUG-02 | status: fixed | source: progress.md L313 | verdict: confirmed | after: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/18-next-turn.png | Status text names the combatant.

## Run comparison
Steps matched by name (numbers shifted between before and after). Slower means feedbackMs minus floorMs rose by more than 250 ms.
- gm-first-run: no newly blocked or skipped steps (type-account-name was blocked before and after; webkit skips create-account steps by design). Slower: tour-next-1 on every profile (1920 +688, 1366 +671, ipad-portrait +579, ipad-landscape +843, android +685); ipad-portrait log-in +257, create-world +611, start-tour +329; ipad-landscape create-world +297, start-tour +348; android open-settings +412.
- gm-scene-prep: desktop-1920, desktop-1366 and ipad-portrait now stop at step 28 set-light-radius (no-feedback after 15000 ms; before, the walk was blocked earlier on an offscreen control). The steps from open-actor-browser through select-placed-token are absent after on those three. android-tablet: pick-token-art ok before, blocked after (covered by div.dv-sash). Slower on every profile: view-scene and open-scene-config by 260-468 ms; 1920 pick-background +328; ipad-portrait pick-background +262.
- gm-session-table: nothing newly blocked or skipped (ipad skips drag-hero-a by design in both). Slower: activate-keep on all profiles (+295 to +689); drag-hero-a 1920 +391 and 1366 +283; select-hero-a ipad-portrait +312 and ipad-landscape +310; open-launcher ipad-landscape +267 and +269.
- gm-session-combat-audio: desktop-1920 none. desktop-1366 add-hero-b +352. ipad-portrait and ipad-landscape: add-hero-b ok before, skipped after (webkit swipe by design). android-tablet: add-hero-a ok before, blocked after (offscreen, 10-wheel scroll-aim budget), and roll-initiative, begin-combat, next-turn, next-turn-again, end-combat, confirm-end-combat are skipped as dependents.
Source for the blocked and skipped causes: .superpowers/sdd/2026-11-25-ux-audit/task-30-fix-r1-impl.md.

## New problems
- Scene-prep stops at set-light-radius with no-feedback on desktop-1920, desktop-1366 and ipad-portrait (run.json outcome blocked). The Inspector does show "Bright radius (cells)" at docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/28-set-light-radius.png, so the app control exists; the harness step fails.
- Android scene-prep pick-token-art is blocked by div.dv-sash (a dock sash covers the control): run.json after, step pick-token-art.
- Desktop-1366 tour offer still overlaps the lower tool rail: docs/ux-audit/media/after/gm-first-run/desktop-1366/gm/12-see-tour-offer.png.
- Android admin password and confirm fields still sit under the estimated keyboard: docs/ux-audit/media/after/gm-first-run/android-tablet/gm/03-type-admin-password.png (run.json keyboard.covered true).
- World Settings shows raw keys wrapped mid-word ("combat.rewi ndRestore") in a narrow column: docs/ux-audit/media/after/gm-scene-prep/desktop-1366/gm/22-configure-region.png.
- Combat-audio: a large d20 stays over the stage after end-combat through the audio and pause steps (docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/26-play-playlist.png), and the initiative badges 16, 19 and 4 stay on the map after end-combat. Cause unverified; may be a 3D dice animation that is still running in the capture.
- Pause button keeps a highlighted background after Resume: docs/ux-audit/media/after/gm-session-combat-audio/desktop-1366/gm/31-resume-session.png.
- Android combat-audio now cannot reach add-hero-a (offscreen), so the whole combat sequence has no android after evidence.
- The GE2 known issue (level buttons covering the pause note, progress.md L775-L777) was not checked: the pause note card is not visible in the pause screenshots I opened.

## UNREACHED
- Before and after images of the 10 findings marked unchecked: gm-first-run-11, -15; gm-scene-prep-17, -18; gm-session-table-16, -18, -19; gm-session-combat-audio-08, -14, -15.
- Most before images for findings I marked confirmed from the after image plus the finding text (I opened before images only for first-run 01, 06, 07, 09, 10, 12, 15 and scene-prep 01, 02, 05, 08, 14).
- Profiles other than the one named in each "after:" path, except where the text says otherwise. desktop-1920, ipad-landscape and most android steps were not opened.
- Pause-note field (combat-audio-19) and pause dialog crop were not opened.
- Full text of docs/CLOSED_BUGS.md beyond the cited lines; docs/TODO.md had no gm-* hits.

## Open questions
- Are 77 or 80 findings in scope? ux-audit.md has 80 gm entries.
- gm-scene-prep-15 and gm-session-table-11 (Delete next to the world button) and gm-session-combat-audio-16 (End combat text now explains the loss) look changed or unchanged without a ledger line; should either be marked fixed or declined?
- ux-audit.md lists scene-prep-01, -03, -06 and session-table-03, -08, -21, combat-audio-01 as approved; I set several to fixed because the ledger shows them landed (progress.md L154, L191, L313, L801). Only scene-prep-07, session-table-21 and combat-audio-01 stay approved.

## Decisions
- Task-to-finding mapping is inferred from design-audit M-row text and plan task titles.
- Status "fixed" means a ledger line records a landed change; the verdict comes only from screenshots or run.json.
- No declined statuses: no decision line records the owner keeping current behaviour for a gm finding.
- A finding whose change shows only on one profile and not another counts as not fixed.
- I added the verdict "unchecked" for fixed findings I did not open, rather than guess.
- Steps compared by name; a step is a new problem if it is non-ok after and ok or absent before.
- gm-session-combat-audio-BUG-01 is labelled regressed because the hexagon is gone but a different large object lingers; this is a judgment.

## Final walk

Final walk (run label `final`, 2026-12-05) of the 28 fixed findings in this group that were not re-walked after their fix. Evidence is cited as run label, flow, profile, role and step (the picture is `docs/ux-audit/media/final/<flow>/<profile>/<role>/<step>.png`, not committed); `run final-live`, `final-live2` and `final-fix3` are live in-page measurements kept in the campaign folder. "all five" is desktop-1920, desktop-1366, ipad-portrait, ipad-landscape and android-tablet; `{profile}` stands for each profile named in the profiles column. Tablet results are emulated, and the on-screen keyboard is a viewport shrink, not a device.

Verdicts: 22 confirmed, 6 fixed after the walk, 0 partly confirmed, 0 not walk-verified.

| finding | verdict | profiles | method | evidence |
|---|---|---|---|---|
| gm-first-run-05 | confirmed | all five | picture | final/gm-first-run/{profile}/gm/12-see-tour-offer |
| gm-first-run-07 | confirmed | ipad-landscape, android-tablet (ipad-portrait step 2 seen) | picture | final/gm-first-run/android-tablet/gm/13-start-tour, 14-tour-next-1, 15-tour-next-2; final/gm-first-run/ipad-landscape/gm/13-start-tour, 14-tour-next-1 |
| gm-first-run-09 | confirmed | android-tablet | picture (estimated keyboard band) | final/gm-first-run/android-tablet/gm/03-type-admin-password-keyboard |
| gm-first-run-12 | confirmed | all five | picture and live measurement | final/gm-first-run/{profile}/gm/12-see-tour-offer; run final-live, data/{profile}/first-run.json |
| gm-first-run-14 | confirmed | all five | live measurement | run final-live, data/{profile}/first-run.json |
| gm-scene-prep-01 | confirmed | all five | picture and live measurement | final/gm-scene-prep/{profile}/gm/31-select-actor; run final-live2, data/{profile}/gm-prep.json |
| gm-scene-prep-02 | fixed after the walk (`e2cd892a`) | all five | picture, live measurement before and after the fix | final/gm-scene-prep/{desktop-1920, ipad-portrait, ipad-landscape}/gm/10-open-scene-config; run final-live2 data/{profile}/prep2.json; run final-fix3 data/{profile}/ |
| gm-scene-prep-08 | confirmed | all five | picture | final/gm-scene-prep/{profile}/gm/09-view-scene, 10-open-scene-config |
| gm-scene-prep-09 | confirmed | all five | live measurement | run final-live2, data/{profile}/gm-prep.json, prep2.json |
| gm-scene-prep-13 | fixed after the walk (`a98cd888`) | all five | picture, live measurement before and after the fix | final/gm-scene-prep/{profile}/gm/08-create-scene; run final-live2, data/{profile}/scenes.json |
| gm-scene-prep-15 | confirmed | desktop-1920, ipad-portrait, android-tablet | picture | final/gm-scene-prep/{profile}/gm/04-log-in |
| gm-scene-prep-17 | confirmed | all five | live measurement | run final-live, data/{profile}/gm-a.json |
| gm-scene-prep-18 | fixed after the walk (`e91a3977`) | all five | live measurement before and after the fix | run final-live, data/{profile}/gm-a.json; run final-live2, data/{profile}/themes-slate-dark.json, themes-slate-light.json, themes-contrast-dark.json |
| gm-session-table-04 | confirmed | all five | picture | final/gm-session-table/{profile}/gm/12-view-as-hero-a |
| gm-session-table-09 | confirmed | all five | picture and live measurement | final/gm-session-table/{profile}/gm/08-activate-keep, 12-view-as-hero-a; run final-live2, data/{profile}/scenes.json |
| gm-session-table-11 | confirmed | ipad-portrait, ipad-landscape, android-tablet | picture | final/gm-scene-prep/ipad-portrait/gm/04-log-in; final/gm-session-table/ipad-landscape/gm/04-log-in; final/gm-scene-prep/android-tablet/gm/04-log-in |
| gm-session-table-14 | confirmed | desktop-1920, desktop-1366 (iPad ring seen faded) | picture | final/gm-session-table/{profile}/gm/14-choose-ping, 15-ping-stage |
| gm-session-table-18 | confirmed | all five | picture (ipad-portrait, ipad-landscape) and live measurement | final/gm-session-table/{profile}/gm/17-open-chat; run final-live, data/{profile}/gm-a.json |
| gm-session-table-19 | confirmed | ipad-portrait, ipad-landscape, android-tablet (picture); all five (live) | picture and live measurement | final/gm-session-table/{profile}/gm/03-type-password, 01-open-app; run final-live, data/{profile}/gm-a.json |
| gm-session-table-22 | fixed after the walk (`1b58bd96`) | desktop-1920, desktop-1366, android-tablet (iPads unmeasurable) | live measurement before and after the fix | run final-live2, data/{profile}/shift-0..2.json, shift-dom.json; run final-fix3, data/{profile}/brand.json |
| gm-session-combat-audio-08 | fixed after the walk (`971ee7cd`) | all five | picture (four profiles) and live measurement before and after the fix | final/gm-session-table/{profile}/gm/21-send-roll; run final-live, data/android-tablet/chat*.json; run final-live2, data/{profile}/chat-gm.json |
| gm-session-combat-audio-10 | confirmed | all five | picture (desktop-1920, desktop-1366) and live measurement | final/gm-session-combat-audio/{profile}/gm/24-unlock-audio, 27-change-volume; run final-live2, data/{profile}/audio-mute.json |
| gm-session-combat-audio-12 | confirmed | all five | live measurement | run final-live, data/{profile}/combat.json |
| gm-session-combat-audio-16 | confirmed | all five | picture (desktop-1920) and live measurement | final/gm-session-combat-audio/desktop-1920/gm/21-confirm-end-combat; run final-live, data/{profile}/combat.json |
| gm-session-combat-audio-18 | confirmed | android-tablet | picture | final/gm-session-combat-audio/android-tablet/gm/31-resume-session |
| gm-session-combat-audio-19 | confirmed | android-tablet, desktop-1920 | picture | final/gm-session-combat-audio/{profile}/gm/29-pause-session |
| gm-session-combat-audio-20 | fixed after the walk (`1b58bd96`) | desktop-1920, desktop-1366, android-tablet (iPads unmeasurable) | live measurement before and after the fix | run final-fix3, data/{profile}/; run final-live2, data/{profile}/shift-0..2.json |
| gm-session-combat-audio-BUG-01 | confirmed | all five | picture and live measurement | final/gm-session-combat-audio/{profile}/gm/17-begin-combat, 21-confirm-end-combat; run final-live, data/{profile}/combat.json |
