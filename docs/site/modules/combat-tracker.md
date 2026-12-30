# combat-tracker

## Purpose

The default combat tracker panel: combats for the viewed scene behind an
encounter switcher, ordered combatant rows, a two-line header (reset
initiative, encounter label, tracker configuration; create, roll NPCs, round
label, roll all, sort, delete), a bottom bar of clock steps (previous round,
previous turn, start or end combat, next turn, next round), add/remove/hide/
reorder, per-row initiative rolls, resource editing, and a "your turn" notice
badge. The GM can give any combatant the turn with **Set turn** in its row menu.
After turns were given by hand, next turn keeps the round and next round gives a
turn only to those who have had none in it. Removing a combatant, or deleting its token or actor, takes the creature out of
the fight. Effects stored on a deleted token or actor go with it. Effects on
others that count its turns follow the combat's **Effect timing** setting: Turn
deletes them; Initiative keeps them and counts them down each time the order
passes the initiative the creature had (without one they are deleted). Undoing
the delete brings all of it back. Players see only the round label, the encounter label and their own
end-turn button. Pure presentation over `AppContext.combat`/
`ctx.documents`/`ctx.chat`/`ctx.panels`/`ctx.hooks` — replaceable by any
system or community module contributing its own `shadowcat.panel`.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `combat-tracker:panel` | `shadowcat.panel` | `CombatTrackerPanel` | order 2, icon `combat`, labelKey `combatTracker.tab`, launcher-closed |

## Components

- `CombatTrackerPanel.svelte` — scene scoping, the selected encounter, and row
  composition (`CombatHeader` + `CombatantRow` + `AddCombatants` + `CombatBottomBar`), plus
  pointer-drag (the shared `createDragController` from `@shadowcat/core`) and Alt+arrow
  keyboard reordering.
- `CombatHeader.svelte` — the encounter switcher, reset initiative and delete
  encounter (both confirmed), tracker configuration (opens the game-settings
  panel on its combat section), and the roll-all-NPCs / roll-all-combatants
  buttons. A right click or long press on the header offers Delete encounter.
- `CombatBottomBar.svelte` — the clock steps gated by `CombatAffordances`;
  End combat is confirmed.
- `IconButton.svelte` — a 44px icon button with a long-press name.
- `CombatantRow.svelte` — one combatant or event row: name/conditions,
  initiative, per-resource cells (tracked stepper, mirror read-only, error
  glyph), and GM-only hide/remove/drag controls. The row menu (right click, long press or
  menu button) has Set turn for the GM, greyed while the encounter is not running or
  the turn is already theirs; event rows have no menu entry for it. The row menu's Group entry (GM, only while the
  combat has a group) opens a picker with "No group" and every group.
- `GroupList.svelte` — the GM's group list above `AddCombatants`: one line per group with
  its colour, a name field (saved on Enter or leaving the field; an empty name restores
  the old one) and a confirmed Delete, also offered by a right click or long press on the line. Deleting a group keeps its members in the combat.
- `AddCombatants.svelte` — adds the current token selection and authors
  one-off events (name, lifespan, message, hidden).
- `model.ts` — pure helpers: `rowsFor`, `moveInOrder`, `rollTargets`,
  `npcRollTargets`, `firstChannel`, `formatResource`.
- `turnBadge.ts` — the launcher badge, lit for the viewer's own turn only.

## Contracts & seams

- **Requires** `shadowcat.panel`; depends on `core-ui ^0.1.0`.
- Reads/writes through `AppContext.combat` (`CombatApi`) — every clock/roll/
  resource action dispatches a server-authorized intent; document-helper
  methods (create/add/remove/setHidden/reorder/setInitiative/setGroup/renameGroup/deleteGroup) write directly.
- Listens to `combat:turn-start`/`combat:turn-end`/`combat:end` hooks to
  drive the launcher badge.

## Pointers

- Source: `src/modules/combat-tracker/`
- API: [`@shadowcat/module-combat-tracker`](/api/ts/modules/_shadowcat_module-combat-tracker.html)
