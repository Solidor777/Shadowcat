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
  MEASURED in run 48993186726 (same leg; the push run of the same commit passed it): after the GM's
  seek to 1185 s the element re-requested the whole file with no `Range` (`200`), then fired
  `seeking` seven times in 10 s and never `seeked`, `playing`, `ended` or `error`. It stayed unpaused
  at `readyState` 2, `networkState` 2, with `livePausedAt` null and `currentTime` sitting at each
  seek target, and the output was silent from the first read. So the element never finishes the
  seek. Each later `seeking` matches a hard seek by `syncElementPosition`, about every 2 s, because
  a stuck element drifts past the threshold. Unseparated: those repeated seeks restarting a seek
  that would have finished, and the engine stalling on the first one. A run that does not re-seek
  an element whose `seeking` is true separates them.

## Audio — a playlist stops at a track the server cannot time

- [Low, READ in the code, not reproduced] `handle_transport_locked` drops every `TrackEnded` report
  for an asset with no stored `duration_ms` (a failed transcode or an over-cap upload), so the
  playlist stays on that track, silent, until the GM presses Next. When the playlist document was
  deleted while its track played, the server refuses the advance instead, and each repeated report
  can show the sender one "no such playlist" notice.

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
- [Flake, UNSEPARATED] `stage.spec.ts` "the map fits the screen on load" failed once in a full
  loopback run and passed 4 of 4 alone. Two mechanisms are unseparated: the fit running before the
  stage's final size under full-suite load, and a resize after the fit that the fit does not follow.
- [Flake, UNSEPARATED] `live-roster.spec.ts` "a late joiner sees who is online" failed once in a full
  loopback run: after the player's page closed, the GM's presence badge still read "(online)" at the
  15 s limit. It passed 3 of 3 alone (`--repeat-each=3`). Unseparated: the closed page's socket
  close reaching the server late under full-suite load, and the presence timeout firing after the
  assertion's window.
- [Flake, UNSEPARATED] The vitest case `GameSettingsPanel.labels.test.ts` "every movement, grid,
  light, diagonal and easing choice shows a plain label" runs in about 0.7 s alone but passed the
  5 s default timeout (5.2 s) twice when `pnpm -r test` ran every package at once. Machine load is
  the likely cause; a slow render path in the panel is not excluded.
- [Flake, UNEXPLAINED] `combat-settings.spec.ts` (the line-142 step) and `lan-plain-http.spec.ts` (the
  line-77 step) failed in an earlier full run and passed first time, with no change, on the final
  tree. The original cause is unknown; they are not baselined.

## Combat tracker — narrow-width and current-turn limits

- [Low, MEASURED in an emulated slot] With the tracker forced to 168 px wide (a slot width set by
  style, not a sash drag; the side zone's default is at least 320 px), the root is 17 px wider than its
  box: the Notation field (about 185 px) does not shrink. The extra width scrolls sideways with the
  pinned header. Whether a real sash drag reaches this width is unverified.
- [Low, INFERRED] The current-turn row is scrolled into view only when the turn changes. A list region
  that shrinks later (for example a Float window opened at its default size) can leave the current row
  out of view until the next turn.

## E2E — the Windows HTTPS-First driver timed out once

- [Flake, UNSEPARATED] `https-upgrade-chromium.spec.ts` "HTTPS-First's 'Continue to site' reaches the
  plain-HTTP app" failed once on the Windows CI runner (run 48993181328): the PowerShell browser-UI
  driver hit its time limit (`spawnSync powershell.exe ETIMEDOUT`) with an empty last report. The
  pull-request run of the same commit passed it. Unseparated: a slow PowerShell start on the runner,
  and the driver waiting on a page element that never appeared.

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

## Dock — on iPad the User settings tab is not the visible tab after a launcher click (suspected)

- [Medium, UNDIAGNOSED — product defect not excluded] On an iPad profile with no other panel open,
  choosing User settings from the launcher leaves the Notes tab showing. Seen once while live-checking
  the label pass; not label related and not reproduced since. The crowding probe opened one panel per
  fresh page, so it does not exercise this path.
