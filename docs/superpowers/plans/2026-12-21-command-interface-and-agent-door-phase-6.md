# Phase 6: undo and redo in the browser, backups, and the screens for keys and history

Shared types are in the index file's "Interfaces used by more than one task".

**Undo in one paragraph.** The stack lives in the tab. One send is one item. An item holds each document as it was confirmed before the change and as it was confirmed after it. Undo builds the reverse from those two and sends it as an ordinary change, with the value it expects to find as the old value. So the server's own checks decide whether the undo is still valid.

**Backups in one paragraph.** A backup is a file with one document in it. A checkpoint is a file with a list of backups. Both lie in the server's backup folder, one folder per world, and there is no table for them in the database. Restoring documents is an ordinary write in the room. Restoring a whole world replaces the world's rows and makes every tab load the world again.

**Words.** "Own change" means a change sent from this tab through `dispatchIntent` or `moveRequest`. "Server-made" means a backup or checkpoint the server made by itself.

### Task 19: The undo stack

**Files:**
- Create: `src/client/core/src/undo-stack.ts`, `src/client/core/src/undo-ops.ts`
- Modify: `src/client/core/src/index.ts`
- Test: `src/client/core/src/undo-stack.test.ts`, `src/client/core/src/undo-ops.test.ts`

**Interfaces:**
- Consumes: `WireDocument`, `WireOperation` (`wire.ts`), `getPointer`.
- Produces, in `undo-ops.ts`: `TrackedDoc`, `UndoLabel`, `UndoItem` (index file), and

```ts
export interface ReadDocs { get(id: string): WireDocument | undefined; childrenOf(id: string): WireDocument[] }
/** The documents the operations touch, as they are now: the named ones and everything under a deleted one. */
export function trackBefore(ops: WireOperation[], docs: ReadDocs): TrackedDoc[];
/** Fills in `after` from the confirmed store. */
export function trackAfter(tracked: TrackedDoc[], docs: ReadDocs): TrackedDoc[];
/** The operations that take the documents to one side, or "changed" when a document this would delete is not as the item left it. */
export function buildReverse(tracked: TrackedDoc[], to: "before" | "after", docs: ReadDocs): WireOperation[] | "changed";
export function labelOf(ops: WireOperation[], tracked: TrackedDoc[]): UndoLabel;
/** Whether a deleted document holds parts this person cannot see, so it could not be made again as it was. */
export function hasHiddenParts(doc: WireDocument, role: WorldRole, selfId: string): boolean;
```

- Produces, in `undo-stack.ts`: `UndoDeps`, `UndoResult`, `UndoHistory`, `UndoStack` (index file), `UNDO_LIMIT = 100`.

How `buildReverse` decides for each tracked document, going to side T from side F:

| F has it | T has it | Operation |
|---|---|---|
| yes | no | `delete`. First the confirmed document must equal side F (leaving out `updated_at`) and have no child that the item does not also delete. Otherwise the answer is `"changed"`. The server does not check the contents on a delete, so the tab must. |
| no | yes | `create` with side T. Parents come before children. |
| yes | yes | One `update` that sets only the paths the person's own operations named: `old` is the value on side F, `new` the value on side T, `remove: true` when the path is missing on side T. A path under another named path is left out. When a parent of the path is missing on side T, the change is made at that parent. Equal values are left out. A changed `parent_id` gives a `move`. |

One document gives at most one `update`, because the server compares every old value with the document as it was before the command. What the server adds to a change by itself (a note's drawn text, a linked token's picture, a wall's visibility) is not in the named paths. The server makes it again when the reverse arrives.

How `UndoStack` works:
- `push` drops every item past the current point, adds the item, and drops the oldest one past `UNDO_LIMIT`.
- `undo` and `redo` run one after another, never two at once. Each first waits until the tab's own changes that are under way are answered (`deps.settled()`).
- When `deps.state()` is `"offline"` or `"paused"`, the answer is that reason and nothing moves.
- A reverse that the server accepts moves the current point by one. A refusal with `paused`, or a lost connection, leaves the item. Every other refusal, and `"changed"`, takes the item out of the stack and gives `{ ok: false, reason: "changed" | "refused", detail, item }`.
- `jump(index)` calls `undo` or `redo` until `index` items are applied, and stops at the first answer that is not ok.
- `clear` empties the stack and tells the listeners.

- [ ] **Step 1:** Write both files.
- [ ] **Step 2: Write the tests.**
  `undo-ops.test.ts`:
  - `undoes a set field with the value it left as the old value`: a change of `/engine/hp` from 8 to 5 gives `[{ op: "update", doc_id, changes: [{ path: "/engine/hp", old: 5, new: 8 }] }]`.
  - `removes a key that was new`: the change has `remove: true`; for a key that held `null` it has `new: null` and no `remove`.
  - `keeps to the person's own paths`: a note whose `/engine/source` was set and whose `/engine/body` the server changed gives one change, on `/engine/source`.
  - `makes a deleted tree again, parents first`.
  - `says changed when a made document was edited since`, and the same when it has a new child.
  - `redo of a delete checks the document the same way`.
  - `hasHiddenParts`: true for a player and a document with a `gm_only` override; false with only `all` overrides; true for a GM and a part addressed to others.
  `undo-stack.test.ts`, on a fake `deps`:
  - `undo then redo gives the first state`; `a new item after an undo drops the redos`; `the 101st item drops the oldest`.
  - `a conflict takes the item out and the older one can still be undone`.
  - `a paused session and a lost connection leave the item`.
  - `jump goes one at a time and stops at the first refusal`: five items, the third refuses; `send` was called three times.
  - `undo waits for a change that is under way`.
- [ ] **Step 3: Verify.** `pnpm --filter @shadowcat/core test undo`, `pnpm -r typecheck`, `pnpm docs:check-examples` pass.
- [ ] **Step 4: Commit** with subject `feat: a stack that can undo and redo confirmed document changes`.

### Task 20: Every own change in the tab goes on the stack

**Files:**
- Modify: `src/client/shell/src/lib/worldSession.svelte.ts`, `src/client/ui-kit/src/appContext.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/client/ui-kit/src/__fixtures__/SurfaceHarness.svelte`, `src/server/src/ws/handlers/documents.rs` (the intent handler of Task 7), `src/server/src/ws/conn.rs` (the doc comments of `MAX_INTENT_DOCS` and `WS_MAX_MESSAGE_BYTES`), `src/server/tests/intent_ops_cap.rs`
- Create: `src/client/shell/src/lib/undoMoves.ts`, `src/client/shell/src/lib/undoMoves.test.ts`, `src/client/shell/src/lib/worldSession.undo.test.ts`
- Test: also `src/client/core/src/e2e/tools/documents.e2e.test.ts`

**Interfaces:**
- Consumes: Task 19.
- Produces: `AppContext.undo: UndoApi` (index file); `history` is reactive.
- Produces, in `undoMoves.ts`: `export function travelledPath(path: [number, number][], stop: [number, number]): [number, number][]`, the way points passed, ending at `stop`.
- Produces, on the server: `MAX_INTENT_OPS_GM: usize = 500` beside `MAX_INTENT_DOCS` (16).

**Changes.** `dispatchIntent` keeps its signature, so no caller changes. It calls `trackBefore` on the confirmed store, sends, and keeps the pending item by intent id. `#applyCommand` with an own intent id fills in the after side once the store has the command, and pushes the item. `onReject`, `#undoLostIntents` and a stopped session drop the pending item. The sending part moves to a private `#sendIntent(ops)`, which returns the intent id. The stack uses it for undo and redo, and the page uses it for the first scene it makes for an empty world. Neither gives an item.

**Not recorded.** Two kinds of change give no item: a deletion of a document for which `hasHiddenParts` is true, and a change whose reverse would not fit in one send (more operations than this person may send, or over 12 MB of JSON). The person is told once: "This can't be undone". Older items stay.

**Moves.** `moveRequest` notes the token's confirmed position and rotation before it sends. When the move's answer arrives, the item is `{ kind: "move", from, to: stop, path: travelledPath(path, stop), rotation }`. Undo first checks that the token's confirmed position is still `to`, else it is `"changed"`. This covers a portal that carried the token on. A GM's undo and redo set `/engine/x`, `/engine/y` and, when it changed, `/engine/rotation` in one intent. A player's undo is `moveRequest` along the reversed path, and the redo along the path. A move that stops short on the way back moves the token but does not count as undone: the item leaves the stack and the person is told.

**The server's limit.** An intent may hold 16 operations today. "Import: 50 effects" and the undo of a deleted scene need more. The intent handler allows `MAX_INTENT_OPS_GM` for a GM and keeps 16 for a player. The limit on the size of a frame stays, so one frame costs the server no more memory than now.

**When the stack empties.** On `#reloadWorldState` (events were missed, so the after sides cannot be trusted) and on leaving the world.

- [ ] **Step 1:** Make the changes. The test context gets a stub with an empty history.
- [ ] **Step 2: Run it once.** In a browser as GM: rename an actor, move a token, delete a scene with 20 walls. Call undo three times and redo three times from the console, and watch a second browser. Keep the output to show the user.
- [ ] **Step 3: Write the tests.**
  `worldSession.undo.test.ts`, on the fake socket `worldSession.test.ts` uses:
  - `a confirmed change is one item and a refused one is none`.
  - `undo and redo add no item`; `the first scene of an empty world adds no item`.
  - `a change someone else made since is refused, reported, and leaves the stack`: the store has another value; the server answers `conflict`.
  - `a GM move is undone by setting the position`, and `a player move is undone by a move back`: `moveRequest` gets the reversed path.
  - `a move cut short is undone from where it stopped`.
  - `a reload of the world state empties the stack`.
  `undoMoves.test.ts`: the stop on a way point, between two, and at the start.
  `intent_ops_cap.rs`: a GM's intent with 17 operations is stored; with 501 it is refused as `invalid`; a player's with 17 is refused.
  Tool test: `does: 50 documents in one intent`, with one command in the answer.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `cargo test -p shadowcat --test intent_ops_cap`, `pnpm --filter @shadowcat/core test:e2e` pass.
- [ ] **Step 5: Commit** with subject `feat: every change a person makes in the tab can be undone and redone`.

### Task 21: Buttons, shortcuts and the history list

**Files:**
- Create: `src/modules/topbar/src/HistoryPanel.svelte`, `src/modules/topbar/src/HistoryPanel.test.ts`, `src/client/ui-kit/src/docTypeLabel.ts`, `src/client/ui-kit/src/docTypeLabel.test.ts`, `src/client/shell/e2e/undo.spec.ts`
- Modify: `src/modules/topbar/src/index.ts`, `src/modules/topbar/src/TopBar.svelte`, `src/client/core/src/keybindings.ts`, `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/topbar.md`
- Test: also `src/client/core/src/keybindings.test.ts`, `src/modules/topbar/src/TopBar.test.ts`

**Interfaces:**
- Consumes: `AppContext.undo`.
- Produces: `export function docTypeLabel(t: TFunc, docType: string, many?: boolean): string`. It reads `docType.<type>` or, for many, `docTypes.<type>` from the messages, and gives the type's own name when no message exists. A module that adds a type adds these two messages with `ctx.i18n.addMessages`. `en.ts` gets both for each type in `ENGINE_DOC_TYPES` and for `item`.
- Produces: `KeybindingOptions.byLetter?: boolean` and `export function isApplePlatform(): boolean` in `keybindings.ts`.
- Produces the panel `topbar:history` (`group: "play"`, for every role) and the bindings `undo`, `redo`, `redo-alt` of the module `topbar`, registered through the `registerKeybinding` prop that `PauseControls` uses.

**Shortcuts.** Undo is Ctrl+Z, redo Ctrl+Shift+Z and Ctrl+Y; Cmd takes the place of Ctrl on Apple devices. Bindings match the place of a key and not its letter, so on a German keyboard Ctrl+Z would sit on the key marked Y. With `byLetter`, the default combination is compared with the letter the event carries (`event.key`, when it is one of a to z), and with the place of the key otherwise. A combination the user sets keeps the present rule. Text fields already keep their own undo, because the keybinding listener skips them.

**Top bar.** "Undo" and "Redo" are two items of `barItems`, before "Settings", for every role. They are greyed out when there is nothing to undo or redo. `OverflowBar` already moves items into its menu on a phone.

**History panel.** A list, newest first, each with its short name and its time. A line marks the current point; items past it are dimmed. Choosing an item goes to the state just after it. The last row, "Start", undoes everything. Names come from `UndoLabel`: "Moved Goblin", "Changed Goblin", "Deleted Crypt", "Added 50 effects". The list uses `scrollFade` and rows 44px high. While a jump runs, the list takes no clicks.

**Telling the person.** A result that is not ok shows a notice: "Can't undo: Goblin was changed since", "Can't undo while offline", "Can't undo while the session is paused", or the server's text.

- [ ] **Step 1:** Build it. Icons: `arrow-u-up-left`, `arrow-u-up-right` and `clock-counter-clockwise` from the icon set in use, named `undo`, `redo` and `history` in `ICONS`.
- [ ] **Step 2: Run it once** in a real browser at phone, tablet and desktop width. Take a screenshot of the panel and of the top bar at each to show the user.
- [ ] **Step 3: Write the tests.** `keybindings.test.ts`: with `byLetter`, an event with `code: "KeyY", key: "z", ctrlKey: true` runs undo and not redo; an override is matched by `code`. `HistoryPanel.test.ts`: the current point is marked; choosing the second item calls `jump` with its index; an empty stack shows `EmptyState`. `TopBar.test.ts`: both buttons are disabled on an empty stack, for a player too. `docTypeLabel.test.ts`: a known type, a type with a module's message, a type with none. `undo.spec.ts`: a player moves their own token, presses "Undo" and the token is back; Ctrl+Z inside a text field changes only the text; a GM deletes an actor, opens the history, chooses "Start" and the actor is back.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:aria-labels`, `pnpm lint:scroll-fade`, `pnpm --filter @shadowcat/shell e2e undo` pass.
- [ ] **Step 5: Commit** with subject `feat: undo and redo buttons, shortcuts and a history to jump through`.

### Task 22: Backup and checkpoint files

**Files:**
- Create: `src/server/src/checkpoint/mod.rs` (types and ids), `src/server/src/checkpoint/files.rs` (paths, reading, writing), `src/server/src/checkpoint/store.rs` (`CheckpointStore`), `src/server/src/data/sqlite/saved_documents.rs`
- Modify: `src/server/src/lib.rs`, `src/server/src/config.rs`, `src/server/src/main.rs`, `src/server/src/backup/catalog.rs` (`resolve_backup`), `src/server/src/data/repository.rs`, `src/server/src/data/command.rs` (`WriteOrigin::BackupRestore`), `src/server/src/ws/mod.rs`, `src/server/src/ws/room.rs` (`commit_ops_locked`), `src/server/src/ws/room/registry.rs`, `src/server/src/http/routes.rs` (`delete_world`), `src/server/src/bin/test_server.rs` and `src/client/core/src/e2e/server-process.ts` (a `--world-backups-dir` argument: the store's root, a temporary folder per server), `src/server/test-support/src/lib.rs` (a temporary root per harness server), `src/client/shell/e2e-support/server-process.ts` (its comment that an in-memory server has no backups folder), the fake repository in `src/server/src/ws/vfx/tests.rs`
- Test: `src/server/src/checkpoint/tests.rs`, `src/server/src/backup/catalog/tests.rs`, `src/server/src/ws/room/tests/checkpoints.rs`

**Interfaces:**
- Consumes: `WriteTag.preview` (Task 17), `Trash::discard`, `normalize_tags`, `descendants_first`, `world_settings_keys`, `flate2`, `ring::digest`.
- Produces: `BackupId`, `SavedId`, `BackupScope`, `AutomaticReason`, `BackupView`, `CheckpointView`, `CheckpointEntry`, `SavedRow`, `SavedPage`, `BackupFilter`, `Made` (index file).
- Produces: `Config::world_backups_path(&self) -> PathBuf`: `backups_dir`, else `backups/` beside the database, else beside the assets folder as `trash_path` does; then `worlds`.
- Produces: `Repository::read_saved(&self, world: Uuid, scope: &BackupScope) -> Result<SavedDocuments, DataError>` with `SavedDocuments { documents: Vec<SavedDocument>, settings: BTreeMap<String, String> }` and `SavedDocument { document: Document, created_seq: i64, named: bool }`; `Repository::count_changed(&self, ops: &[Operation]) -> Result<usize, DataError>`; `SqliteRepository::document_types(&self, world: Uuid) -> Result<Vec<BackupTypeCount>, DataError>`.
- Produces, on `CheckpointStore` (async; the file work runs on a blocking thread):

```rust
pub fn new(root: PathBuf, trash: Arc<Trash>) -> Self;
pub async fn make(&self, repo: &dyn Repository, req: MakeBackup) -> Result<Made, BackupFault>;
pub async fn list(&self, world: Uuid, filter: &BackupFilter) -> Result<SavedPage, BackupFault>;
pub async fn entries(&self, world: Uuid, checkpoint: Uuid) -> Result<Vec<CheckpointEntry>, BackupFault>;
pub async fn settings(&self, world: Uuid, checkpoint: Uuid) -> Result<BTreeMap<String, String>, BackupFault>;
pub async fn read(&self, world: Uuid, backup: BackupId) -> Result<SavedDocument, BackupFault>;
pub async fn update(&self, world: Uuid, item: SavedId, name: Option<String>, tags: Option<Vec<String>>) -> Result<SavedRow, BackupFault>;
pub async fn delete(&self, world: Uuid, item: SavedId) -> Result<(), BackupFault>;
pub async fn drop_old(&self, world: Uuid) -> Result<(), BackupFault>;
pub async fn discard_world(&self, world: Uuid) -> Result<(), BackupFault>;
pub struct MakeBackup { pub world: Uuid, pub scope: BackupScope, pub name: Option<String>, pub tags: Vec<String>, pub made_by: Uuid, pub automatic: Option<AutomaticReason>, pub now: i64 }
pub enum BackupFault { NotFound, Listed(Vec<String>), Damaged { file: String, reason: String }, Invalid(String), Io(std::io::Error), Data(DataError) }
```

- Produces: `AUTOMATIC_CHECKPOINT_OVER: usize = 100`, `AUTOMATIC_KEPT: usize = 20`, `WsState::with_checkpoints(self, store: Arc<CheckpointStore>) -> Self`. The registry gives the store to each room.

**The folder of one world:** `<backup folder>/worlds/<world id>/`

| File | Holds |
|---|---|
| `documents/<document id>.<hash>.json.gz` | One backup. The first line has the facts: format version, document type and name, when, who. The rest is the document as stored with its `created_seq`. |
| `backups/<document id>.<hash>.json` | The name, tags, time, maker and reason of a backup that was asked for alone, or named or tagged later. |
| `checkpoints/<checkpoint id>.list.json.gz` | Its backups, each with document id, type, name, parent and whether the scope named it. A world checkpoint also has the settings rows. |
| `checkpoints/<checkpoint id>.json` | Name, tags, scope, time, maker, reason, number of documents by type, size. Written last: no such file, no checkpoint. |

**Names.** Every file name is made of ids and a hash, so it is legal on every system. A person's name for a thing is inside the file. A caller's text becomes a `Uuid`, or a `BackupId` (a `Uuid`, a dot, 32 hex digits), before a path is built from it. So a caller cannot name a path outside the world's folder. A link in place of a file is not followed. A file with any other name is ignored.

**Unchanged documents.** The hash is the first 16 bytes of the SHA-256 of the document text. A document whose hash already has a file is not written again. The `seq` column of the documents table would be cheaper to compare, but it does not do: restoring a whole-server backup winds the number back while these files stay, so one number could stand for two contents.

**Writing.** Each file is written under a `.tmp` name in the same folder, flushed to disk and renamed. The order is documents, then the list, then the checkpoint's own file. After a crash the documents already written are used by the next backup. A lock per world keeps a new backup and a deletion apart.

**No index in the database.** A list reads only the small files in `checkpoints` and `backups`. A document's saved versions are the files whose name starts with its id. Only two things read the lists of other checkpoints: showing which checkpoints hold a version, and deleting. Step 2 measures the list with 200 checkpoints of a world with 5,000 documents. Over 500 ms, stop and tell the user the number before adding an index.

**Damage.** Reading checks the hash of a document and the shape of the rest, and unpacks at most 64 MiB. A file that fails is a `SavedRow::Damaged` with its file name and the reason; the rest of the list still shows. Reading or restoring it is refused with the same reason. While any checkpoint's list cannot be read, deleting another checkpoint leaves the document files in place, since the broken one may need them.

**Making.** The documents of the scope and everything under them are read in one transaction. One document gives a backup, more than one a checkpoint. The scope "world" always gives a checkpoint, because of the settings. When nothing changed since a backup asked for alone, `make` returns that one with `unchanged: true` and applies a name or tags that were given. Default names: the document's name, else its type; "N documents"; the type; the world's name; "Before a large change"; "Before a restore". Names have 1 to 255 characters and tags go through `normalize_tags`, as for assets. A scope that names an unknown document is `NotFound`; a type with no document is `Invalid`.

**Types.** `document_types` counts the documents of each type the world holds now. So a type that a module adds is listed by itself. `standalone` is true when at least one document of the type has no parent, or sits in a folder or under its own type. Those come first (scenes, actors, items, notes). Types that only live inside others (walls, combatants) come after.

**The server's own checkpoint.** `commit_ops_locked` counts with `count_changed`, which includes what sits under a deleted document. Over `AUTOMATIC_CHECKPOINT_OVER`, unless the write is a dry run or its origin is `BackupRestore`: it runs the write as a preview, so a call that would be refused makes nothing; then it makes a world checkpoint; then it writes. A failed checkpoint refuses the call with "no backup could be made, so nothing was changed". After the write `drop_old` runs; a failure there is logged. A dry run adds the note "the real call makes a checkpoint first".

**Deleting.** A backup that a checkpoint lists is refused as `Listed` with those checkpoints' names. Deleting a checkpoint also takes the documents that no other checkpoint lists and that have no file in `backups`. The files are first moved into one folder `removed-<uuid>` beside them, the checkpoint's own file first, and that folder goes to `Trash::discard` as one entry. A `removed-` folder left by a crash goes to the trash at the next start. `drop_old` counts server-made checkpoints and server-made single backups together, and removes the oldest over `AUTOMATIC_KEPT` in the same way. Deleting a world sends its folder to the trash, beside its assets.

**The whole-server backup** keeps its own folders in the same place. Its list already skips a folder without `world.db`, so `worlds` never shows and is never pruned. `resolve_backup` accepts any folder name, though, so a request to delete "worlds" would throw every world's backups away: it refuses that name from now on. A whole-server backup copies the database and the assets, and not this folder.

- [ ] **Step 1:** Write the types, the files and the store.
- [ ] **Step 2: Run it once** on a copy of a real world, from a scratch test: a world checkpoint, a second one right after, and one after changing three documents. Write down times, sizes and the number of new files, and the time of a list with 200 checkpoints of 5,000 documents. Show the numbers to the user.
- [ ] **Step 3: Write the tests.** `checkpoint/tests.rs`:
  - `one_document_is_a_backup_and_a_scene_with_walls_is_a_checkpoint`; a type and a group give checkpoints; a world's holds a whisper and the settings rows.
  - `an_unchanged_document_is_not_saved_again`: two checkpoints with one change between them add one file, and the second lists the first's files.
  - `the_same_number_with_other_content_is_saved_again`: a document with the same `seq` and other text gets a new file.
  - `a_checkpoint_without_its_own_file_is_not_listed`, and its documents are used by the next one.
  - `a_damaged_file_is_named_and_the_rest_is_listed`: a cut list, a changed byte in a document, text that is no JSON. Reading each gives `Damaged`.
  - `a_backup_in_a_checkpoint_cannot_be_deleted_alone`; `deleting_a_checkpoint_keeps_what_another_lists`; `a_deleted_checkpoint_is_one_entry_in_the_trash`; `with_a_damaged_list_no_document_file_is_removed`.
  - `the_oldest_server_made_one_is_dropped`: with 21, and an older one a person asked for is still there.
  - `a_type_added_by_a_module_is_listed_with_its_count`: a document of type `mock-vehicle`.
  - `only_ids_become_paths`: `..`, `a/b`, `C:\\x`, a `Uuid` with a tail, and a 31-digit hash do not parse as `SavedId`.
  - `names_and_tags_live_in_the_files`: a new store on the same folder lists them.
  `backup/catalog/tests.rs`: `the_world_backups_folder_is_no_whole_server_backup`: not listed, not planned for pruning, and `resolve_backup(root, "worlds")` is an error.
  `ws/room/tests/checkpoints.rs`: `a_call_over_100_documents_makes_a_checkpoint_first`: 101 updates give one, which holds the values from before; 100 give none; deleting a scene with 100 walls gives one. `a_refused_large_call_makes_no_checkpoint`; `a_large_call_whose_checkpoint_fails_is_refused` (the root is a file). In `src/server/src/http/tests/world_backups.rs` (new, declared in `http/tests.rs`): `deleting_a_world_trashes_its_backups`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat checkpoint`, `cargo test -p shadowcat`, `pnpm lint:walk-sites` pass. If the last one names the new folder reads, add them to `scripts/walk-sites.json` with their reason.
- [ ] **Step 5: Commit** with subject `feat: the server keeps backups and checkpoints of a world as files`.

### Task 23: Restore documents, and restore a world

**Files:**
- Create: `src/server/src/ws/room/restore.rs`, `src/server/src/data/sqlite/world_restore.rs`
- Modify: `src/server/src/data/sqlite.rs` (`connect` and the checks named below), `src/server/src/ws/room.rs`, `src/server/src/ws/room/registry.rs`, `src/server/src/ws/conn.rs` (`replay`, the send loop), `src/server/src/agent/events.rs`, `src/server/src/agent/session.rs`, `src/client/shell/src/lib/worldSession.svelte.ts` (`#reloadWorldState`)
- Test: `src/server/src/ws/room/tests/restore.rs`, `src/server/tests/world_restore.rs`, `src/client/shell/src/lib/worldSession.test.ts`

**Interfaces:**
- Consumes: Task 22.
- Produces: `Room::restore_documents(&self, repo: &SqliteRepository, ctx: &PermissionContext, saved: Vec<SavedDocument>, ts: i64) -> Result<RestoreReport, DataError>`.
- Produces: `RoomRegistry::restore_world(&self, state: &AppState, ctx: &PermissionContext, world: Uuid, checkpoint: Uuid, ts: i64) -> Result<RestoreReport, DataError>`.
- Produces: `RestoreReport` (index file); `SqliteRepository::replace_world_rows(&self, world: Uuid, saved: &SavedDocuments) -> Result<i64, DataError>`, which returns the new sequence number.
- Produces the table `world_restores(world_id TEXT PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE, seq INTEGER NOT NULL)`, made at every start like the key table in Task 8. It holds no backup, only the number below which a world's events no longer count.

**Restoring documents.** For one backup, some backups of a checkpoint, and a whole checkpoint of anything but a world. It holds `publish_guard` from start to end.

| Now | Operation |
|---|---|
| Missing | `Create` as saved, parents first |
| There, other parent | `Move` |
| There, other content | One `Update` with each top-level field that differs, whole |
| Equal | None |

Rules:
- Everything else is left alone, documents made since included.
- The saved parent is gone and is not in the same restore: a document that may stand alone goes to the top level, and the report lists it under `moved_to_top`. A combatant, a combat group or a combat history cannot. Neither can a token, wall, light, region, drawing or area template, which mean nothing without their scene. Then the whole restore is refused as `invalid`, and the text names the document and says to restore its parent too.
- An owner whose account is gone is left out.
- The writes go through the room's ordinary write path with `WriteOrigin::BackupRestore`, as one command. Open tabs get it as an ordinary event. It fires no region triggers. The new origin joins both matches in `WriteOrigin` (`is_server_authored`, `skips_capability_gates`).
- For this origin only, these checks allow it: a new or changed `audio-state`, `system-defaults` or `message` document; the paths `/base`, `/source` and `/schema_version` in an `Update`; and `Create` keeps the saved `base`, permission overrides and combat resources in place of making them anew. The engine-body, size, containment and wall checks run as always. A config document whose type exists once per world and now has another id is refused, with its name.
- Before it: the operations run once as a preview, so a restore that would be refused makes nothing. Then the server backs up the documents it is about to change, as they are now, with the reason `BeforeRestore`. When every one of them is missing now, there is nothing to save and `safety` is empty.

**Restoring a world.** For a whole world checkpoint. In this order:
1. Read every backup of the checkpoint and its settings. Run each document through `normalize_engine_opt`. One that is damaged or fails refuses the restore with its name, before anything changes.
2. Hold the live room's `publish_guard`. Make a world checkpoint with the reason `BeforeRestore`.
3. `RoomRegistry::begin_delete(world)`, so no connection opens a room in between. `finish_delete` runs on every way out, also after an error.
4. One transaction, `replace_world_rows`: with foreign keys checked at the end, write every saved document, keeping `created_seq`; then delete the documents the checkpoint does not hold, children first, with `delete_document_tx`. Not "delete all, then insert": that would take every asset out of its folder. Then write the five settings rows, work out the folder tags of assets again, raise `worlds.seq` by one and store that number in `world_restores`. Search text follows each write. An owner whose account is gone is left out.
5. Mark the old room as retired. `commit_ops_locked` on a retired room answers `conflict` ("the world was restored; read it again"), so a call that was under way cannot write old state.
6. Close every connection with `RoomEvent::Restart`, a new kind that ends the socket without the frame that tells a tab it was removed. The tab connects again by itself.
7. Open the new room from the database, and run `reseed_world_config`.

The room's own memory (moves under way, open portal offers, the ring of recent events, sound timers) ends with the old room. This is the same as after a server start: the music of the active scene starts again when a person enters. The combat clock is in documents and comes back as saved. Seen areas stay for scenes that stay; a scene that is made again starts unseen. A picture deleted since shows as missing, and files added since stay.

**How tabs reload.** `RoomRegistry::get_or_create` reads the number in `world_restores` into the room. `replay` starts no lower than one past it, so a tab that asks for older events sees the gap it already knows (`onReplayGap`) and loads the world again. `events_wait` gives `gap: true` below the same number. `#reloadWorldState` also calls `reconcileInstalledModules`, because the enabled modules may have changed. The undo stack empties there already (Task 20). An agent's session goes on; `AgentSessions::touch` marks the agent in the new room at its next call.

- [ ] **Step 1:** Write the restore of documents.
- [ ] **Step 2:** Write the restore of a world.
- [ ] **Step 3: Run it once.** Two browsers, GM and player. Make a world checkpoint; change an actor, delete a scene, send chat, put an asset in another folder; restore only the scene and what was in it; then restore the whole world and watch both reload. Record both to show the user.
- [ ] **Step 4: Write the tests.**
  `ws/room/tests/restore.rs`:
  - `a_changed_document_goes_back_and_a_deleted_one_returns`: id, owner, permissions, `base` and parent equal the saved ones; a wall added since is still there; an actor not in the restore is unchanged.
  - `some_documents_come_back_out_of_a_world_checkpoint`: a scene with its walls and one chat message, of five changed documents.
  - `a_table_whose_folder_is_gone_goes_to_the_top` (in `moved_to_top`), and `a_token_whose_scene_is_gone_is_refused_and_nothing_changes`: no new file either.
  - `a_restore_can_be_taken_back`: restoring `safety` gives the state before.
  - `a_restore_fires_no_triggers`: a token goes back into a region with an enter trigger; no further command follows.
  - `a_player_receives_a_restore_filtered`: the event a player gets lacks the GM-only part.
  `tests/world_restore.rs`:
  - `a_world_goes_back_whole`: documents, chat and settings rows equal those of the checkpoint, and a document made since is gone; members and invites are as they were at the restore; an asset in a folder that stayed is still in it; one in a folder made since has no folder.
  - `open_connections_restart_and_see_a_gap`: the socket closes with no `evicted` frame; a new one that names an old number gets `resync_begin` with `from_seq` above it.
  - `a_write_under_way_does_not_reach_the_restored_world`: a held intent on the old room gets `conflict`.
  - `a_damaged_backup_refuses_the_world_restore`: the world is unchanged and a new connection gets `welcome`.
  - `events_wait_reports_the_restore_as_a_gap`.
  `worldSession.test.ts`: a reload after a gap calls `reconcileInstalledModules`.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat restore`, `cargo test -p shadowcat --test world_restore --test ws_convergence`, `pnpm --filter @shadowcat/shell test worldSession` pass.
- [ ] **Step 6: Commit** with subject `feat: a backup, a checkpoint or some of its documents can be put back while the world is open`.

### Task 24: Backup tools and routes

**Files:**
- Create: `src/server/src/http/world_backups.rs`, `src/client/core/src/world-backup-rest.ts`, `src/client/core/src/world-backup-rest.test.ts`, `src/client/core/src/e2e/tools/backups.e2e.test.ts`
- Modify: `src/server/src/http/mod.rs`, `src/server/src/commands/list.rs`, `src/server/src/agent/route_tools.rs`, `src/server/src/agent/door.rs` (`get_info`), `src/client/core/src/index.ts`
- Test: also `src/server/tests/dry_run.rs`, `src/server/tests/agent_keys.rs`

**Interfaces:**
- Consumes: Tasks 22 and 23; `Caller`, `accept_agent_key`, `call_route_tool`.
- Produces, each a route for the GM (`require_gm`) that also takes a key, and a tool on the same handler. An `item` is the id of a checkpoint or of a backup; the two forms differ, so one parameter does for both.

| Tool | Route under `/api/worlds/{id}` | Answer |
|---|---|---|
| `backup_create { scope, name?, tags? }` | `POST /backups` | `Made` |
| `backup_list { q?, tags?, doc_type?, scope?, automatic?, document?, offset?, limit? }` | `GET /backups` | `SavedPage`: checkpoints first, then single backups, each newest first. With `document`: the saved versions of that document |
| `backup_types {}` | `GET /backup-types` | `BackupTypeCount[]` |
| `backup_documents { item, q?, doc_type?, offset?, limit? }` | `GET /backups/{item}/documents` | `{ entries: CheckpointEntry[], next_offset }` |
| `backup_document { item, document }` | `GET /backups/{item}/documents/{document}` | The document as saved, nothing left out |
| `backup_update { item, name?, tags? }` | `PATCH /backups/{item}` | `SavedRow` |
| `backup_restore { item, documents?, children? }` | `POST /backups/{item}/restore` | `RestoreReport` |
| `backup_delete { item }` | `DELETE /backups/{item}` | 204 |

- Produces, in `world-backup-rest.ts` on `apiPath`: `createWorldBackup`, `listWorldBackups`, `listBackupTypes`, `listBackupDocuments`, `getBackupDocument`, `updateWorldBackup`, `restoreWorldBackup`, `deleteWorldBackup`, each with the world's id first. The names `listBackups`, `restoreBackup` and `deleteBackup` belong to the whole-server backup.

`limit` is 50 by default and at most 200. `backup_restore` on a world checkpoint with no `documents` restores the world. In every other case it restores documents: the named ones, or all. `children` is true by default and adds what sat under a named document in that checkpoint. It has `DryRun::Supported`. A dry run of documents gives the operations as any other. A dry run of a world changes nothing, makes no checkpoint, and gives a note with the number of documents that go back, return and leave. The other tools that change something have `NotApplicable`, because they change no document.

`BackupFault` maps to a tool error: `NotFound` → `not_found`; `Listed` → `conflict`, with the checkpoints' names; `Damaged` and `Invalid` → `invalid`, with the reason; `Io` → `internal`. A server with no backup folder set up answers `unavailable`.

`get_info` gains one line: before risky work made of many calls, make a checkpoint with `backup_create`, and put it back with `backup_restore` when the work went wrong.

- [ ] **Step 1:** Write the routes, the entries and the client functions.
- [ ] **Step 2: Run it once.** With the terminal agent: back up all actors, change three, read one as saved, put that one back, then the rest. Keep the output to show the user.
- [ ] **Step 3: Write the tests.** Tool tests, a `does` and a `refuses` for each of the eight. `backup_document` `does: shows a whisper as it was saved`. `backup_restore` `does: one scene with its walls out of a world checkpoint, and the rest stays`, `does: a whole world`. `backup_list` `does: the versions of one document from two checkpoints`. Each `refuses` uses an item of a second world the same GM runs (`not_found`); `backup_create` refuses a document that is not there; `backup_delete` also `refuses: a backup a checkpoint lists` (`conflict`). In `dry_run.rs`: `backup_restore` for documents and for a world, both through `assert_untouched`, which now also compares the names of the files in the backup folder. In `agent_keys.rs`: `a_player_reaches_no_backup`: 403 on all eight routes with a player's login. In `src/server/src/http/tests/world_backups.rs`: `an_item_with_a_path_in_it_is_refused`: `..%2F..%2Fx` → 404 and no file read. Rest functions: the path carries the base path, and an error answer becomes the thrown text.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat`, `pnpm --filter @shadowcat/core test`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm lint:route-prefix` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM and a program can make, read and restore backups`.

### Task 25: The backup browser

**Files:**
- Create: `src/modules/backup-browser/` with `package.json`, `tsconfig.json`, `svelte.config.js`, `typedoc.json`, `vitest.config.ts`, `vitest.setup.ts` (copies of the scene browser's, with the new name), `src/index.ts`, `src/BackupBrowserPanel.svelte`, `src/BackupFilters.svelte`, `src/CheckpointRow.svelte`, `src/SavedDocument.svelte`, `src/restoreText.ts`, `src/BackupBrowserPanel.test.ts`, `src/CheckpointRow.test.ts`, `src/SavedDocument.test.ts`, `src/restoreText.test.ts`; `docs/site/modules/backup-browser.md`; `src/client/ui-kit/src/backupNav.svelte.ts`, `src/client/ui-kit/src/backupNav.test.ts`; `src/client/shell/e2e/backup-browser.spec.ts`
- Modify: `src/client/shell/src/App.svelte` (the module list), `src/client/shell/package.json`, `pnpm-lock.yaml`, `src/client/ui-kit/src/appContext.ts`, `src/client/ui-kit/src/index.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/client/ui-kit/src/__fixtures__/SurfaceHarness.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/.vitepress/config.mts`, `docs/site/modules/index.md`

**Interfaces:**
- Consumes: `world-backup-rest.ts`, `docTypeLabel`; from ui-kit `TagChips`, `Select`, `EmptyState`, `scrollFade`, `ContextMenu`, `RowMenuButton`, `createContextMenuTrigger`, `createArrowGroup`, `confirmDialog`, `promptDialog`, `SystemTreeEditor`.
- Produces: the panel `backup-browser:panel` (`icon: "archive"`, `group: "content"`, order 7, `gmOnly: true`).
- Produces: `BackupNav` (index file), in the shape of `SettingsNav`; on the context as `AppContext.backupNav`.
- Produces: `restoreText(ctx: AppContext, what: { item: SavedRow; chosen: CheckpointEntry[] | null }): { titleKey: string; messageKey: string; messageParams: Record<string, string | number> }`.

**List.** Checkpoints first, as folders, then single backups. A row has the name; the scope in words ("World", "Actors", "Crypt", "12 documents"); time; size; tags; and "Auto" for a server-made one. Above it a search field and a "Filters" button with tags, type, scope and "Auto", laid out like the asset browser's `FilterBar.svelte`. It loads 50 rows at a time and more as it scrolls. A damaged file shows as a row with "Damaged" and the reason, and offers only "Delete".

**One document's versions.** When a document's menu opened the panel, a chip with the document's name shows and can be removed. The list then has that document's saved versions, each with its time and the checkpoints that hold it.

**Inside a checkpoint.** Opening the folder loads its documents: rows with a checkbox, name and type, children under their parent, with a search field and a type filter above when there are more than 50. Checking a row checks what is under it; each can be unchecked. Choosing a document shows it as it was saved, read-only, in `SystemTreeEditor` with `readOnly` and the whole document as its root. Nothing is hidden, whispers included. On a phone the document covers the list, with "Back".

**Row menu,** by the "..." button, right click or long press: Restore, Rename, Tags, Delete. "Restore" on a checkpoint puts back the checked documents, or the whole when none is checked. "Rename" uses `promptDialog`. "Delete" asks first and says it goes to the server's trash; for a checkpoint it says that saved versions no other checkpoint lists go too. A backup inside a checkpoint has only "Restore" and "Rename"; naming it makes it a single backup as well, which stays when the checkpoint goes.

**Restore asks first.** The text says what will be put back. For documents: how many, by name up to five, that everything else stays, and that their present state is saved first. For one version of a document that had others in it, such as a scene: that only the scene itself goes back, and that its checkpoint holds the rest. For a world: that all documents, chat and settings go back to the time of the checkpoint, that work since then leaves the world but is kept in a checkpoint made first, that everyone reloads, and that files, members and invites stay. The world's button is red. After it a notice says what came back, and names documents that went to the top level.

- [ ] **Step 1:** Build it.
- [ ] **Step 2: Run it once** in a real browser at phone, tablet and desktop width, on a world with a few hundred documents and 60 checkpoints. Take screenshots of the list, an open checkpoint, a saved document and both restore texts to show the user.
- [ ] **Step 3: Write the tests.** `BackupBrowserPanel.test.ts`: a search, a type and a scope filter reach `listWorldBackups` as parameters; a pending `backupNav` request shows its chip and is used once; a damaged row shows its reason and no "Restore". `CheckpointRow.test.ts`: its documents are asked for only when it opens; checking a scene checks its walls; "Restore" sends the checked ids with `children: false`; "Cancel" sends nothing. `SavedDocument.test.ts`: no input is enabled. `restoreText.test.ts`: one document, seven documents, a single scene version, a world. `backupNav.test.ts`: `consume` empties it. `backup-browser.spec.ts`, one path from end to end: back up an actor through its route, rename the actor, find the backup by name, open it, see the old name, restore, see the old name on the actor; a player has no such panel.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:scroll-fade`, `pnpm lint:aria-labels`, `pnpm build:all`, `pnpm --filter @shadowcat/shell e2e backup-browser` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM browses, opens and restores backups in a panel`.

### Task 26: "Back up" in the settings and in document menus

**Files:**
- Create: `src/modules/settings/src/WorldBackupSection.svelte`, `src/modules/settings/src/WorldBackupSection.test.ts`, `src/client/ui-kit/src/backupMenu.ts`, `src/client/ui-kit/src/backupMenu.test.ts`
- Modify: `src/modules/settings/src/Settings.svelte`, `src/modules/settings/src/index.ts`, `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/DocFolderTree.svelte`, `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/modules/actors/src/ActorsPanel.svelte`, `src/modules/notes/src/NoteTree.svelte`, `src/modules/tables/src/TablesPanel.svelte`, `src/modules/audio/src/AudioPanel.svelte`, `src/client/ui-kit/src/locales/en.ts`, `src/modules/settings/src/userSettingsTransfer.ts` (`BUILTIN_CATEGORIES`), `docs/site/modules/settings.md`, `src/client/shell/e2e/backups.spec.ts`, `src/client/shell/e2e/backups-restore.spec.ts`, and `base-controls.spec.ts`, `cover-support.ts` and `onboarding.spec.ts` in the same folder, which press "Back up now"
- Test: the test file of each changed panel, `src/modules/settings/src/Settings.test.ts`, `src/modules/settings/src/index.test.ts`, `src/modules/settings/src/userSettingsTransfer.test.ts`, `src/client/shell/e2e/backup-browser.spec.ts`

**Interfaces:**
- Consumes: `createWorldBackup`, `listBackupTypes`, `BackupNav`, `docTypeLabel`.
- Produces: `export function backupMenuItems(ctx: AppContext, doc: { id: string; name: string | null }): ContextMenuItem[]`. For a GM it gives "Back up" and "Restore" after a divider; for anyone else an empty list. "Back up" makes the backup and shows a notice with "Open"; for an unchanged document the notice says it was already saved. "Restore" calls `ctx.backupNav.open({ document: id, name })` and opens `backup-browser:panel`.

**Settings.** A new category "Backups" (id `backups`), between "Invites" and "Server". The GM's part has one choice of what to back up, a name field that may stay empty, "Back up", and "Browse", which opens the panel. The choice starts with "World" and then lists what `listBackupTypes` gives, each with its count: "Actors (24)". That list comes from the documents in the world at that moment. So a type a module adds is there as soon as one such document exists, under the module's own label, or under the type's name when the module gives none. For an admin, `BackupManager` moves from "Server" into this category as its own part, headed "Server"; nothing else about it changes.

**Menus.** The two items go into the row menus of scenes, actors, notes, tables, table folders and playlists. Playlist rows have no menu today; they get one with these two items, by "...", right click and long press. `DocFolderTree` takes `backup?: boolean`, which the tables panel sets. The asset browser does not set it, because a backup of an asset folder would not hold its files.

- [ ] **Step 1:** Build it. Look at both parts of the settings and one menu at the three widths; take screenshots to show the user.
- [ ] **Step 2: Write the tests.** `WorldBackupSection.test.ts`: the choice lists the types the server gave, one with a module's label and one with a bare type name; "Back up" on a type sends `{ kind: "type", doc_type }`. `backupMenu.test.ts`: two items for a GM, none for a player; "Restore" sets the request and opens the panel. One case in the test file of each of the five panels: the row's menu holds both items for a GM. `backup-browser.spec.ts`: right click on an actor, "Back up", then "Restore" shows the panel with that one version. `Settings.test.ts` lists the new category in its order, and `userSettingsTransfer.test.ts` has it among those that cannot be reset. Every browser test that presses "Back up now" opens the new category first.
- [ ] **Step 3: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:aria-labels`, `pnpm --filter @shadowcat/shell e2e backup base-controls onboarding` and each spec that uses `withHeldNotice` pass.
- [ ] **Step 4: Commit** with subject `feat: back up a world, a type or a document from the settings and from menus`.

### Task 27: The key screen and the roster mark

**Files:**
- Create: `src/modules/settings/src/AgentKeys.svelte`, `src/modules/settings/src/AgentKeys.test.ts`, `src/client/core/src/agent-rest.ts`, `src/client/core/src/agent-rest.test.ts`, `src/client/shell/e2e/agents.spec.ts`
- Modify: `src/modules/settings/src/Settings.svelte` (the built-in categories), `src/modules/settings/src/userSettingsTransfer.ts` (`BUILTIN_CATEGORIES`), `src/client/core/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`, `src/client/ui-kit/src/appContext.ts` (`agents: ReadonlySet<string>`), `src/client/shell/src/lib/worldSession.svelte.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/client/ui-kit/src/__fixtures__/SurfaceHarness.svelte`, `src/modules/topbar/src/Presence.svelte`, `docs/site/modules/settings.md`
- Test: also `src/modules/topbar/src/Presence.test.ts`, `src/modules/settings/src/Settings.test.ts`

**Interfaces:**
- Consumes: the key routes of Task 8; `AgentPresence` and `Welcome.agent_users` of Task 9.
- Produces, in `agent-rest.ts` on `apiPath`: `listAgentKeys()`, `createAgentKey(label: string)`, `revokeAgentKey(id: string)`.

- **"Agents"** is a settings category for the GM, with the same visibility rule as "Invites". Its id is `agents`, because "Shortcuts" already uses `keys`.
- **Keys** follows `InviteManager.svelte`: a name field and a "Create" button; the new key once, in a read-only field with "Copy", with one line under it to paste into a terminal; the list with name, last use ("never" when none) and "Revoke" behind `confirmDialog`. The line holds this world's door address, made with `apiPath` and the page's origin, and the key in the `Authorization` header. The text says the key cannot be shown again.
- **Roster:** `Presence.svelte` shows a small agent icon beside a member whose id is in `ctx.agents`, with a translated text label, as its other badges do.

- [ ] **Step 1:** Build the section and the mark. Open them in a real browser at phone, tablet and desktop width, with one live agent session. Take a screenshot of each to show the user.
- [ ] **Step 2: Write the tests.** `AgentKeys.test.ts`: the key is shown after "Create" and is gone after the list reloads; "Revoke" asks first. `agent-rest.test.ts`: the path carries the base path, and an error answer becomes the thrown text. `Presence.test.ts`: the mark shows for a member in `agents` who is offline, and that member still shows as offline. `agents.spec.ts`, one browser test from end to end: make a key on the screen, back up an actor with it, use it to change the actor's name, see the mark and the new name, restore from the actor's menu, see the old name.
- [ ] **Step 3: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:scroll-fade`, `pnpm lint:aria-labels` and `pnpm --filter @shadowcat/shell e2e agents` pass.
- [ ] **Step 4: Commit** with subject `feat: a GM manages agent keys in the settings and sees agents on the roster`.
