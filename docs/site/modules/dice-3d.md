# dice-3d

## Purpose

A roll tumbles across the stage in 3D, seen from straight above through a very wide lens, and
lands showing exactly the result the server rolled, on every recipient's screen. Contributes a transparent WebGL overlay canvas into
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
- `DiceEngine.ts` — the `three`/`rapier3d-compat` runtime: the out-of-sight physics run,
  the replay of its recorded motion, and the label-texture remap that makes the top face
  always show the server's result (`remapFaces.ts`). `restPose.ts` holds the rest-pose checks
  (flat on a face, laid flat beside the others) and `underline.ts` the rule for which labels get
  an underline. `labelLayout.ts` fits each number, and its underline, inside its face.
- `geometry.ts` — the per-shape convex geometry (vertex cloud + oriented physical faces)
  shared by the visual mesh, the physics collider, and the up-face normal table.

## Contracts & seams

- **Provides** `shadowcat.stage-overlay` (multi cardinality).
- **Requires** `shadowcat.settings-section` for the appearance section.
- `DiceEngine.setAppearance(look)` (also the `color`, `labelColor` and `material` constructor
  options) sets the look of the dice thrown next. Plastic is the default look. Metal is fully
  metallic with roughness 0.4 and a dimmed reflection, so the overhead reflection never burns a
  face white over its number, and glass has roughness 0.1 and a body filled at 0.3 opacity with
  an opaque number, so the die is see-through and the number keeps its contrast. Metal and glass dice
  reflect a small built-in room environment, built on the first throw of such a die.
- The physics tray is the part of the ground the camera shows (`trayRect`): four walls stand on its
  edges, and each die of a roll starts near the edge and is thrown toward its own landing spot
  (`landingSpots`), so the dice tumble in from the edge and rest apart and in view. The camera
  pulls back (`fitDistanceScale`) when the dice on the table need more ground than the view
  shows, and a resize rebuilds the walls and moves any die left outside back in. The camera looks
  straight down with a 40 degree field of view: the top of every resting die faces the screen,
  and a die away from the centre shows part of its sides. Dice are drawn as large as the number
  of dice on the table allows, and the tray walls are as tall as half the camera's height so a die
  in the air never leaves the view; a resize while a roll is being worked out starts the working
  out again for the new view. Each number is sized to lie whole inside its face on every shape
  (`labelLayout.ts`). A throw is worked out in full
  before any die appears: the physics runs out of sight, every step of every die is recorded, the
  face that ends on top is relabelled to show the server's value (a d4 is read at its top corner:
  the rolled number stands at that corner on each of the three faces seen from above), and only
  then do the dice appear and replay the recorded motion by elapsed time, so a number never
  changes while it can be seen and several rolls in the air each move at normal speed. A die that
  would end leaning on a wall or another die is laid flat beside the others. Dice at rest stay on
  the table as fixed bodies, so a later roll lands around them. 6 and 9 are told apart by an
  underline wherever they could be confused (on a d20, and 66, 68, 86, 89, 98 and 99 on a d100),
  and nowhere else. A throw depends on the roll id, the view size and the dice already lying on the
  table, so clients with the same view size and the same dice on the table see the same throw.
- Subscribes directly to `AppContext.documents` for `message` documents carrying
  `roll_embed`/`table_draw` segments; no dependency on `chat-card`.
- `AppContext.dice3d.roll(outcome, rollId)`/`.clear()` — a late-binding bridge
  (`Dice3DBridge`) a system module can call even before the overlay has mounted.
- Reads `DieRecord.kind` (the server's authoritative face space) to pick which physical
  shape to render; a roll stored before this field existed renders no 3D dice for it.

## Pointers

- Source: `src/modules/dice-3d/`
- API: [`@shadowcat/module-dice-3d`](/api/ts/modules/_shadowcat_module-dice-3d.html)
