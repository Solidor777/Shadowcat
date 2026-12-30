# game-settings

## Purpose

The GM's game configuration panel, drawn as a settings window with categories: Core
(movement, tokens, vision, lighting, combat, dice, chat, audio, scene), "Game system"
(the system module's world settings sections) and "Modules" (one category per other
module that contributes a world settings section). Each setting is a row with a reset
arrow that shows only while the world or scene overrides the default.

## Export, import and reset

The window's header row has **Export**, **Import**, **Reset all** and **Reset section** (`createWorldSettingsTransfer`, a `SettingsTransfer` of scope `world`). They cover every setting the window shows:

- **Export** downloads `shadowcat-world-settings.json`: the world-defaults leaves, the token owner controls, combat, audio, the session's pause-audio switch, the dice and chat settings, the three registries, the values on each scene (keyed by scene id), and one slice per module (installed or not).
- **Import** asks for confirmation and writes only what the file holds, live, through the same document writes the editors make. A scene id that does not exist in this world is listed as unused and the rest still applies. A user-scope file shows an error and changes nothing.
- **Reset all** and **Reset section** (a built-in page, or a module page with a world row) ask for confirmation and reset each setting exactly as its own reset arrow or Inherit choice does. Authored content with no reset control (the three registries, the dice mode and direction, the grid kind and size) is left alone. The session's paused state, message and active scene are not settings of the window and are never exported or reset.

Server admin values (such as port forwarding) are not part of the file.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `game-settings:panel` | `shadowcat.panel` | `GameSettingsPanel` | order 7, group `settings`, icon `gameSettings`, labelKey `gameSettings.tab` ("World settings"), **gmOnly**, launcher-closed |

## Components

- `GameSettingsPanel.svelte` — the whole configuration surface; edits the
  world/vision/lighting config documents through the standard optimistic write
  path, and lists contributed world sections. It opens the category that
  `ctx.settingsNav` has requested for the panel.
- `DiceSettings.svelte`, `ChatSettings.svelte`, `AudioSettings.svelte`,
  `SceneSettings.svelte` — the dice, chat, audio and scene categories.
- `TokenSettings.svelte` — the token category: auto-rotate, facing-limited vision, and
  four owner token control switches (vision, movement, disposition, effects). Each switch
  is stored at `world-settings.ownerTokenControls`; absent means on. The server refuses a
  non-GM write to a switched-off override, and the token inspector hides the control.
- `CombatSettings.svelte` — the world-tier combat rules chain editor
  (movement resource, budget interpretation, enforcement, turn control,
  effect cleanup/rewind/forward restore, effect-lifecycle formulas, expiry
  notice, effect timing), each leaf a settings row with a reset arrow, plus an
  effective-rules summary for the selected scene. Effect timing
  (`combat.effectLink`, `"turn"` or `"initiative"`, default `"turn"`) says what
  becomes of the effects counting a departed creature's turns.
- `CombatSceneOverrides.svelte` — the same controls scoped to the
  selected scene's `/engine/combat`, where Inherit falls through to the
  world tier.
- `ResourceRegistryEditor.svelte` — the GM resource-registry editor: add/
  remove entries, edit name/order/kind, and per-kind formula fields (Mirror
  value; Tracked max + four recovery boundaries).

## Contracts & seams

- **Requires** `shadowcat.panel` and `shadowcat.settings-section`; depends on `core-ui ^0.1.0`.
- Reads/writes engine config-docs (world-settings, vision, lighting); the
  scene-browser's "Configure" deep-links into this panel's per-scene section
  via `ctx.sceneSelection`.
- The Movement page has a "Partial cells" switch (`scene.partialCellLeniency`, on by
  default): a token may enter a cell its player sees only in part.
- Also edits the world's `chat-settings` singleton: `markdown`, `html`,
  `hyperlinks`, `emails` ("Email links": allows `mailto:` links written as Markdown or HTML links, needs Links and Markdown or HTML),
  `link_previews`, and `images` ("Images: asset links and server-fetched
  copies of linked images; never hotlinked" — reflects that an image segment
  is always server-resolved, never a raw hotlinked external URL).

## Pointers

- Source: `src/modules/game-settings/`
- API: [`@shadowcat/module-game-settings`](/api/ts/modules/_shadowcat_module-game-settings.html)
