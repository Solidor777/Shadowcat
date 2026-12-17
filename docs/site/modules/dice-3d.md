# dice-3d

## Purpose

A roll tumbles across the stage in 3D and lands showing exactly the result the server
rolled, on every recipient's screen. Contributes a transparent WebGL overlay canvas into
the stage's `STAGE_OVERLAY_CONTRACT` surface; the physics/rendering runtime (`three` +
`@dimforge/rapier3d-compat`) loads lazily on the first roll and never loads at all on a
device with 3D dice turned off.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `dice3d:overlay` | `shadowcat.stage-overlay` | `DiceOverlay` | — |
| `dice3d:appearance` | `shadowcat.settings-section` | `DiceAppearance` | category `appearance` |

## Components

- `DiceOverlay.svelte` — the overlay canvas: mounts/resizes with the stage, subscribes to
  the document store directly for new rolls, and manages the tumble queue.
- `DiceAppearance.svelte` — the "3D dice" section of the Appearance settings: a dice color and a
  number color (each with a "Use theme" button that falls back to the theme's accent and text
  colors) and a material (Plastic, Metal or Glass). The choice is stored on this device only
  (`readDice3DSettings`/`writeDice3DSettings`) and applies to every user of the device. A roll
  thrown after a change takes the new look; dice already on the table keep theirs.
- `DiceEngine.ts` — the `three`/`rapier3d-compat` runtime: physics stepping, settle
  detection, and the label-texture remap that makes the up-face always show the server's
  result (`remapFaces.ts`).
- `geometry.ts` — the per-shape convex geometry (vertex cloud + oriented physical faces)
  shared by the visual mesh, the physics collider, and the up-face normal table.

## Contracts & seams

- **Provides** `shadowcat.stage-overlay` (multi cardinality).
- **Requires** `shadowcat.settings-section` for the appearance section.
- `DiceEngine.setAppearance(look)` (also the `color`, `labelColor` and `material` constructor
  options) sets the look of the dice thrown next. Plastic is the default look. Metal is fully
  metallic with roughness 0.2, and glass has roughness 0.1 and a body filled at 0.3 opacity with
  an opaque number, so the die is see-through and the number keeps its contrast. Metal and glass dice
  reflect a small built-in room environment, built on the first throw of such a die.
- Subscribes directly to `AppContext.documents` for `message` documents carrying
  `roll_embed`/`table_draw` segments; no dependency on `chat-card`.
- `AppContext.dice3d.roll(outcome, rollId)`/`.clear()` — a late-binding bridge
  (`Dice3DBridge`) a system module can call even before the overlay has mounted.
- Reads `DieRecord.kind` (the server's authoritative face space) to pick which physical
  shape to render; a roll stored before this field existed renders no 3D dice for it.

## Pointers

- Source: `src/modules/dice-3d/`
- API: [`@shadowcat/module-dice-3d`](/api/ts/modules/_shadowcat_module-dice-3d.html)
