# Walls

A wall is a line segment in a scene. Each wall decides, separately, whether it
stops sight, light, sound and movement. The GM draws walls with the wall tool
and edits one by selecting it with the select tool; the wall editor opens
beside the tool rail.

## Blocking flags

| Control | Effect |
|---|---|
| Blocks sight | Vision rays stop at the wall. |
| Blocks light | Light stops at the wall. |
| Blocks sound | Carried sound is occluded. When this is never set, the wall blocks sound exactly when it blocks sight. |
| Blocks movement | Tokens cannot cross the wall. |

## Modifiers

- **Door.** `closed`, `open` or `locked`. An open door is a hole in the wall.
  Only the GM can lock or unlock a door.
- **One-way.** The wall is solid from one side only, for sight and movement.
  The flip button swaps the solid side. Light and sound stay two-sided.
- **Limited sight.** A sight ray may cross one such wall and stops at the next
  one: see through one, not two.
- **Elevation band.** The wall applies only between the bottom and top
  elevations. Both ends empty means every elevation.

## See-through when near

A wall can open for a viewer, a light or a listener that stands close to it. A
hedge, a bead curtain or a frosted pane works this way: up close you see
through, from far away the wall blocks as usual.

| Control | Meaning |
|---|---|
| See-through when near | Turns the tier on. Off removes it and the wall behaves as before. |
| Open within (cells) | The distance, in grid cells, from the wall at which it opens. A distance of exactly that many cells opens it. Hex and square grids use the same unit. |
| Sight, Light, Sound | The senses the tier applies to. Each is independent: a Sight-only tier leaves light and sound blocked. At least one stays checked. |
| Sound volume through the wall | Shown with Sound. How loud a sound stays once it passes the open wall, from silent to full. Full when never set. |

The distance is measured from the origin of what is sensing: the viewer's
position for sight, the light's position for light, the listener for sound. The
whole wall opens or closes together; it never opens along part of its length.

Movement is never affected: a wall that blocks movement still blocks it while
open for the senses. Players cannot change a tier; it is an ordinary wall
edit, which only the GM can make.

On the canvas a wall with a tier is drawn dashed so the GM can tell it from an
ordinary wall.

## Seeing walls

Walls are drawn in amber with a dark edge. Each scene has a **Walls** setting in
its scene settings, off by default. While it is off, a player's canvas draws no
wall lines, and the GM's canvas draws them only while the wall tool is active.
Turn it on and every viewer sees the walls. While it is off the server also
withholds the scene's wall documents from players, except doors: a wall whose door
is `closed`, `open` or `locked` stays readable, because a player opens a door by
clicking its wall. Plain walls are not in a player's snapshot, resync or live
updates; they arrive when the setting is turned on and are removed when it is turned
off again. Setting or clearing a wall's door while walls are hidden sends the player
the wall or removes it the same way. Sight, light, sound and movement keep reading
the walls either way. The server stores this as the walls' own `permissions.default`:
`observer` for a door or while the setting is on, `none` for any other wall while it
is off. It sets that value when a wall is created or moved into a scene, and
rewrites it, in the same transaction as the write, whenever the scene's setting
changes or a wall's door is set or cleared. A wall that already exists keeps its
stored permissions until its scene's setting next changes or its door is edited.

A scene document stores the setting as `wallsVisible` in its engine body.
Absent and `false` mean off. A tool contribution that edits walls can set
`revealsWalls: true` on its `SceneTool` so the canvas draws the walls while that tool is active.
