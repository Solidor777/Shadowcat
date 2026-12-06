# Final-walk fixes: walk run notes (label final2)

Scope: the five re-measurements asked for after the final-walk fixes (commit range 3a047b2a..HEAD). Pictures under `docs/ux-audit/media/final2/` are not committed; paths below are relative to that folder. Coordinates are read off the pictures (approximate), not measured in the page, unless a line says otherwise.

Sources:
- Walk records: `<flow>/<profile>/<role>/run.json` (step outcome, `coveredBy`, `scrolled`). The whole walk ran once on a fresh release build of HEAD (log `debug/dumps/ux-walk-final2d.txt`: 81 passed, 14 skipped, 11.2 minutes). The cited records' `startedAt` runs from 19:50:53Z to 20:00:34Z (11:50 to 12:00 local); every record cited below is from that run.
- Browser suite: `debug/dumps/ui-e2e-final2.txt`, 251 passed (6.1 minutes), run on the same HEAD. Spec line numbers below are lines of that log.
- Because the build includes the invite card and stored-layout commits (`6572581f`, `112a7aa9`), checks 04, 09, 18 and 21 describe the final build.

## 10. Combat tracker: Add selected tokens reachable by scrolling, body fades (android-tablet) - pass (walked)

- `gm-session-combat-audio/android-tablet/gm/run.json`: step 11 add-hero-a, step 13 add-hero-b and step 15 add-foe are outcome `ok`, `scrolled` true, `coveredBy` null; all 31 steps ok. In the first walk the same three steps were `blocked` ("offscreen") and 17, 20 and 21 were skipped.
- `gm-session-combat-audio/android-tablet/gm/10-select-hero-a.png` (viewed): at 1024x640 the Combat tab shows the header rows and a dimmed "Hide Group / No group" row cut at the bottom bar, so the body fades its bottom edge and the Add button is below the fold. The header fits the dock; the red delete button is whole. Start is dimmed.
- `11-add-hero-a.png` and `15-add-foe.png` (viewed): Start is blue (enabled), so the tap on the button landed and a combatant was added. In 15-add-foe.png a second token (Mock Foe) is on the map. The button itself is not in these pictures (the list was scrolled to it and the picture is taken after the tap); a faded strip of the body is visible above the bottom bar.
- `gm-session-combat-audio/ipad-landscape/gm/run.json`: all 31 steps are 26 ok and 5 skipped; step 11 ok (not scrolled), steps 13 and 15 skipped by the walk (note "swipe not available on webkit"). Not measured on that profile.
- Spec `scroll-fade.spec.ts` "the combat tracker body fades its bottom edge when Add selected tokens is below the fold": passed in the 251-pass run (log line 178). The spec at HEAD scrolls the body to the button and asserts the button inside the viewport and the body, no horizontal overflow, and the bottom bar inside the panel slot.
- Measured by the earlier fix report, not re-measured here: tracker header scrollWidth equals clientWidth (288); the tracker still overflows its section by about 5 px, inside the slot padding.

## 04. Presented note: the notice stack does not cover the note's title bar - pass (walked, title bar only)

Record: `player-play/<profile>/player-a/run.json`, step 22 read-presented-note, outcome ok, `coveredBy` null, on all five profiles.
- ipad-portrait `22-read-presented-note.png` (viewed): one toast at x 595-833, y 337-397 at the right edge; sheet title bar at y 137-168. Clear of the title bar, but the toast overlaps the empty right end of the row between the note text ("Synthetic briefing text...", ending near x 460) and Sort order, so no words are covered. Not part of the check; noted.
- ipad-landscape `22-...png` (viewed): two toasts in the stage's bottom-right (y 643-704 and 717-777; "It's Mock Hero A's turn!" and "The GM is presenting: Mock Briefing"); title bar y 57-90. Clear.
- desktop-1366 `22-...png` (viewed): one toast at x 640-943, y 662-723; title bar y 57-90. Clear.
- desktop-1920 `22-...png` (viewed): one toast at y 975-1035; title bar y 137-169. Clear.
- android-tablet `22-read-presented-note.png` (viewed; step 22 on all five profiles in this run): one toast at x 388-692, y 522-583; title bar y 57-90. Clear.
- Spec `card-placement.spec.ts` "a held notice does not cover a presented note's title bar": passed on all five profiles in the 251-pass run (log lines 62, 70, 80, 87, 91).

## 21. Settings on both iPads: section list and settings scroll separately, fades, no cut-off chips - pass (walked)

- ipad-portrait `gm-first-run/ipad-portrait/gm/19-open-settings.png` (viewed, bottom enlarged): Export, Import, Reset all in a pinned row; "Search categories" and the section list (All settings, then Core: General, Appearance, Performance, Account, Shortcuts, Invites) beside "Search settings" and the settings page (Language, Session, Replay tours). The settings page fades at its bottom ("Replay tours" is dimmed). The section list ends at "Invites" with no visible fade and nothing cut: it fits the pane. No chip row.
- ipad-landscape `gm-first-run/ipad-landscape/gm/19-open-settings.png` and `rest-settings-keys/ipad-landscape/gm/07-open-settings.png` (viewed): the panel is narrow (about 356 px, x 838-1194), so the section list is the pinned "All settings > Language" button above "Search settings"; the settings fade at the bottom. The full section list is not shown on landscape by design (under about 640 px).
- Step outcome ok, `coveredBy` null for all three records.
- Spec `settings-layout.spec.ts` passed on desktop-1920 and ipad-landscape in the 251-pass run (log lines 183-195). The spec does not run on ipad-portrait, so that profile rests on the picture alone.

## 09. Panels menu fades its bottom edge (ipad-landscape) - pass (walked, scroll not walked)

- `rest-panels/ipad-landscape/gm/06-open-launcher.png` (viewed): the menu runs Play, Content, Settings (User settings, World Settings, Modules); "Modules" is dimmed at the bottom edge (y about 820). Step ok, `coveredBy` null. The walk has no step that scrolls the menu.
- Spec `scroll-fade.spec.ts` "the Panels menu on a landscape tablet": passed in the 251-pass run (log line 177); it asserts the bottom fade while items remain below and the top fade once scrolled.

## 18. Tour offer covers no empty-stage text (ipad-portrait) - pass (walked, tight)

- `gm-first-run/ipad-portrait/gm/12-see-tour-offer.png` (viewed, and the area around the card enlarged four times): the card stands at x 583-822, y 221-397 in the stage's bottom-right; the sentence "Choose a background in Scenes, then place tokens." sits at y about 210-219 and ends at x about 609, directly above the card's top-left corner. The enlarged crop shows the bottom of the letters about 1 to 2 px above the card edge: not covered, with almost no spare room. Step ok, `coveredBy` null.
- Spec `card-placement.spec.ts` "the tour offer card stands in the same corner and covers no part of the empty-stage sentence": passed on all five profiles (log lines 64, 75, 82, 88, 92).

## Invite card position (final build)

- `gm-first-run/desktop-1920/gm/17-dismiss-tour-hint.png` and `18-open-launcher.png` (viewed): "Invite your players" card at x 427-777, y 607-793, directly below the Open Scenes button (y 557-594). The stage is x 53-1345, so its centre is about x 699; the card's centre is about x 602, shifted about 96 px (6em at 16 px) left.
- `gm-first-run/ipad-portrait/gm/17-dismiss-tour-hint.png` (viewed): card at x 172-523, y 291-477, below Open Scenes (y 234-277); stage centre about x 443, card centre about x 347, again about 96 px left. No notice stack is on screen in these pictures, so the clearance of the stack is covered by the e2e suite only (`onboarding.spec.ts` passed in the 251 run), not by a picture.
