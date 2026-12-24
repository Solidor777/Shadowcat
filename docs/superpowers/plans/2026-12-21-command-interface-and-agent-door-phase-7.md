# Phase 7: tab tools

Shared types are in the index file's "Interfaces used by more than one task".

**The run-time part of the list.** `RuntimeCommands` holds entries that are added while the server runs. An entry has the same fields as a built-in one, and a provider that carries out the call. In this project the only provider is a browser tab. The next project adds a provider for its module server and registers module commands through the same three functions, so nothing in the list, the door or "call a command" changes for it.

### Task 32: Run-time entries and the relay to a tab

**Files:**
- Create: `src/server/src/commands/runtime.rs`, `src/server/src/ws/tabs.rs`
- Modify: `src/server/src/ws/protocol.rs`, `src/server/src/ws/protocol/input.rs`, `src/server/src/ws/conn.rs`, `src/server/src/ws/mod.rs` (held in `WsState`), `src/server/src/commands/list.rs`, `src/server/src/agent/{door,tools}.rs`, `src/client/core/src/wire.ts`
- Test: `src/server/tests/tab_tools.rs`, `src/client/core/src/e2e/tools/tabs.e2e.test.ts`

**Interfaces:**
- Produces: `RuntimeEntry`, `CommandProvider`, `RuntimeCommands` (index file).
- Produces messages from a client, all `Plumbing` entries:
  - `tab_register { tools: Vec<TabToolDecl> }` with `TabToolDecl { name, description, input, changes }`. It replaces the tab's whole list, so a module that is switched on or off sends it again.
  - `tab_focus {}`, sent when the tab gains focus.
  - `tab_result { call_id, result: TabToolResult }` with `TabToolResult = { ok: true, value } | { ok: false, reason, detail? }`.
  - `call_command { request_id, name, input }`, answered by `call_command_result { request_id, result }`.
- Produces messages to a client: `tab_registered { tab_id }` and `tab_call { call_id, tool, input }`.
- Produces the `Agent` entry `tab_list {}` → `[{ tab_id, focused_at, tools }]`.

Rules:
- A tab's id is made by the server when its socket sends `tab_register`. The list belongs to that socket and goes when it closes.
- An agent sees and calls only the tabs of its key's user in its world. A call goes to the tab with the newest `focused_at`; one that registered and never had focus counts from its registration. Each tab tool's input shape gets an optional `tab` id to choose another.
- With no tab: `reason == "no_tab"` and "Open this world in a browser tab first". With an unknown `tab`: `not_found`.
- The limit is 10 seconds: `reason == "tab_timeout"`. If the tab closes during the call: `"tab_closed"`, at once. An answer that comes too late is dropped. The wait holds no lock of the room.
- A name is `[a-z0-9_-]{1,64}`. A module's tool is named `<module id>__<name>`. A name that is a built-in entry's is refused with an `error` frame, and the other tools of the list still register. At most 200 tools per tab, 64 KiB of shapes in all, since every agent's tool list carries them.
- `call_command` reaches run-time entries only, with the same rules, for the caller's own user. A built-in name is refused as `invalid`, because a browser has a message for each.
- A dry run of a tab tool answers `applies: false`.
- What a tab tool saves is an ordinary change of that tab, so it goes on the tab's undo stack.

The server never starts a `tab_call` itself. Each one carries a call an agent or a browser made.

- [ ] **Step 1:** Write the registry, the messages and the relay. Add the tab tools of the user's tabs to `list_tools`. `audio_listen_as` joins that list when a tab is open, and the relay sends it to the tab like the others.
- [ ] **Step 2: Write the tests** in `tests/tab_tools.rs`, with a plain socket acting as the tab: `a_call_reaches_the_tab_and_its_answer_comes_back`; `the_newest_focus_wins` (two tabs, focus A, B, A: the call goes to A); `a_named_tab_gets_the_call`; `no_tab_is_an_error`; `timed_a_silent_tab_runs_out_of_time_and_the_room_goes_on` (a chat message sent during the wait arrives before it ends); `a_tab_that_closes_ends_the_call`; `another_users_tab_is_never_called`; `a_tab_cannot_take_a_built_in_name`; `a_browser_calls_a_run_time_entry` through `call_command`. Tool tests for `tab_list`: `does` and `refuses` (an input field it does not know → `invalid`).
- [ ] **Step 3: Verify.** `cargo test -p shadowcat --test tab_tools`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm --filter @shadowcat/core test wire` pass.
- [ ] **Step 4: Commit** with subject `feat: an agent's call can be passed to an open tab of its user`.

### Task 33: Tab tools in the client and for modules

**Files:**
- Create: `src/client/core/src/tab-tools.ts`, `src/client/core/src/tab-tools.test.ts`
- Modify: `src/client/core/src/modules.ts`, `src/client/core/src/ws-client.ts`, `src/client/core/src/index.ts`, `src/client/shell/src/lib/worldSession.svelte.ts`, `docs/design/module-authoring.md`
- Test: `src/client/core/src/modules.test.ts`, `src/client/shell/src/lib/worldSession.test.ts`

**Interfaces:**
- Produces:

```ts
export interface TabTool<I = unknown> {
  name: string;
  description: string;
  input: JsonSchema;                      // a plain JSON Schema object
  changes: boolean;
  handler(input: I): unknown | Promise<unknown>;
}
export class TabToolRegistry {
  register(owner: string, tool: TabTool): () => void;  // owner "core" keeps the bare name
  removeModule(owner: string): void;
  list(): TabToolDecl[];
  call(name: string, input: unknown): Promise<TabToolResult>;
  subscribe(listener: () => void): () => void;
}
```

- Produces: `ModuleContext.tabTools: { register(tool: TabTool): () => void }`, with the module's id as the owner, as `contextFor` does for the other registries. `unload` calls `removeModule`.
- Produces, on `WsClient`: `registerTab(tools)`, `focusTab()`, `answerTabCall(callId, result)`, `callCommand(name, input): Promise<unknown>`, and a listener for `tab_call`.

The session registers after each `welcome` (so also after a reconnect), again when the list changes (joined into one send per turn of the event loop), and sends `tab_focus` on the window's `focus` event and when the page becomes visible. A handler that throws gives `{ ok: false, reason: "failed", detail: message }`.

- [ ] **Step 1:** Write the registry and the wiring.
- [ ] **Step 2: Write the tests:** `call` returns the handler's value; a throw becomes `failed`; an unknown name becomes `not_found`; a module's tool is named `<id>__<name>`; unloading the module removes its tool and sends a new `tab_register` without it; a reconnect registers again; `focus` sends `tab_focus`.
- [ ] **Step 3:** Add a section on tab tools with one example to `docs/design/module-authoring.md`.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm docs:check-examples` pass.
- [ ] **Step 5: Commit** with subject `feat: the client and its modules offer tab tools`.

### Task 34: The first tab tools, with the token badges

**Files:**
- Create: `src/client/shell/src/lib/coreTabTools.ts`, `src/client/shell/src/lib/coreTabTools.test.ts`
- Modify: `src/client/shell/src/lib/Table.svelte`, `src/client/render/src/engine.ts`, `src/client/render/src/token-view.ts`, `src/client/ui-kit/src/sceneInteraction.ts`, `src/modules/stage/src/Stage.svelte`, `src/modules/stage/src/Stage.test.ts`, `src/client/shell/e2e/senses.spec.ts`
- Test: `src/client/shell/e2e/tab-tools.spec.ts`

**Interfaces:**
- Consumes: `TabToolRegistry`, `AppContext`, `UndoApi`.
- Produces: `export function registerCoreTabTools(ctx: AppContext, tools: TabToolRegistry, toolIds: () => string[]): () => void`, called where `Table.svelte` calls `setAppContext`.
- Produces: `SceneToolHost.tokenBadges(id: string): string[] | null` in `@shadowcat/render`. It takes the place of `badgesForTest` on the engine and the token view.

The sort of every `AppContext` member (nested members included):

| Class | Members |
|---|---|
| Server command already | `dispatchIntent` (`intent`); `subscribeScene` (plumbing); `searchDocuments`; `sendRulerUpdate`; `sendPing`; `sendEmote`; `resetExploredFog`; `pathfind`; `moveRequest`; `toggleDoor`; `placeEffect`; `chat.*`; `templates.pull`, `push`, `revert`; `combat.start`, `pause`, `end`, `advance`, `rewind`, `advanceRound`, `rewindRound`, `sort`, `roll`, `modifyResource`; `vfx.play`; `notes.present`; `portal.choose`, `decline`, `open`; `audio.transport`; `audio.listenAs` (carried out by a tab) |
| Server command already, as an `intent` the client builds | `templates.stampInstance`; `combat.createCombat`, `deleteCombat`, `addCombatants`, `addEvent`, `removeCombatant`, `setHidden`, `reorder`, `clearInitiative`, `setInitiative`, `setDefeated`, `createGroup`, `setGroup`, `renameGroup`, `deleteGroup` |
| Tab tool | `openDocument` → `sheet_open`; `panels.open`, `close`, `focus`, `toggle`, `restore` → `panel_set`; `panels.layouts.*`, `resetLayout` → `panel_layout`; `settingsNav.open` → `settings_open`; `setGmViewedScene`, `setViewedLevel` → `scene_view`; `scene.panToPoint`, `panToToken`, `fitToVisible` → `stage_pan`; `scene.requestTool` → `stage_tool`; `actorSelection`, `tokenSelection`, `sceneSelection` → `selection_set`; `speakAs`, `speakAsToken`, `defaultActor` → `speaker_set`; `snapModePreference`, `shareRuler`, `performance.set`, `setPreset`, `setShowStats` → `preference_set`; `audio.setChannel`, `setSound`, `setRecentSize` → `mixer_set`; `audio.playOneShot` → `sound_preview`; `leaveWorld` → `world_leave`; `undo.undo`, `undo.redo`, `undo.history` with `undo.jump` → `undo`, `redo`, `history`; `backupNav.open` → `backup_browse` |
| Read by the tab tool `tab_state` | `viewedSceneId`, `viewedLevel`, `stageView.transform`, the three selections, `speakAs.actorId`, `speakAsToken.tokenId`, `panels.isOpen`, `minimized`, `metaMap`, `layouts.list`, `snapModePreference.mode`, `shareRuler`, `performance.current`, `preset`, `audio.channels`, `sounds`, `recent`, `moduleStatus` |
| Not an operation: data the server also gives | `store`, `documents`, `world`, `worldName`, `role`, `serverRole`, `selfId`, `members`, `memberProfiles`, `presence`, `agents`, `assets`, `footprints`, `bars`, `tls`, `activeModuleManifests`, `templates.findInstances`, `syncState`, `combat.combatsFor`, `activeFor`, `combatants`, `groups`, `turnOf`, `resolved`, `resolvedFor`, `audio.serverNow` |
| Not an operation: a check, a helper or a listener | `canEdit`, `canCreate`, `canDelete`, `templates.canPull`, `canPush`, `combat.canAct`, `t`, `plural`, `compare`, `stageView` (the rest), every `on...` and `subscribe` member, `panels.revealAnchor`, `tours`, `settingsNav.pending`, `consume`, `backupNav.pending`, `consume`, `undo.canUndo`, `canRedo` |
| Not an operation: parts that modules draw or wire with | `contributions`, `hooks`, `notify`, `notifyProgress`, `assetPick`, `pickAsset` (asks the person), `scene` (previews, overlays, animation, snapping, attach), `dice3d`, `audio.context`, `duck`, `unlock`, `needsGesture`, `preload`, `recentSize`, `uiState.*` (storage behind the panels and the chat box), `performance.recordStats`, `load`, `serialize`, `stats`, `reconcileInstalledModules` |
| Fits none | `logout`: it is an operation, but it belongs to the account routes, which are out of scope. Not offered; it is in "Decisions for the user to check". |

- [ ] **Step 1: The badges.** Rename `badgesForTest` to `tokenBadges` on the engine and the token view, reach it through `SceneToolHost`, and remove the `data-token-badges` attribute from `Stage.svelte`.
- [ ] **Step 2: The tools.** Write the 17 above plus `tab_state {}` and `token_badges { token }` → `{ badges: string[] }`, or `not_found` for a token the stage does not show. Inputs: `panel_set { panel, state: "open" | "closed" | "focused" }`; `panel_layout { action: "save" | "load" | "remove" | "reset", name? }`; `scene_view { scene?, level? }`; `stage_pan { x, y } | { token } | { fit: true }`; `selection_set { tokens?, actor?, scene? }`; `speaker_set { actor?, token?, default_actor? }`; `sheet_open` takes a `SheetRef`; `settings_open { category }`; `stage_tool { tool }`; `preference_set { snap_mode?, share_ruler?, performance_preset?, performance?, show_stats? }`; `mixer_set { channel, patch } | { asset, patch } | { recent_size }`; `sound_preview { asset }`; `world_leave {}`, which answers before it leaves; `backup_browse { document } or { scope }`, the two forms of `BackupNavTarget`; `undo {}` and `redo {}`, which answer with the `UndoResult`, warnings included; `history { go_to?: number }`, which answers with the list and the current point, and with `go_to` first jumps there. For these three a refusal is a tool error with the reason `paused`, `forbidden`, `offline` or `impossible`, and an empty stack is `invalid`. Each checks that what it names exists and answers `not_found` when it does not. An unknown panel's answer lists the known ones. Each returns the part of `tab_state` it changed. Only `undo`, `redo` and `history` with `go_to` save to the server, as the person's own undo does.
- [ ] **Step 3: Run it once.** With a tab open, have the terminal agent open a panel, change the viewed scene, select two tokens and read their badges. Record it to show the user.
- [ ] **Step 4: Write the tests.** `coreTabTools.test.ts`, one table-driven test per tool on the test context: the call changes the context, and a wrong name gives `not_found`; `undo` calls the stack and passes its warnings on; a paused session gives `paused`. `Stage.test.ts`: the case on the attribute now reads `ctx.scene.tokenBadges(id)`. `senses.spec.ts` calls `token_badges` through the door in place of reading the attribute, using `connectAgent` from `src/client/core/src/e2e/tools/support.ts`; give that function the page's origin when there is no `TestServer`. `tab-tools.spec.ts`: `panel_set` opens a panel that is then visible, and with two pages open the call goes to the one brought to the front last.
- [ ] **Step 5: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm --filter @shadowcat/shell e2e senses tab-tools` pass. The Grep tool finds no `badgesForTest` and no `tokenBadges` dataset or `data-token-badges` in `src`.
- [ ] **Step 6: Commit** with subject `feat: an agent can use an open tab's panels, scene, selection and settings`.
