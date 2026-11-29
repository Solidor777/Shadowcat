# Open Bugs

Currently open, confirmed-real defects. Deferrals belong in `TODO.md`, not here.

## Stage — the map and tokens stay undrawn until the first tool click

- [High, CAUSE READ, ORIGIN UNKNOWN] On load, the stage shows only the grid; the map image, tokens and
  regions appear after the first tool click. Measured in headed Chromium on a real GPU and in
  headless Chromium and WebKit at desktop 1920, iPad and Android tablet sizes; a 10px resize blanks
  the iPad WebKit stage again. Read: the render engine repaints only when its dirty flag is set and
  every performance preset has `idleSkip: true`; map and token textures finish loading inside
  `PixiBackend` after the first frame on a path that never sets the flag. Measured: with idle-skip
  off the map draws with no click. Whether this branch introduced it is not yet known.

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

## UX audit — chat tabs have no arrow-key movement

- [Low, CONFIRMED] The chat channel filters carry `role="tab"` but have no arrow-key movement and no
  roving tabindex, which the tab pattern requires; keyboard users tab through every filter.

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

## Floating panels — dockview writes `aria-level` onto panels to order them

- [Minor, CAUSE READ, OWNER DECISION] The vendored dockview-core overlay (`AriaLevelTracker`) sets
  `aria-level` on floating panel containers and reads it back for z-order, so screen readers hear a
  heading level on a non-heading. A fix either moves z-order to Shadowcat's own state or patches the
  vendored crate; owner decision batch item.

## Settings — a mod's languages are not listed, and a bad language code crashes the panel

- [Medium, MEASURED] Settings reads the language list once when it mounts, which on a normal load is
  before external modules register, so a language a mod adds (for example `fr`) never shows in the
  language list until the user leaves and re-enters the world. When Settings does mount after such a
  mod, a malformed code (`en_@@`) makes `Intl.DisplayNames` throw a `RangeError` in the language
  list and the whole Settings panel crashes (its tab disappears; the panel host logs
  `panel "settings:panel" crashed`). Measured in headless Chromium on the release build with a fixture
  module loaded from outside the repo. The crash handling is an owner decision item; the missing list
  update is a defect either way.
