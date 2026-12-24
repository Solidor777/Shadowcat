# scene-browser

## Purpose

The GM's scene browser: scene list with background thumbnails, create,
configure (deep-links the game-settings per-scene section), **local view** (GM
roam — view any scene without moving players), and **activate** (set the scene
players render).

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `scene-browser:panel` | `shadowcat.panel` | `SceneBrowserPanel` | order 6, icon `sceneBrowser`, labelKey `sceneBrowser.tab`, **gmOnly**, launcher-closed |
| `scene-browser:tour` | `shadowcat.tour` | none (tour data) | `scene-browser.intro`: GM audience, manual (replay only, because the panel is closed by default); steps on the anchors `scene-browser.panel`, `scene-browser.create`, `scene-browser.list`, and `scene-browser.actions` (first scene row; skipped while no scene exists) |

## Components

- `SceneBrowserPanel.svelte` — the list + actions. The row menu's Delete asks first, saying that the
  scene's tokens, walls and everything else on it go with it.
- The row menu's "Levels…" entry views that scene (when it is not the viewed one)
  and turns on the scene-tools levels tool through `ctx.scene.requestTool("levels")`;
  the floor editor itself lives in [scene-tools](scene-tools).

## Contracts & seams

- **Requires** `shadowcat.panel`; depends on `core-ui ^0.1.0`.
- Multi-scene seams on AppContext: `viewedSceneId` (what this client renders),
  `setGmViewedScene` (GM local roam), `sceneSelection` (deep-link into
  game-settings); activation writes `world-settings.activeScene`.
- `ctx.scene.requestTool` — the scene-browser asks scene-tools for its levels tool; a
  player's request is refused because the levels tool is GM only.

## Pointers

- Source: `src/modules/scene-browser/`
- API: [`@shadowcat/module-scene-browser`](/api/ts/modules/_shadowcat_module-scene-browser.html)
