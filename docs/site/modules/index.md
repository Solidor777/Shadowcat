# First-party modules

Shadowcat's in-game UI is **UI-as-modules**: every element — the layout grid,
the top bar, the stage canvas, chat, sheets — is a module contributing
components into contracts. Modules never import each other; they communicate
only through seams (`provides`/`requires` contract declarations, the
contribution registry, `<Surface>` hosts, AppContext, and the render-layer
API). Any of them can be replaced by a community module that claims the same
contract.

Community modules follow the same model — see
[Creating a module](/guides/creating-a-module).

| Module | Purpose |
|---|---|
| [entry](/modules/entry) | Pre-world experience: login, setup, world select |
| [core-ui](/modules/core-ui) | The responsive region grid every other element renders into |
| [topbar](/modules/topbar) | Top bar: launcher menu, presence |
| [statusbar](/modules/statusbar) | Status bar + minimized-panel chip strip |
| [panels](/modules/panels) | The dockable panel manager (`shadowcat.panel` host) |
| [settings](/modules/settings) | Settings panel: users, invites, modules, locale, session |
| [game-settings](/modules/game-settings) | GM game configuration panel |
| [asset-browser](/modules/asset-browser) | GM asset browser: folders, filters, uploads, pick mode |
| [scene-browser](/modules/scene-browser) | GM scene list/activate/roam panel |
| [backup-browser](/modules/backup-browser) | GM browser of saved backups: open, restore |
| [sheet-fallback](/modules/sheet-fallback) | The always-available generic document sheet |
| [stage](/modules/stage) | The PixiJS scene canvas |
| [dice-3d](/modules/dice-3d) | 3D dice tumble overlay over the stage |
| [chat-bubbles](/modules/chat-bubbles) | Auto-fading speech bubble over the speaking token |
| [scene-tools](/modules/scene-tools) | Scene tool rail: place/select/move/draw/measure/ping/wall/region |
| [actors](/modules/actors) | Actor browser panel (live search, open sheet) |
| [factions](/modules/factions) | Faction registry panel |
| [conditions](/modules/conditions) | Condition registry panel |
| [combat-tracker](/modules/combat-tracker) | Default combat tracker panel |
| [chat](/modules/chat) | Chat panel: channels, messages, rolls |
| [chat-composer](/modules/chat-composer) | Message composer contribution |
| [chat-card](/modules/chat-card) | Message rendering contribution |
| [notes](/modules/notes) | Note tree + search panel |
| [tables](/modules/tables) | Rollable-table list + quick-draw panel |
| [sheet-actor](/modules/sheet-actor) | Generic actor sheet (priority 0) |
| [sheet-item](/modules/sheet-item) | Generic item sheet (priority 0) |
| [sheet-note](/modules/sheet-note) | Note sheet: title/visibility/body/tree (priority 0) |
| [sheet-table](/modules/sheet-table) | Rollable-table sheet: rows, draw rule, draw-to-chat (priority 0) |
| [ducking](/modules/ducking) | Voice ducking: mic VAD, OS audio-session monitor, push-to-duck key |
| [onboarding](/modules/onboarding) | Guided tours: offer toast, spotlight overlay, replay list |

The table covers this repository's first-party modules only. An out-of-tree
module documents itself in its own repository, wherever its checkout sits.
