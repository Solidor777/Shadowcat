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

## Flaky tests — two Playwright specs

- [Flake, UNSEPARATED] `levels.spec.ts`'s compound-region authoring press sometimes finds the
  region-create control not committed after a part is added. Three mechanisms are unseparated: no
  active scene at the press (the press does nothing, a user-visible no-op), the compound flag not
  armed at release, and the hit target changing between the actionability check and the press.
  A retry-until-pass edit was rejected because it hides which mechanism fails. `combat-settings.spec.ts`
  has a load-dependent flake of its own that was not reproduced without a run. Both need an
  end-to-end runner that instruments the three mechanisms, loops the combat-settings spec, and
  fixes the product if one is a race.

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

## UX audit — Settings panel does not scroll, so account, Members and invite controls cannot be reached

- [High] The Settings panel body is about 4,478 px tall inside a 308 px container and a wheel
  changed no `scrollTop` (measured on desktop-1920, desktop-1366 and android-tablet). Controls
  past the fold cannot be reached. The same defect clips the docked panels and the Audio panel.
  Report id gm-first-run-BUG-01 in `docs/ux-audit/ux-audit.md`. Approved for fixing.

## UX audit — map background disappears between set-grid-size and choose-wall-tool (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On the iPad profiles the viewed scene shows tan background tiles
  through set-grid-size, then only a dark empty grid after the wall tool is chosen, although the two
  preceding actions were blocked. A "No background" tap that fell through or a stage re-render on
  scene view are possible causes. Report id gm-scene-prep-BUG-01 in `docs/ux-audit/ux-audit.md`.

## UX audit — large black hexagon appears on the map after Roll all and stays after combat ends (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] After Roll all, a solid black hexagon
  covers tokens and grid on every profile and remains through combat end, audio and pause. It may
  be a 3D dice overlay that fails to render or is never dismissed, or a WebGL artefact of the test
  browsers; verify on a real GPU. Report id gm-session-combat-audio-BUG-01 in
  `docs/ux-audit/ux-audit.md`. Seen again in the player cycle as player-play-BUG-01 (the
  hexagon stays after a player's roll, darkens the stage and a GM tap lands on its dismiss
  button). Approved for fixing.

## UX audit — combat tracker status text "Current turn" ends without a name (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] After Start the summary reads "Round 1
  Current turn" with no name on every profile; combatants are also listed as "Unnamed". Report id
  gm-session-combat-audio-BUG-02 in `docs/ux-audit/ux-audit.md`. Seen again in the player
  cycle as player-play-BUG-04.

## UX audit — tokens and combatants placed through the app carry no owner, so "Center on my token", end-my-turn and "See as" cannot work (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] "Center on my token" stays greyed for a
  player who has a token, and the GM's "See as" list offers no player. Inferred from source, not
  seen on screen: tokens and combatants placed through the UI have no owner, so the "mine" lookup
  is empty. Report ids player-character-BUG-01 and player-play-BUG-02 in
  `docs/ux-audit/ux-audit.md`. Approved for fixing.

## UX audit — Present to players changes the note's Default access (suspected)

- [Low, UNDIAGNOSED — product defect not excluded] Default access reads "No access" before
  "Present to players" is pressed and "Can view" after, with no message saying so. It may be
  intended. Report id player-play-BUG-03 in `docs/ux-audit/ux-audit.md`.

## UX audit — dragging a player's own selected token returns "No route to that point." (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] The token stayed in place and the toast
  appeared. The walk script's drag target may have been an unroutable cell (walls are visible),
  so this is unconfirmed. Report id player-play-BUG-05 in `docs/ux-audit/ux-audit.md`.
