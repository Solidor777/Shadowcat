# Open Bugs

Currently open, confirmed-real defects. Deferrals belong in `TODO.md`, not here.

## Audio — after an unranged `200` restart, WebKit on Linux plays the element but produces no sound

- [Medium, UNDIAGNOSED — product defect not excluded] In the `long-audio-https-webkit` leg on
  Linux CI, a run ended with the track's `<audio>` element neither paused nor ended at the last
  slot (server position 1194.9 s), yet silent. The earlier reading that the server entry was
  frozen was a misreading: the position read at the end of the 10 s settle with `pausedAt` null.
  The remaining question is whether the element's output reaches Web Audio after the engine
  restarts the stream with a full unranged `200`: either WebKit's GStreamer backend or a
  `MediaElementSource` detaching can produce it, and no measurement separates them. The spec now
  records the element's event log (`play`, `playing`, `seeked`), the `livePausedAt` value per
  read and the traffic start time, so a CI run can answer five open points: `livePausedAt` null
  or not, the event log after `seeked`, network state and `readyState`, event times against
  traffic, and a passing baseline run for comparison. The engine-specific allowance recorded in
  `CLOSED_BUGS.md` covers only the early end and the unranged restart, not silence.

## Flaky tests — three Playwright specs

- [Flake, UNSEPARATED] `chat-bubbles.spec.ts` failed once in a full run (the uploaded asset's
  `asset-tile` count stayed 0 for 15 s after the upload) and passed 3 of 3 alone and in every other
  run. Two mechanisms are unseparated: the upload finishing late under full-suite load, and the
  asset grid's virtual window mounting no row before its first geometry read (the grid gained
  `contain: size` and an items-change re-measure the same day). The trace of the failing run is in
  that run's `test-results` folder until the next run overwrites it.
- [Flake, UNSEPARATED] `levels.spec.ts`'s compound-region authoring press sometimes finds the
  region-create control not committed after a part is added. Three mechanisms are unseparated: no
  active scene at the press (the press does nothing, a user-visible no-op), the compound flag not
  armed at release, and the hit target changing between the actionability check and the press.
  A retry-until-pass edit was rejected because it hides which mechanism fails. `combat-settings.spec.ts`
  has a load-dependent flake of its own that was not reproduced without a run. Both need an
  end-to-end runner that instruments the three mechanisms, loops the combat-settings spec, and
  fixes the product if one is a race.

- [Flake, UNSEPARATED] `combat-tracker.spec.ts` failed once in a repeat-each run at the world re-entry
  click (the button named for the world, after Leave world); 8 of 8 later repeats and the full runs
  passed. Cause not found.
- [Flake, UNEXPLAINED] `combat-settings.spec.ts` (the line-142 step) and `lan-plain-http.spec.ts` (the
  line-77 step) failed in an earlier full run and passed first time, with no change, on the final
  tree. The original cause is unknown; they are not baselined.

## Upstream — dockview-core `onDidPopoutGroupPositionChange` populates `screenY` from `window.screenX`

- [Low, UPSTREAM — routed around] In the vendored `dockview-core` popout wiring
  (`DockviewComponent`'s `onDidWindowMoveEnd` listener inside `addPopoutGroup`), the
  `_onDidPopoutGroupPositionChange` emitter fires with `screenX: window.screenX,
  screenY: window.screenX` — the payload's `screenY` is a copy of `screenX`, never the
  window's real vertical position. Any consumer reading the event payload persists a
  corrupt Y coordinate. Shadowcat never consumes the payload:
  `DockviewEngine.#handlePopoutGeometryChange` reads geometry from the popout entry's
  own window (`DockviewApi.getPopouts()` match on the group →
  `screenX`/`screenY`/`innerWidth`/`innerHeight`, the same four fields
  `PopoutWindow.dimensions()` reads). If the upstream defect is fixed, no Shadowcat
  change is needed; if the event payload is ever consumed here, re-verify against the
  vendored source first.

## UX audit — map background disappears between set-grid-size and choose-wall-tool (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On the iPad profiles the viewed scene shows tan background tiles
  through set-grid-size, then only a dark empty grid after the wall tool is chosen, although the two
  preceding actions were blocked. A "No background" tap that fell through or a stage re-render on
  scene view are possible causes. Report id gm-scene-prep-BUG-01 in `docs/ux-audit/ux-audit.md`.

## UX audit — combat tracker status text "Current turn" ends without a name (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] After Start the summary reads "Round 1
  Current turn" with no name on every profile; combatants are also listed as "Unnamed". Report id
  gm-session-combat-audio-BUG-02 in `docs/ux-audit/ux-audit.md`. Seen again in the player
  cycle as player-play-BUG-04.

## UX audit — end-my-turn not yet confirmed for a seated player (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] App-placed tokens are linked and resolve
  their owner through their actor by design; the walk seed never set the actor's owner, which is
  now fixed, so a combatant added from an owned token is stamped with that owner. Whether the
  player then sees the turn indicator and the end-my-turn control is unconfirmed until a combat
  walk reaches a player's turn (begin-combat never completed in the walk). Report id
  player-play-BUG-02 in `docs/ux-audit/ux-audit.md`. Approved for fixing.

## UX audit — Present to players changes the note's Default access (suspected)

- [Low, UNDIAGNOSED — product defect not excluded] Default access reads "No access" before
  "Present to players" is pressed and "Can view" after, with no message saying so. It may be
  intended. Report id player-play-BUG-03 in `docs/ux-audit/ux-audit.md`.

## UX audit — dragging a player's own selected token returns "No route to that point." (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] The token stayed in place and the toast
  appeared. The walk script's drag target may have been an unroutable cell (walls are visible),
  so this is unconfirmed. Report id player-play-BUG-05 in `docs/ux-audit/ux-audit.md`.

## UX audit — tablet chat composer textarea is squeezed

- [Medium, CONFIRMED] On tablet the chat panel is about 320px wide, and the composer's textarea is
  squeezed into a narrow column. The composer row layout is owner item player-join-02 in
  `docs/ux-audit/ux-audit.md`.

## UX audit — tablet audio "Listen as" select overruns the panel edge

- [Low, CONFIRMED] On the android-tablet profile the audio panel's "Listen as" select runs past the
  panel's right edge.

## UX audit — ipad-portrait player-play walk: select-foe blocked, add-foe skipped, no feedback after advance

- [Low, UNDIAGNOSED — product defect not excluded] On ipad-portrait the player-play walk's
  select-foe step is blocked (the cell is off screen), add-foe is skipped, and advance-to-hero-a
  gives no feedback. The cause may be the walk script or the product layout at that width.

## Dock — on iPad the User settings tab is not the visible tab after a launcher click (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On an iPad profile with no other panel open,
  choosing User settings from the launcher leaves the Notes tab showing. Seen once while live-checking
  the label pass; not label related and not reproduced since. The crowding probe opened one panel per
  fresh page, so it does not exercise this path.

## Combat — Previous round is refused after history has dropped records

- [Low, CONFIRMED — owner call] `CombatHistoryEngine.dropped` counts records the retention cap has
  removed. Once it is above zero, a Previous round that would land on the oldest retained record is
  always refused (`RewindUnreachable`), because no per-record round-start mark exists to prove the
  run starts there. The two ways out: accept the refusal, or store a round-start mark on each record.
