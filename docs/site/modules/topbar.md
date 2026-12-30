# topbar

## Purpose

The top bar: world identity, the launcher menu (opening panels), and live user
presence.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `topbar:topbar` | `shadowcat.surface:topbar` | `TopBar` | — |
| `topbar:history` | `shadowcat.panel` | `HistoryPanel` | History, group Play, every role |

## Components

- `TopBar.svelte` — the bar itself.
- `LauncherMenu.svelte` — panel launcher (opens/focuses panels via
  `ctx.panels`).
- `Presence.svelte` — who's connected.
- `HistoryPanel.svelte` — the list of your own changes.

## Undo and redo

Every role has **Undo** and **Redo** in the top bar. They are greyed out when
there is nothing to undo or redo. The shortcuts are Ctrl+Z for undo and
Ctrl+Shift+Z or Ctrl+Y for redo; on Apple devices Cmd takes the place of Ctrl.
They follow the letter on your keyboard, and can be changed under
**Settings → Shortcuts**. A text field keeps its own undo.

The **History** panel lists your changes, newest first, with their time. A line
marks where you are; the changes above it have been undone. Choose a change to
go to the state just after it, or **Start** to undo everything listed.

Pulling from a template, reverting a copy and pushing to copies are changes in
the list like any other. A push is one change however many copies it updates:
undo takes every copy back, and redo pushes again.

Deleting assets or an asset folder is one change. Undo brings the files back from
the server's trash. Once they are gone for good a notice says so. With the trash
turned off, deleting files adds no change to the list.

The history holds your last 100 changes in the open tab. Reloading the page or
leaving the world empties it. When something cannot go back exactly as it was,
or an undo is refused, a notice says why.

## Live player list

The top bar shows one round badge per member of the world. A badge shows the
member's avatar when they have one, otherwise the first letter of their name on
their chosen colour. A small dot on the badge shows whether the member is
connected: green for online, grey for offline. The dot is hidden for a member
whose state is not known yet. Hovering a badge shows the member's name, followed
by their pronouns in brackets when they have set any, for example "Ana
(she/her)". The badge's accessible label uses the same text and adds "online" or
"offline".

The list is live:

- On joining a world, the server tells the client who is already online, so a
  player who connects late sees correct dots at once. After a reconnect the
  list is rebuilt from the new snapshot, and a member the snapshot does not list
  shows offline.
- When someone connects or disconnects, their dot changes at once.
- When a member changes their colour, pronouns or avatar in
  **Settings → Profile**, every connected member sees the new colour and avatar
  at once, with no reconnect.

- When a member is added to the world while you are connected (the GM seats
  them, or they accept an invite), they appear in the list at once, with no
  reconnect. Their dot shows offline until they connect.

## Contracts & seams

- **Requires** `shadowcat.surface:topbar` (from core-ui) and `shadowcat.panel`.
  Depends on `core-ui ^0.1.0`.
- Reads `ctx.undo` for the buttons, the shortcuts and the history panel.
- Reads `ctx.panels` (the panel bridge) for the launcher.
- Reads `ctx.tours.busy()` so the "Invite your players" card waits while a tour offer
  is showing or a tour is running, and shows once the tour is answered, skipped or
  finished.
- Reads `ctx.members`, `ctx.presence` and `ctx.memberProfiles` for the player
  list. The shell fills `presence` from each `Welcome`'s `online_users`
  snapshot plus `presence` frames, and `memberProfiles` from the roster read
  plus `member_profile` frames (see the [wire protocol](/protocol)).

## Pointers

- Source: `src/modules/topbar/`
- API: [`@shadowcat/module-topbar`](/api/ts/modules/_shadowcat_module-topbar.html)
