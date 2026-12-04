# Walls

A wall is a line segment in a scene. Each wall decides, separately, whether it
stops sight, light, sound and movement. The GM draws walls with the wall tool
and edits one by clicking it with the wall tool, which draws every wall of the
viewed level whether or not the scene shows its walls (see
[Seeing walls](#seeing-walls)); the wall editor opens beside the tool rail.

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
its scene settings, off by default. While it is off, a player's canvas draws door
walls only, in the same style as any wall, and no plain wall; the GM's canvas draws
every wall while the wall tool is active, and door walls otherwise. Turn it on and
every viewer sees every wall. While it is off the server also
withholds the scene's wall documents from players, except doors: a wall whose door
is `closed`, `open` or `locked` stays readable, because a player opens a door by
clicking its wall. Plain walls are not in a player's snapshot, resync or live
updates; they arrive when the setting is turned on and are removed when it is turned
off again. Setting or clearing a wall's door while walls are hidden sends the player
the wall or removes it the same way. Sight, light, sound and movement keep reading
the walls either way. The server stores this as the walls' own `permissions.default`:
`observer` for a door or while the setting is on, `none` for any other wall while it
is off. Every write that touches a wall ends in that state, in the same transaction as
the write: creating a wall, importing a world, updating or moving a wall, changing the
scene's setting, or setting or clearing a door. A GM's
direct edit of a wall's `permissions` (including `permissions.default`) that would make
a hidden plain wall readable, or hide a door, is accepted, but the server writes the
rule's value in place of the GM's: the command the GM gets back carries the change with
that value, so the wall keeps the state above. When the server starts it applies the
same rule once, in one transaction, to every stored wall of every scene, so a world stored
before the rule existed sends a player only the walls the rule allows; a second start
changes nothing. A resync replays a logged wall Create only when the stored wall is
readable by that player now, so a wall the rule hid after it was logged never reaches
them.

While a scene does not draw its walls, the select tool does not pick, hover or highlight
a plain wall, for the GM or for a player: a click on a plain wall's position selects
nothing. A door wall is drawn and stays clickable, so a player or the GM can still open
and close it. To edit an existing wall while the setting is off, activate the wall tool and
click the wall, plain or door: the wall editor opens beside the tool, and you can change its
flags, turn it into a door or back, or delete it. A click on empty canvas closes the editor. Nothing is sent to
players and the scene's **Walls** setting does not change.

A scene document stores the setting as `wallsVisible` in its engine body.
Absent and `false` mean off. A tool contribution that edits walls can set
`revealsWalls: true` on its `SceneTool` so the canvas draws the walls while that tool is active.
