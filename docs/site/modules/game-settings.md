# game-settings

## Purpose

The GM's game configuration panel, drawn as a settings window with categories: Core
(movement, tokens, vision, lighting, combat, dice, chat, audio, scene), "Game system"
(the system module's world settings sections) and "Modules" (one category per other
module that contributes a world settings section). Each setting is a row with a reset
arrow that shows only while the world or scene overrides the default.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `game-settings:panel` | `shadowcat.panel` | `GameSettingsPanel` | order 7, group `settings`, icon `gameSettings`, labelKey `gameSettings.tab` ("World Settings"), **gmOnly**, launcher-closed |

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
  effect cleanup/rewind/forward restore, effect-lifecycle formulas), each
  leaf a settings row with a reset arrow, plus an effective-rules summary for
  the selected scene.
- `CombatSceneOverrides.svelte` — the same eight controls scoped to the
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
- Also edits the world's `chat-settings` singleton: `hyperlinks`,
  `link_previews`, and `images` ("Images: asset links and server-fetched
  copies of linked images; never hotlinked" — reflects that an image segment
  is always server-resolved, never a raw hotlinked external URL).

## Pointers

- Source: `src/modules/game-settings/`
- API: [`@shadowcat/module-game-settings`](/api/ts/modules/_shadowcat_module-game-settings.html)
