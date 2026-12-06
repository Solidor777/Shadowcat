# Open Bugs

Currently open, confirmed-real defects. Deferrals belong in `TODO.md`, not here.

## UI state — an account with about 50 worlds can no longer save its theme or layout

- [Medium] Each world adds an entry of about 1.3 KB to the account's stored UI
  state, and the server refuses a save whose merged stored state passes 64 KiB (HTTP 422 "payload
  too large"). Past about 50 worlds every UI-state save is refused, so a theme change or a panel
  layout change is lost on reload. `SqliteRepository::delete_world` also leaves a deleted world's
  entry in every user's stored state, so deleted worlds still count. Seen on the CI runner, where
  one account creates every world of the ui-e2e suite (theme.spec PUT returned 422 at 65,902
  bytes); the e2e account fixture now clears each test's world entries so the suite does not
  depend on that limit. Owner decision (2026-12-06): prune a world's entries from every user's
  stored state when the world is deleted, and shrink the per-world entry.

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

## Assets — the sort labelled "Newest" lists the newest asset last

- [Low, UNDIAGNOSED — product defect not excluded] In the final UX walk (ipad-landscape, rest-assets)
  the asset query response lists a just-uploaded file last under the sort labelled "Newest", and the
  DOM order matches. Read from the response order and the DOM only; not tried with a second sort or a
  second asset, so the sort direction itself is unconfirmed. Because the listing is windowed (only
  tiles near the scroll window are attached), the newest tile is also absent from the DOM on a narrow
  panel, which stalled the walk's tap on it. Logged as final-walk-07 and final-walk-08 in
  `docs/ux-audit/ux-audit.md`.

## Notices — "It's X's turn" toast stays after the turn moves on

- [Low, UNDIAGNOSED — product defect not excluded] In the final UX walk (player-play, desktop-1920 and
  desktop-1366) the toast "It's Mock Hero A's turn!" is still on screen while the tracker reads
  "Mock Hero B's turn" or "Mock Foe's turn". Whether the toast has no close timer or a newer turn
  fails to replace it is not read from the code. Logged as final-walk-05 in
  `docs/ux-audit/ux-audit.md`.

## Dock — on iPad the User settings tab is not the visible tab after a launcher click (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On an iPad profile with no other panel open,
  choosing User settings from the launcher leaves the Notes tab showing. Seen once while live-checking
  the label pass; not label related and not reproduced since. The crowding probe opened one panel per
  fresh page, so it does not exercise this path.
