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
  the document store directly for new rolls, and manages the tumble queue. A message the page did
  not hold and that was last written more than a minute ago rolls nothing, so chat a restore brings
  back stays quiet.
- `DiceAppearance.svelte` — the "3D dice" section of the Appearance settings: a dice color (with a
  "Use theme" button that falls back to the theme's accent), a number color and a material (Plastic,
  Metal or Glass). The number color is automatic unless a person picks one: light numbers on dark
  dice and dark numbers on light dice, whichever reads better (`readableNumberColor`), also when the
  dice color comes from the theme, and it follows a later change of the dice color. While it is
  automatic the swatch shows the color in use and the button reads "Automatic"; picking a color
  sets one's own number color, and "Automatic" returns to the automatic one. The choice is stored on this device only
  (`readDice3DSettings`/`writeDice3DSettings`) and applies to every user of the device. A roll
  thrown after a change takes the new look; dice already on the table keep theirs.
- `DiceEngine.ts` — the `three`/`rapier3d-compat` runtime: the out-of-sight physics run,
  the replay of its recorded motion, and the label-texture remap that makes the top face
  always show the server's result (`remapFaces.ts`). `restPose.ts` holds the rest-pose checks
  (flat on a face, laid flat beside the others) and `underline.ts` the rule for which labels get
  an underline. `labelLayout.ts` fits each number, and its underline, inside its face.
- `ResultBanner.svelte` — the result banner (`banner.ts` builds its content). When a roll's dice have come to
  rest, an ornamental banner appears at the top centre of the stage, directly under the stage's View bar, and goes
  away with the dice (also when the stage is clicked). It never takes a click and has no button. Top to
  bottom it shows the target in a round emblem that breaks the frame's top edge (when the roll had a target),
  the total in large type as the chat card shows it
  (the number of successes for a success-counting roll), a ribbon with the caption (the formula when the roll
  has none) followed by Success or Failure when there is a target, and "`<name> rolled`". The frame has drawn corner
  flourishes, leaf-tipped wings beside the emblem and a ribbon with tailed ends, all drawn in the same theme
  colour as the frame. The frame and the verdict
  use the theme's success and danger colours; a roll without a target is neutral and gives no verdict. Each
  reader sees only what the chat card shows them: a blind roll withheld from a player gives no banner, and a
  roll a module sent with only its outcome shows the total (and the verdict, if the outcome has one). The
  target comes from the roll's outcome, so every reader of a roll that had a target sees it, players on
  total rolls included; the chat card's formula names it already. With several rolls on the table the
  banner shows the one that came to rest last, and a recalculated roll that plays again shows its new result.
  There is no banner when 3D dice are off or cannot be drawn. The dice are kept out from under the banner:
  its height is added to the reserved strip at the top before each throw, and with several rolls on the table the
  strip is as tall as the tallest banner among them, so no resting die lies under the banner that is showing. With reduced motion the banner does
  not move as it appears. A screen reader skips it (`aria-hidden`), because the chat card already announces
  the result.
- `geometry.ts` — the per-shape convex geometry (vertex cloud + oriented physical faces)
  shared by the visual mesh, the physics collider, and the up-face normal table.

## Contracts & seams

- **Provides** `shadowcat.stage-overlay` (multi cardinality).
- **Requires** `shadowcat.settings-section` for the appearance section.
- `DiceEngine.setAppearance(look)` (also the `color`, `labelColor` and `material` constructor
  options) sets the look of the dice thrown next. Plastic is the default look. Metal is fully
  metallic with roughness 0.4 and a dimmed reflection, so the overhead reflection does not burn a
  face white over its number, and the automatic number color keeps the number against the body, and glass has roughness 0.1 and a body filled at 0.3 opacity with
  an opaque number, so the die is see-through and the number keeps its contrast. Metal and glass dice
  reflect a small built-in room environment, built on the first throw of such a die.
- The physics tray is the part of the ground the camera shows (`trayRect`), without the strip at the
  top that the stage's View bar covers (`setReservedTop`, measured from the bar before each roll),
  so no die rests under the bar. Four walls stand on its edges: each is vertical up to the height of
  the tallest resting die, then leans inward at the slope of the view's own edge, so a die in the
  air stays inside the view as well. Each die of a roll starts inside the tray, toward its
  own landing spot (`landingSpots`), and is thrown from there, so the dice tumble in and rest apart
  and in view. The camera pulls back (`fitDistanceScale`) when the dice on the table need more
  ground than the view shows, and a resize rebuilds the walls and moves any die left outside back in.
  The camera looks straight down with a 50 degree field of view: the top of every resting die
  faces the screen, and a die away from the centre shows part of its sides. On most d20 the
  rolled face is the largest face on screen, on a very wide stage on fewer. Dice are drawn as large as the number
  of dice on the table allows; a resize while a roll is being worked out starts the working
  out again for the new view. When a die has come to rest, the face that holds its result is lit: it is
  filled in a highlight colour (a warm or a cool one, whichever differs more from the die's color),
  shows that fill and its number (the colour that reads best on it) exactly as drawn, with no reflection or
  see-through, so it keeps its contrast on plastic, metal and glass at every tilt. A d4 is read at its
  corners: the rolled number stands on a highlight disc at its corner on each of the three faces, lit the same way. While a die rolls, nothing is lit. Each number is sized to lie whole inside its face on every shape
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
