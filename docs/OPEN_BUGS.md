# Open Bugs

Currently open defects. An entry says when its failure was seen but not reproduced, or its cause is
inferred. Deferrals belong in `TODO.md`, not here.

## Presence — a quick reconnect can leave a member shown offline

- [Low, KNOWN ISSUE, accepted by the owner; READ in the code, not reproduced] `handle_socket` changes the presence count and broadcasts the
  `Presence` frame in two steps. When a member's last connection closes at the same moment a new one
  opens, the "offline" frame can go out after the "online" one, and other clients show the member offline
  until that member's next transition, their own reconnect or a broadcast lag.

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
