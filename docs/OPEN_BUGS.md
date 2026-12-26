# Open Bugs

Currently open defects. An entry says when its failure was seen but not reproduced, or its cause is
inferred. Deferrals belong in `TODO.md`, not here.

## Presence — a quick reconnect can leave a member shown offline

- [Low, KNOWN ISSUE, accepted by the owner; READ in the code, not reproduced] `handle_socket` changes the presence count and broadcasts the
  `Presence` frame in two steps. When a member's last connection closes at the same moment a new one
  opens, the "offline" frame can go out after the "online" one, and other clients show the member offline
  until that member's next transition, their own reconnect or a broadcast lag.

## Eviction — a socket can close without the `evicted` frame

- [Low, MEASURED: 2 of 60 runs of the `eviction` test file, in `timed_world_delete_removes_asset_dir_and_room`; cause READ in the code]
  `Room::evict_all` and `Room::revoke` raise the eviction count and then broadcast the `Evicted` frame. A
  connection whose sending loop is just finishing another frame (its own `Presence` after joining) compares
  the count at the top of the loop and closes before it reads the queued `Evicted` frame. Access ends as it
  must, but the browser is not told why, and the test fails with "timed out waiting for frame of type
  evicted".

## Effects — an effect marked unreadable is still sent to everyone who can read its host

- [Medium, READ in the code, not reproduced] An `effect` embedded under an actor, an item or a token's
  actor copy can carry `permissions.default: none`. The combat expiry notice treats that as secret
  (`EffectRef::default_readable`, `effect_is_public`) and keeps the effect out of the public note. The
  per-recipient filter does not: `filter_properties` recurses into embedded children only to strip their
  `gm_only` fields and never withholds a child, so the effect's name, `engine` and `system` reach every
  reader of the host, and `listEffects` in `@shadowcat/ui-kit` lists it. No shipped screen creates an
  effect, so this needs a GM or a tool to write one. The combat design records that an embedded child
  cannot be removed from a reader's copy without renumbering its siblings, so a fix either hides the
  child's content in place or settles that an effect's own permissions are not a visibility control.
  The update path (`filter_command`) was not read.

## Combat tracker — narrow-width and current-turn limits

- [Low, MEASURED in an emulated slot] With the tracker forced to 168 px wide (a slot width set by
  style, not a sash drag; the side zone's default is at least 320 px), the root is 17 px wider than its
  box: the Notation field (about 185 px) does not shrink. The extra width scrolls sideways with the
  pinned header. Whether a real sash drag reaches this width is unverified.
- [Low, INFERRED] The current-turn row is scrolled into view only when the turn changes. A list region
  that shrinks later (for example a Float window opened at its default size) can leave the current row
  out of view until the next turn.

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

## Reconnect — a burst of offline edits is overtaken

- [Medium, MEASURED in real Chromium and Firefox; accepted by the owner] A client that made about 100 edits while disconnected
  sends them from its offline queue after it reconnects, but the new connection starts handling live
  messages before the server has read the queued ones. Readings: no run at 1 or 5 edits, practically every run at
  a 100-edit burst. Queued edits can then land after newer live changes, and the client can show the
  "undone" notice for edits that were kept.

## Combat tracker — a deleted group's id can outlive the group

- [Low, READ in the code, not reproduced] `CombatController.deleteGroup` clears the group id only on the members the deleting client holds.
  A member that client never received keeps an id that names no document, and `rollTargets` tests
  the id's truthiness, not that the group exists. "Roll all" and "Roll NPCs" then send the dead id,
  `CombatRoll` answers `CombatError::NotFound` for the whole intent, and every other roll in the batch is
  refused too. A single-row roll still works. Needs a GM whose client missed a member, or two GMs.

## Notices — a forced sign-out leaves them on the sign-in screen

- [Low, READ in the code, not reproduced] `App.svelte` clears the notice list only when the route is `login`. When the session ends for
  another reason (an admin resets the password, the account is deleted) the sign-in screen can appear on the
  `worlds` route and the previous user's warning stays on it and on the world list the next user
  signs into. "Log out" works; this is the other way out. Seen on a shared tablet only by reading.

## Realtime — a join racing the release of an emptied room

- [Low, READ in the code, not reproduced] `handle_socket` takes the room from the registry, but counts the connection in
  `RoomStats::connections` only after its role read and `reseed_world_config`. If the last counted
  connection closes in that window, `RoomRegistry::reap_if_empty` removes the room, and the joiner keeps
  running on a room the registry no longer holds. `evict_member` and `evict_user` reach only the
  registry's room, so a later removal, demotion or password reset never reaches that connection,. Needs a player with two tabs timing a join against a close.

## Modules — switching modules on and off in an open tab

- [Low, INFERRED from one picture and the code] After a change in the module manager the GM's tab can reload
  its modules twice at once and show "Module X failed to load: already added".
- [Low, READ in the code, not reproduced] A module that was switched off and never loaded keeps its old
  "failed to load" status entry until the page is reloaded.

## Settings — the section button names the wrong section at the end of a page

- [Low, SEEN in a browser] On a narrow settings panel, the last section of a page can be too short to reach the top of
  the scroll area. The button above the page then names the section before it: "Backups › World" while the Server
  section is on screen. `SettingsLayout` (`shownSection`).

## Panels — a dragged divider can come back a few pixels off

- [Low, SEEN in a browser] After the divider between two stacked panels is dragged, a reload can move it: 409 and 519 px
  came back as 407 and 521 px after a drag in 10 px steps. Cause (read, not tested):
  `#handleGroupDimensionsChange` divides the upper group's new height by a sum that holds the lower group's height from
  one pointer step earlier, so the saved share is inexact. A faster drag gives a larger step.

## Panels — docking on the left

- [Medium, SEEN in a browser at 1280 px wide] Docking a panel on the left, by its menu or by a tool, squeezes the panels
  docked on the right to 100 px, so the chat cannot be read until the edge is dragged back.

## Audio — listening as a token

- [Low, READ in the code, not reproduced] The token chosen in "Listen as" is not sent again after the connection drops and
  comes back.

## Dice — the dismiss button after a roll during a touch drag

- [Low, SEEN once in a browser test, cause unknown] When a roll landed while a token was being dragged by
  touch, the dice dismiss button was missing after the dice had settled.

## Audio — scene background sounds

- [Low, READ in the code, not reproduced] A soundboard that is on the background list of two scenes is treated as playing while
  any one of its sounds has an entry (`background::sync`). When only some of its sounds were playing in the first scene (the rest did
  not fit under 16, ended or were stopped), activating the second scene starts none of the rest, and no
  notice is sent.
- [Low, READ in the code, not reproduced] A background sound left out by the 16-sound limit does not start when a slot frees up:
  `background::sync` starts an item only when it is new on the list or the scene changed, so removing another
  item leaves the left-out one silent until the scene is activated again.
- [Low, READ in the code, not reproduced] The "did not fit" notice goes only to GM connections. When a player is the first into an emptied world,
  no GM is connected, the notice is sent to nobody, and a GM who joins later is never told. Needs more than 16
  background sounds.
- [Low, READ in the code, not reproduced] Deleting the active scene does not stop its background sounds. `Room::background_before`
  watches only updates of the world settings and the active scene, so they play on until another scene is
  activated or the GM stops them. No client screen deletes a scene; a module or a direct request can.
- [Low, READ in the code, not reproduced] A late listener can miss the last track of a deleted playlist. A finished track nothing follows is
  dropped after twice its length plus the effect wait (`kept_for_a_time`), also for a listener who is still
  on the track before it. Needs the GM to delete the playlist, or switch it to a soundboard, while the last track
  plays and a player to be a track behind.
- [Low, READ in the code, not reproduced] In a sequential or shuffle playlist of effects, a listener whose files load slowly falls
  further behind with each effect, and `forget_unheard` can drop a record before that listener starts it, so the
  end of one effect is cut and a later one is not heard.
- [Low, MEASURED in the builder's live run] Pressing Next by hand several times inside a long fade leaves more than two fading tails sounding at
  once; the two-at-most rule holds only for a playlist that moves on by itself.
- [Low, READ in the code, not reproduced] A listener who turns Loop on for a playing streamed track can keep a gap at every repeat. `engine.ts`'s `#loadLoop` fetches the whole file a second time to swap in a buffered loop; if that second download fails the error is dropped, the streaming player is never replaced by the gapless buffered loop and is not retried, so that listener's copy repeats through the streaming element with a short gap at each end. Other listeners are unaffected.
- [Low, READ in the code, not reproduced] After a GM presses Stop, every listener still hears the stopped track's fade-out tail for up to that track's fade-out length. `engine.ts`'s `#letGo` is called with no cap for a Stop, so the tail runs its whole fade before the player is disposed.
- [Low, READ in the code, not reproduced] When a GM drags the Now slider on a track that has just replaced another, a listener who is still hearing the previous track (it has not yet reached the new one) does not jump: `engine.ts`'s `#refresh` only records the seek position on the waiting entry, and the position applies when that listener's new track starts.
- [Low, READ in the code, not reproduced] If a world has no audio-state document, the 250 ms audio sweep logs the warning "audio sweep failed" four times a second while anyone is in the room; nothing recreates the document. No ordinary step is known to leave a world in that state. `plan_advance` returns `NoAudioState` for such a world, `Room::sweep_audio` passes the error up, and `spawn_audio_sweep` logs it on every tick while anyone is in the room.

## Dock — the tab strip is wider than a 390 px screen

- [Low, READ in a review and seen in a picture; not re-measured] At 390 px the tab strip is wider than the screen and has no scroll of its own; bringing a tab that is
  off screen into view shifts the page sideways.

## Dice — the 3D overlay and its banner

- [Low, INFERRED from the code] Rolls made while the tab is hidden pile up: the overlay's throw advances from `requestAnimationFrame`
  and chained timers, which a hidden tab pauses or throttles, and nothing handles `visibilitychange`. On return
  the backlog plays roll after roll.
- [Low, INFERRED from the code] A roll made while a panel is being dragged appears late. The throw plan restarts on every resize, so a
  resize on every frame keeps it from finishing until the drag ends.
- [Low, INFERRED from the code] A recalculation inside the 2.5 s result-banner hold clears the dice early: `dequeueRoll` removes every
  active entry with the roll id, so the first play's timer removes the recalculated play's entry too and clears the
  banner while the second throw is still running.
- [Low, SEEN in pictures] The word "Target" in the result banner's emblem is 7 px (`.emblem-label`), the smallest text in the product and hard to read on a
  tablet.
- [Low, INFERRED from the code] The success ribbon's text uses `--on-danger` on `--success` (`ResultBanner.svelte`'s `.success` rule). There is
  no on-success token, so a theme whose success colour is light with a light on-danger colour gives unreadable
  text. The three built-in themes are fine.

## Tests — a server test leaves folders in the source tree

- [Low, MEASURED] A server test run creates empty per-world folders under `src/server/assets/` (five new ones after one
  `gate:push` run; no `.tmp` files were found there). With an in-memory database and no `assets_dir`,
  `Config::assets_path` falls back to `./assets` relative to the test's working directory, so any such test that
  uploads writes into the source tree. The test that does it has not been identified.

## Tests — `test:scripts` times out under CPU contention

- [Medium, MEASURED; cause INFERRED] `pnpm gate:commit`'s `test:scripts` step intermittently fails a 60 s test timeout while other builds run on the same machine, on a different test each time (seen on `git-sequencer-state.test.mjs` and others). Three gate failures in one session, then a pass. The failing test passes alone in about 6 s and on a rerun of the gate. Inferred cause: contention from other builds running at the same time; competing causes were not excluded.
