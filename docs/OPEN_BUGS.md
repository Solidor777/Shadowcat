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

## UX audit — map background disappears between set-grid-size and choose-wall-tool (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On the iPad profiles the viewed scene shows tan background tiles
  through set-grid-size, then only a dark empty grid after the wall tool is chosen, although the two
  preceding actions were blocked. A "No background" tap that fell through or a stage re-render on
  scene view are possible causes. Report id gm-scene-prep-BUG-01 in `docs/ux-audit/ux-audit.md`.

## UX audit — the 3D dice overlay swallows taps while a roll tumbles and for 2.5 s after it settles

- [Medium] While a roll tumbles, and for 2.5 s after it settles, a transparent full-stage dismiss
  button covers the stage and swallows taps meant for tokens and tools; nothing visible says it is
  there. The black die itself is fixed (see CLOSED_BUGS). Report id player-play-BUG-01 in
  `docs/ux-audit/ux-audit.md`: the check run still records GM select-hero steps blocked by
  `button.dice3d-dismiss` right after a player's roll. A narrower layer (pass taps through, with
  a small visible close control) changes an interaction pattern, so it waits for the owner.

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
