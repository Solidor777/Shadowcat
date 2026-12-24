# Phase 6: undo and redo in the browser, backups, and the screens for keys and history

Shared types are in the index file's "Interfaces used by more than one task".

**Undo in one paragraph.** The stack lives in the tab. It only remembers which confirmed changes were the person's own, in order. To undo one, the tab names it, and the server puts it back from what it recorded when the change was made. The answer names the command that did this, and redo takes back that command in the same way. So a chain of undo and redo stays exact.

**Backups in one paragraph.** A backup is a file with one document in it. A checkpoint is a file with a list of backups. Both lie in the server's backup folder, one folder per world, and there is no table for them in the database. There are three kinds, and each is put back on its own: documents (one, some, one type, a world), a world's settings, and a server backup, which is one world checkpoint for every world. Every restore is an ordinary write in the room, so open tabs follow it like any other change. No restore touches accounts, passwords, members, invites, agent keys or uploaded files, and no backup holds an agent key.

**Words.** "Own change" means a change to documents sent from this tab: through `dispatchIntent`, `moveRequest`, `toggleDoor`, `placeEffect`, or `choosePortal` with a destination. "Server-made" means a backup or checkpoint the server made by itself.

### Task 19: The server records what a person's own change did

The event log keeps every command, with its author, its old and new values, and a full copy of everything deleted. Three things are missing for undo:
- **Whose change it was.** The author column is not enough: what the server does because of a change (trap effects, combat steps, chat, doors) carries the same author. The origin of a write is not stored.
- **What was there before.** The logged old value is what the browser sent. An absent key and a key that held `null` both read as `null`. A new key can also make the objects above it.
- **Which write belongs to a move.** A move is two commands: the position, and right after it the movement it spent.

**Files:**
- Create: `src/server/src/data/undo_record.rs`, `src/server/src/data/undo_record/tests.rs`, `src/server/src/data/sqlite/tests/undo_record.rs`
- Modify: `src/server/src/data/mod.rs`, `src/server/src/data/snapshot.rs` (`StoredCommand`, `WriteTag`), `src/server/src/data/sqlite.rs` (`apply_correlated_intent`), `src/server/src/data/sqlite/assets.rs` (`reparent_assets_of_deleted_folder` returns the ids it moved), `src/server/src/data/sqlite/tests/mod.rs` (declares the new file), `src/server/src/ws/room.rs` (`publish_intent`, `commit_ops_locked`), `src/server/src/ws/room/movement.rs` (`execute_move`)

**Interfaces:**
- Consumes: `WriteTag` (Task 17), `current_call` (Task 9).
- Produces: `UndoKind` (without `Door`, `Placed` and `Portal`, which Task 21 adds), `Spent`, `UndoRecord`, `MovedFiles`, `DocTrace`, `FieldTrace`, `Place` (index file); `StoredCommand.undo: Option<UndoRecord>`, left out of the JSON when empty, so older rows still load; `WriteTag.undo: Option<UndoKind>`.
- Produces, in `undo_record.rs`:

```rust
/// What differs between two stored forms of one document, without `updated_at`.
pub(crate) fn trace(before: &Value, after: &Value) -> Vec<FieldTrace>;
/// The changes that turn `current` into `target`, as one Update writes them; every `old` is the present value.
pub(crate) fn changes_between(current: &Value, target: &Value) -> Vec<FieldChange>;
```

- Changes: `Room::commit_ops_locked` takes a `WriteTag` in place of `intent_id`. It sets `preview` itself, as Task 17 does.

**The trace.** `trace` goes down through objects and stops at the first value that differs. A list is one value, kept whole before and after. The exception is an embedded collection (`/embedded/<name>`): its children are matched by their id, and the path holds the id in place of the position. A child that was added or removed is one entry, with its position in `index`. `before: None` means the key was absent, and `Some(Value::Null)` means it held `null`. A key the server works out from others (a note's drawn text) is left out; the server works it out again when its source is put back.

**When it is written.** Only when `WriteTag.undo` is set:

| Write | `WriteTag` |
|---|---|
| `publish_intent` | `intent_id` as now, `undo: Own` |
| The position commit of `execute_move` | `intent_id`: the move's `request_id`; `undo: Move` |
| The movement commit right after it | `undo: SpentFor { seq, spent }`: the number of the position commit, and the combatant, the amount its resource really lost, and the round and turn of the combat at the move. `ResolvedBudget` gains `round` and `turn` for this |
| Any write inside a call of a program with a key (`current_call()` is set) | `undo: None`; `commit_ops_locked` takes it out. So a program with the same user's key does not use up that person's 100 changes |
| Everything else, web routes included | `undo: None` |

Each document an `Update` changed has one `DocTrace`, over the whole command. `by_server` names the documents that only the server's own operations changed: tables lifted out of a deleted folder, redrawn pictures of linked tokens, roles of walls. A token whose position changed also gets `place`: the scene, position and elevation it had before. When a folder is deleted, `files` lists the files that moved out of it and where to. The record stays on the server; no frame carries it.

A move's event now carries an intent id, which goes to its author only. A tab treats an id it did not send as no prediction of its own (`OptimisticClient.applyCommand`), so nothing changes for a tab before Task 23.

- [ ] **Step 1:** Write `undo_record.rs`, the fields and the calls.
- [ ] **Step 2: Run it once.** As GM and as a player in a running combat: rename an actor, set a token's light where it had no overrides, move a token. Read the last rows of `world_events` and show their records to the user. Write down how much longer the rows are.
- [ ] **Step 3: Write the tests.** `undo_record/tests.rs`:
  - `an_absent_key_and_a_null_key_differ`: `{"a":{}}` and `{"a":{"b":null}}` against `{"a":{"b":1}}` give `before: None` and `before: Some(Value::Null)`.
  - `an_object_made_on_the_way_is_one_entry`: from `{"overrides":null}` to `{"overrides":{"light":1}}` the only path is `/overrides`.
  - `an_embedded_child_is_named_by_its_id`: a change in the second item, an added item and a removed one give three entries, and the two last have an `index`.
  - `changes_between_turns_one_into_the_other`: table-driven over a changed value, a removed key, a changed list, a changed embedded child and a removed one. Applying the result to `current` with `apply_field_change` gives `target`.
  `data/sqlite/tests/undo_record.rs`:
  - `only_a_persons_own_change_has_a_record`: an intent has one; a trigger's write, a chat message, a combat step, a template pull and an intent inside `in_call` have none.
  - `what_the_server_added_is_marked`: changing an actor's picture traces the linked tokens and lists them in `by_server`; deleting a folder of tables lists the tables; deleting an asset folder lists its files; setting a scene's `wallsVisible` lists its walls.
  - `a_row_without_a_record_still_loads`.
  In `src/server/src/ws/room/tests/movement_budget.rs`: `the_spent_movement_names_its_move`: the second row has `SpentFor` with the number of the first, the amount, the round and the turn, and the first has `Move` with the `request_id` and the place the token came from.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat undo_record`, `cargo test -p shadowcat movement_budget`, `cargo test -p shadowcat --test ws_convergence`, `pnpm --filter @shadowcat/shell test worldSession` pass.
- [ ] **Step 5: Commit** with subject `feat: the event log records what a person's own change replaced`.

### Task 20: Putting a change back on the server

This task builds the way through and everything for changes sent as an intent. Task 21 adds moves, doors, placed effects and portals.

**Files:**
- Create: `src/server/src/ws/room/undo.rs` (the way through), `src/server/src/ws/room/undo/build.rs` (what to write), `src/server/src/ws/room/undo/lists.rs`, `src/server/src/ws/room/undo/lists/tests.rs`, `src/server/src/ws/room/tests/undo.rs`
- Modify: `src/server/src/data/command.rs` (`WriteOrigin::Undo`), `src/server/src/data/repository.rs`, `src/server/src/data/sqlite.rs`, `src/server/src/data/sqlite/documents.rs` (`delete_document_tx`), `src/server/src/data/sqlite/assets.rs`, `src/server/src/data/sqlite/token_art.rs`, `src/server/src/data/sqlite/tests/rows_and_validation.rs` (the two tests named below), `src/server/src/ws/room.rs` (`publish_correlated`), `src/server/src/ws/room/triggers.rs`, the fake repository in `src/server/src/ws/vfx/tests.rs`

**Interfaces:**
- Consumes: Task 19; `authorize_create_intent`, `authorize_update_access`, `authorize_update_change`, `descendants_first`, `diff_region_membership`.
- Produces, in `undo.rs`:

```rust
pub struct UndoRequest { pub request_id: Uuid, pub change: ChangeRef, pub ts: i64 }
pub struct PutBack { pub command: Option<Command>, pub now: Option<ChangeRef>, pub notes: Vec<UndoWarning> }   // notes: not yet filtered for the person
pub enum UndoRefusal { Impossible(String), Forbidden(String), NotNow(String) }   // Impossible: it can never be put back; the other two may work later
impl Room { pub async fn put_back(&self, repo: &dyn Repository, ctx: &PermissionContext, req: UndoRequest) -> Result<PutBack, UndoRefusal>; }
```

- Produces, in `lists.rs`: `pub(crate) fn merge_list(before: &[Value], after: &[Value], present: &[Value]) -> Option<Vec<Value>>`.
- Produces: `ChangeRef`, `UndoWarning`, `UndoWarningKind` (index file); `UNDO_KEPT: usize = 100` in `undo.rs`.
- Produces, on `Repository`:
  - `stored_command(&self, world: Uuid, seq: i64) -> Result<Option<StoredCommand>, DataError>`
  - `own_changes_after(&self, world: Uuid, author: Uuid, seq: i64) -> Result<Vec<StoredCommand>, DataError>`: rows with an `UndoRecord`, oldest first. It stops reading after 100 that are not a `Reversal` or `SpentFor`.
  - `changed_by_others(&self, world: Uuid, author: Uuid, after: i64, documents: &[Uuid]) -> Result<Vec<Command>, DataError>`: commands of anyone else after that number that change, move, delete or make again one of these documents, or put a document into one.
  - `folder_has_files(&self, folder: Uuid) -> Result<bool, DataError>`
  - `return_files(&self, world: Uuid, moved: &[MovedFiles]) -> Result<Vec<Asset>, DataError>`
  - `check_rights(&self, ctx: &PermissionContext, wanted: &[RightToCheck]) -> Result<(), DataError>` with `enum RightToCheck { Create(Document), Delete(Document), Update { doc: Uuid, changes: Vec<FieldChange> }, Reparent }`. It calls the functions the write path calls. The delete rule moves out of the delete arm into `authorize_delete(ctx, &Document)`, so both use one; it takes a document, so it can also judge a logged copy.
- Produces: `WriteOrigin::keeps_saved_state(self) -> bool`, true for `Undo` (and for `BackupRestore` in Task 27); `Room::settle_region_membership(&self, token: Uuid)` in `triggers.rs`; `may_stand_alone(doc_type: &str) -> bool` in `build.rs`; `Room::before_write` and `Room::after_write`, the two halves of what `publish_correlated` does around a commit for sound and the session pause.

**The way through.** It holds `publish_guard` from start to end.
1. **Is it theirs?** Read the row. It must have this author, this `change` as its `intent_id`, and a record of any kind but `SpentFor`. Else `Impossible`, with one text for every case: "that change can't be undone". (Until Task 21 a `Move` gives the same.)
2. **Is it one of their latest 100?** `root` is the number of the person's first change: its own, or the stored one for a `Reversal`. When `own_changes_after(root)` holds 100 first changes, the answer is the same `Impossible`. All their tabs count together.
3. **Was it already taken back?** When a later own command with the same `root` took this one back, the answer names that command and nothing is written. So a request that is sent again after a lost connection does no harm.
4. **Build** the operations (table below).
5. **Check the rights as they are now,** on what will be written.
6. **Write** as one command, with `WriteOrigin::Undo`, `intent_id` = the request's id and `undo: Reversal { root, undone, spent: None }`.
7. **Settle.** Update region membership without firing anything, end a glide of the token that is still running, bring files back into their folder, and run `after_write`, so sound and the session pause follow the documents.

**What is written:**

| The change had | Now | Putting back |
|---|---|---|
| Created a document | There | `Delete` with what lies in it, when "Taking away what was created" allows it; else it stays (`kept`). The log keeps all of it, so redo brings all of it back |
| | Gone | Skipped (`gone`) |
| Deleted a document | Gone | `Create` from the logged copy, parents first |
| | There again | Skipped (`already_there`) |
| | Its parent is gone and not coming back too | At the top level when it can stand alone (`moved_to_top`), else skipped (`no_parent`) |
| Moved a document to another parent | There | `Move` back; when that parent is gone, skipped (`no_parent`) |
| Updated a document | There | One `Update`: for each entry of the trace the `before` value; for lists see "Lists" |
| | Gone | Skipped (`gone`) |

- An `Update` is built by putting each `before` into a copy of the present document and calling `changes_between`. So a document gets one `Update`, its old values are the present ones, and every other part stays.
- A present value that is not the recorded `after` gives the note `changed_since`.
- A part inside an embedded document that is gone is skipped (`gone`).
- When the change had made a whole object and someone has added to it since, only the keys the change had filled go out and the object stays.
- A document that can stand alone is decided by `may_stand_alone`: false for a combatant, a combat group, a combat history, a token, wall, light, region, drawing and area template. Task 27 uses it too.
- Nothing left to write: no command, `now: None`.

**Taking away what was created.** With the delete right on it, the document goes with all it holds; when other people had put documents into it, the note is `removed_inside`. Without that right it goes only when all of this holds: the person is still its owner; `changed_by_others` since the creation is empty for it; it holds no document that stays, and no file. A document with something in it that stays, stays too.

**Lists.** When the present list equals the recorded `after`, the recorded `before` is put back. Otherwise `merge_list` works entry by entry. Two entries are the same when both are objects with an equal `id`, or else when their values are equal.
- An entry the change added goes out.
- An entry it removed goes in again, right after the nearest entry that stood before it and is still there, else first.
- An entry it altered gets its old value, with `changed_since` when it had been altered again.
- Every other entry stays as it is and where it is.

`merge_list` gives `None` when the change only changed the order, or when one of the three lists holds the same entry twice. Then the whole old list is put back, with `changed_since`.

**Rights.** They are checked on the operations just built:

| Operation | Right |
|---|---|
| `Update` | To write exactly these changes |
| `Create` of something the change had deleted | `authorize_delete` on the logged copy: who may delete it may bring it back. The capability check a world declares for creating that type is not asked. What went along with a deleted document needs no right |
| `Create` of something the change had created (redo) | The same, or `authorize_create_intent`. One of the two is enough |
| `Delete` that redoes a deletion | To delete it |
| `Delete` of something the change had created | As in "Taking away what was created" |
| `Move` | `Reparent`, as now |

Operations on documents in `by_server` need none. A right that is missing refuses the whole undo as `Forbidden`.

**What the origin skips.** `WriteOrigin::Undo` skips the capability gates, because step 5 has already looked. `keeps_saved_state` skips both places that draw a random picture (`resolve_token_random_variants`, `redraw_linked_token_art`) and keeps the saved `base`, permission overrides and combat resources of a document that is made again. The checks of engine body, schema, size, containment and ids run as always. So do the roles of walls, and a note's text is drawn again from its source.

**When those checks refuse.** The write is all or nothing, and another person's change can make an old value impossible. Then the undo looks for the documents that are at fault, with previews:
- The operations of one document are one group; groups are in order, parents first.
- A run of groups is tried together with the groups accepted so far. When it is refused, it is split in half and each half is tried in turn. A single refused group is left out (`not_valid`).
- What lies under a document that was left out goes to the top level when it can stand alone (`moved_to_top`), else it is left out too (`no_parent`).

Only `OpFailed`, `BadPath`, `TooLarge`, `BadEngine` and `SchemaViolation` mean that a value is at fault. Any other error, in these tries or in the write, ends the undo as `NotNow` with the server's text: a database error, a `Conflict` such as another combat that runs on the scene, a checkpoint that could not be made. Nothing is written then. When every group was refused, the undo is `Impossible`.

**Explored areas.** `delete_document_tx` no longer deletes a scene's rows in `explored_fog`. They stay under the scene's id, so a scene that comes back has them, and nothing needs to be copied: a copy in the event log would be 80 KB per player for a map of 100 by 100. They go when a GM resets them, when their user is deleted or when the world is deleted. The tests `scene_delete_purges_fog_via_apply_intent` and `scene_delete_purges_fog_via_apply_command` become one, `a_deleted_scene_keeps_its_explored_areas`.

**Files of a folder.** When a deleted folder comes back, `return_files` puts the files the record names back into it, those that are still where the deletion had put them, and works out their folder tags again. Each is announced with `ServerMsg::AssetChanged` and `AssetOp::Moved`, as a move by route is. It runs right after the write, under the same guard. A failure there is logged, because the documents are already back.

**The size.** No limit on operations applies here. An undo that changes more than 100 documents makes the server's own checkpoint first, like any other call (Task 26).

- [ ] **Step 1:** Move the delete rule and the work around a commit into functions, and take the deletion of explored areas out. `cargo test -p shadowcat` passes with no other test edited than the two named.
- [ ] **Step 2:** Write `lists.rs` and `build.rs`, then `undo.rs`.
- [ ] **Step 3: Run it once** from a scratch test on a world with a scene, walls, a folder with files and a linked token with a random picture. Do, undo and redo each. Print the documents before and after and show them to the user.
- [ ] **Step 4: Write the tests.** `undo/lists/tests.rs`: `merge_list_cases`, table-driven: an added, a removed and an altered entry, each with a stranger's entry added since; entries with ids and plain values; a changed order of the same entries and a list with a value twice give `None`.
  `tests/undo.rs`:
  - `undo_puts_back_the_field_and_leaves_the_rest`: A sets `/name`, B sets `/system/hp`, A undoes: the name is back and B's value stays.
  - `a_later_change_of_the_same_field_is_put_back_with_a_note`.
  - `redo_brings_back_what_was_there_before_the_undo`: B had changed the same field in between; redo gives B's value. Four rounds of undo and redo give the same two states.
  - `an_absent_key_is_absent_again_and_a_null_key_is_null`, on `/system` and on a token's `/engine/overrides`.
  - `an_added_combatant_goes_out_of_a_rolled_order`: add a combatant with its entry in `/engine/order`, roll initiative so the order changes, undo the adding: the others keep the rolled order.
  - `two_gms_each_add_a_combatant`: the first undoes; the second's combatant stays in the order.
  - `one_condition_goes_and_the_traps_stays`: a person adds a condition, a trap adds another, the person undoes.
  - `a_deleted_scene_returns_whole`: ids, owners, permissions, `base` and parents of the scene, 20 walls and 3 tokens, and a player's explored area; redo deletes the documents again.
  - `one_bad_token_does_not_hold_back_a_scene`: a scene with 200 walls and 3 tokens is deleted. A module's schema that one token does not meet is switched on. Undo brings back all but that token, with one `not_valid`.
  - `a_folder_returns_with_its_files`: one of three files was moved elsewhere since; the two others are back in the folder and it stays where it is.
  - `tables_lifted_out_of_a_folder_go_back_into_it`, and one that B deleted since is skipped with `gone`.
  - `undoing_a_creation_takes_what_others_put_in_it_and_redo_returns_it`, for a GM.
  - `a_player_takes_back_what_they_made`: they may create but not delete. An untouched token goes. It stays with `kept` in three cases: a GM has changed it, a GM has given it to someone else, a GM has put a region into it.
  - `an_embedded_item_someone_deleted_is_skipped`, and the other items of the same change are back.
  - `linked_tokens_get_their_old_pictures`: the actor's random pool has changed so that it can no longer give the old picture; the tokens have it all the same.
  - `the_drawn_text_of_a_note_follows_its_source`, and `the_walls_follow_the_scene`.
  - `only_the_persons_own_change_can_be_named`: another person's, a trigger's write by the same author, a spent movement, a wrong `change`, a number that does not exist: all `Impossible` with the same text.
  - `only_the_latest_100_can_be_named`: of 101 changes the first is refused and the second works; its undo can still be redone.
  - `rights_are_those_of_now`: a player who lost the edit right gets `Forbidden`, nothing changes, and the same request works once the right is back.
  - `a_declared_capability_does_not_stop_a_return`: the world asks for a capability to create the type; a player with the delete right and without that capability deletes one and undoes it.
  - `a_running_combat_in_the_way_leaves_the_change`: a running combat and an actor whose data no longer meets a schema were deleted in one change, and another combat was started on that scene. Undo gives `NotNow` and writes nothing. When the other combat is ended, the same request brings the combat back and leaves the actor out.
  - `naming_a_change_twice_writes_once`.
  - `a_room_opened_later_can_put_it_back`: a second `RoomRegistry` on the same store undoes what the first one's room wrote, as after a server restart.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat undo` and `cargo test -p shadowcat` pass.
- [ ] **Step 6: Commit** with subject `feat: the server can put a person's own change back as it was`.

### Task 21: Undo of moves, doors, placed effects and portals

These changes are not sent as an intent. The server makes the document change for the person under a rule of its own, so undo asks that same rule again.

**Files:**
- Create: `src/server/src/ws/room/undo/scene.rs` (the rules below), `src/server/src/ws/room/tests/undo_moves.rs`, `src/server/src/ws/room/tests/undo_scene.rs`
- Modify: `src/server/src/data/undo_record.rs` (three kinds), `src/server/src/ws/room/undo.rs`, `src/server/src/ws/room/undo/build.rs`, `src/server/src/ws/room.rs` (`publish_correlated`), `src/server/src/ws/room/movement.rs`, `src/server/src/ws/room/placement.rs`, `src/server/src/ws/room/portal.rs`, `src/server/src/ws/room/triggers.rs` (`TriggerEffectPlan`), `src/server/src/ws/handlers/scene.rs`

**Interfaces:**
- Consumes: Task 20; `budget_gate_for_token`, `resolve_budget`, `rotation_refusal`, `token_turn_standing`.
- Produces: `UndoKind::{Door, Placed, Portal}` (index file). `toggle_door`, `place_effect` and `handle_choose_portal` take the message's `request_id` as their last argument.
- Produces, each taken out of the function that does it today and used by both: `Room::rotation_gate` (from `publish_correlated`), `Room::door_check` (from `toggle_door`), `Room::placement_check` (from `place_declared`).

| Commit | `WriteTag.undo` | Who may undo and redo it now |
|---|---|---|
| The position commit of a move | `Move` | The person who may move the token. A player only as below |
| `toggle_door` | `Door` | Who passes `door_check` for the state that is put back |
| The region `place_declared` makes | `Placed { caster }` | Undo: "Taking away what was created" (Task 20), with `/system/placement/by` in the place of the owner. Redo: who passes `placement_check` for the saved area |
| The hop of an accepted portal | `Portal` | The token's owner or a GM. A player only as below, without the turn |

Each commit has `intent_id` = the message's `request_id`. These checks stand in the place of step 5, since a player has no right to write a wall or a position. A refusal is `Forbidden`, so the item stays. `TriggerEffectPlan` carries the tag for a hop; every other caller gives none. A notice in the chat that came with a hop stays. A declined portal writes nothing and is no change.

**The place.** For a `Move` or a `Portal` the token goes to `place`: scene, position and elevation where it began. This covers a portal that carried a move on. When that scene is gone, the part is skipped (`no_parent`). Rotation comes from the trace. A move never turns a token whose rotation is locked, so when it is locked now, its rotation stays.

**A player's move.** For anyone but a GM, a `Move` or `Portal` passes three more checks, for undo and for redo:
- **Their turn** (`Move` only). `resolve_budget` for the token now. `NotYourTurn` refuses with `Forbidden`: "it is not this token's turn". Where a combat lets players move at any time, undo does too.
- **Next in turn.** Group this player's `Move` and `Portal` changes of this token by `root`; a group is undone or in force by its newest command. To undo, every later group must be undone. To redo, no group may begin after the undo, and every earlier group must be in force. Else `NotNow`: "undo your later move of this token first". Without this an old move could be named to jump out of a closed room.
- **Nobody else has moved it.** When `changed_by_others` since the named command has one that writes the token's position, moves it to another scene or makes it again, the answer is `Impossible`: "someone else has moved this token since". The token stays, no movement is given back, and the item leaves the stack.

A position that the person set as a GM (kind `Own`) needs the GM role again. No route is checked and no cost is worked out.

**A player's turn of a token.** When what is built changes a token's rotation and the kind is `Own`, a player must pass `rotation_gate`: the lock on the token and the scene's rule on turning. Else `Forbidden`.

**The spent movement.** When the row after a move is `SpentFor` it, or the reversal has `spent`, the resource is put back too, and never from the trace alone:
- Only while the combat is in the same round and turn as at the move. Otherwise the resource is left alone, for undo and for redo, and the new record has `spent: None`.
- The present value is the recorded `after`: the recorded `before` is put back, so an absent entry is absent again.
- Otherwise the amount is added, and taken off again at a redo, not below 0.
- A combatant that is gone is skipped without a note.

The new record carries `spent` with the amount that really changed. The combatant's change needs no right of its own.

- [ ] **Step 1:** Take the three checks out into functions. `cargo test -p shadowcat ws::` passes with no test edited.
- [ ] **Step 2:** Add the kinds, the tags and the rules.
- [ ] **Step 3: Run it once** from a scratch test: a player in a running combat moves over a trap and through a portal, opens a door and places an effect. Undo and redo each. Print the documents and show them to the user.
- [ ] **Step 4: Write the tests.** `tests/undo_moves.rs`:
  - `undo_and_redo_spring_nothing`: table-driven over a GM's drag, a GM's move, a player's move, a chosen portal and a token brought back, each over a region with enter, exit and arrest triggers and through one the token carries. The undo and the redo each add exactly one command. Then a real move out of the region fires its exit once, so membership is right.
  - `a_players_move_returns_with_its_movement`: position, rotation and the combat resource are as before; redo puts all three forward. With a resource entry that was absent, it is absent again.
  - `the_amount_goes_back_and_not_the_old_value`: after a move that cost 10 a GM sets the resource to 5; undo gives 15 and redo 5.
  - `nothing_is_given_back_once_the_turn_has_passed`: a GM moves a token, advances and undoes: the token is back and the resource is unchanged. Undone within the turn and redone after it: nothing is taken.
  - `a_player_waits_for_their_turn`: with movement held to the turn, undo off turn is `Forbidden` and the token stays; on turn the same request works. The same for redo.
  - `a_locked_or_untimely_turn_of_a_token_is_not_undone`: a player turned their token; then it is locked; then it is unlocked and the scene allows turning only on one's turn. Both `Forbidden`. A move that also turned the token, with the lock set since: the place is back and the rotation is unchanged.
  - `a_move_through_a_portal_returns_to_its_first_scene`.
  - `an_old_move_cannot_be_used_to_jump`: after moves 1, 2 and 3 the player names move 1: `NotNow`. After undoing 3 and 2 it works. After a new move, the redo of 2 is refused.
  - `a_token_someone_else_moved_stays`: a GM drags the token after the player's move. The player's undo is `Impossible`, position and resource are unchanged, and the older move is refused as well. A GM's undo of the GM's own move still puts the token back after a player moved it, with `changed_since`.
  - `undo_during_the_glide_ends_it`: the token can move again at once.
  `tests/undo_scene.rs`:
  - `a_door_goes_back_under_the_rule_for_doors`: a player opens a door and undoes it; after walking away, or after a GM locked it, `Forbidden` and the door is unchanged; a GM's undo works from anywhere.
  - `a_placed_effect_is_taken_back_and_placed_again`; when a GM has changed the region since, it stays with `kept`; when the module has been switched off since, the redo is `Forbidden`.
  - `a_chosen_portal_is_taken_back`: the token stands where it was in its first scene, and no new offer comes. A declined one has no record.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat undo` and `cargo test -p shadowcat` pass.
- [ ] **Step 6: Commit** with subject `feat: moves, doors, placed effects and portals can be put back under their own rules`.

### Task 22: The undo message and its warnings

**Files:**
- Create: `src/server/src/data/links.rs`, `src/server/src/data/links/tests.rs`, `src/server/src/ws/room/undo/warnings.rs`, `src/server/tests/undo_ws.rs`
- Modify: `src/server/src/data/mod.rs`, `src/server/src/ws/protocol.rs`, `src/server/src/ws/protocol/{input,reply}.rs`, `src/server/src/ws/handlers/documents.rs`, `src/server/src/ws/session_pause.rs`, `src/server/src/ws/room/undo.rs`, `src/server/src/commands/list.rs`, `src/client/core/src/wire.ts`, `src/client/core/src/ws-client.ts`
- Test: also `src/client/core/src/wire.test.ts`, `src/client/core/src/ws-client.test.ts`, `src/server/tests/agent_door.rs` (the list of kinds that are not offered)

**Interfaces:**
- Consumes: `Room::put_back`.
- Produces: `ClientMsg::UndoChange(UndoChangeInput { request_id: Uuid, seq: i64, change: Uuid })`, for undo and redo alike; `ServerMsg::UndoResult(UndoResultReply { request_id: Uuid, now: Option<ChangeRef>, warnings: Vec<UndoWarning> })`; `ServerMsg::UndoError(UndoErrorReply { request_id: Uuid, reason: RejectReason, detail: Option<String> })`.
- Produces: `pub(crate) fn links_of(doc: &Document) -> Vec<Link>` with `Link { field: String, to: LinkTarget }` and `enum LinkTarget { Document(Uuid), Asset(Uuid), User(Uuid) }`.
- Produces, on `WsClient`: `undoChange(change: ChangeRef, requestId: string): Promise<UndoResultReply>`, which rejects with the `undo_error`; and an optional last argument `requestId` on `moveRequest`.

**The kind** is `Plumbing`: only a tab has a stack, and an agent reaches a tab's stack through the tab tools. It goes through `dispatch`, and `session_pause::blocks_msg` names it, so a paused session refuses every undo of a player with `paused` and none of a GM. `Impossible` answers `invalid`, `Forbidden` answers `forbidden` and `NotNow` answers `conflict`, each with its text. So a tab knows from the reason alone whether the change can still be undone later: only `invalid` is final.

**The links.** After the write, every document that was changed or made again is read, and each of its links is looked up. A link to nothing gives `link_gone`. The undo stands. Links are the fields below. The table is one constant with a row for each engine type, also for those with none, and a test fails when a type is missing.

| Type | Fields |
|---|---|
| every document | `/owner` (user) |
| token, and an actor embedded in it | `/engine/actor_id`; pictures and sounds in `visual`, `overrides`, `sound`, `vfx` |
| actor | the same pictures and sounds |
| scene | background pictures of the scene and its levels; the file or playlist each entry of `background_audio` names |
| region | the token it is attached to; the target scene of its portals |
| combat | `scene_id`, `turn`, `order` |
| combatant | `token_id`, `actor_id`, `group` |
| effect | its origin's `source` |
| world settings | `/engine/activeScene` |
| playlist, dice settings, note, table | the files they name; the documents a note or a table row links to |

The part of a document that belongs to a game system (`/system`) has no declared links, so it is not checked.

**What a person is told.** A warning holds the document's id and type, a kind and a field, and no name and no value. The tab adds the name when it has the document. For a player each note passes two gates:
- The person can read the document and the field: judged on the present document, or for one that is gone on the permissions the change stored (`OpSnapshot`). Otherwise the note is dropped.
- A link that the player can't open gives the same `link_gone` whether its target is gone or hidden, so the warning does not tell which.

- [ ] **Step 1:** Write the links, the filter, the message and the client function.
- [ ] **Step 2: Run it once** over two real sockets: the GM deletes the actor a player's token is linked to, the player undoes a move. Show the frames both receive to the user.
- [ ] **Step 3: Write the tests.** `links/tests.rs`: `every_engine_type_is_listed` against `ENGINE_DOC_TYPES`; `the_links_of_each_type`, table-driven, one document per row.
  `tests/undo_ws.rs`:
  - `an_undo_reaches_every_tab_as_an_ordinary_event`: the other GM and a player get the event, the player's without the GM-only part; the asker also gets `undo_result` with a number that equals the event's.
  - `a_link_to_nothing_warns_and_the_undo_stands`.
  - `a_player_is_told_nothing_they_may_not_see`: a changed GM-only field, a hidden linked token and a link to a hidden document. The first two give no warning; the last gives the same answer as a deleted target.
  - `a_paused_session_refuses_a_player_and_not_a_gm`: the position is unchanged, and after the pause the same request works.
  - `the_undo_of_a_large_change_has_no_operation_limit`: a scene with 200 walls comes back for a GM.
  - `each_refusal_has_its_reason`: a wrong `change` gives `invalid`, a player's move off turn `forbidden`, a combat in the way `conflict`.
  `ws-client.test.ts`: `undoChange` resolves on its own `request_id` and rejects on `undo_error`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat links`, `cargo test -p shadowcat --test undo_ws --test agent_door`, `cargo test -p shadowcat commands`, `pnpm --filter @shadowcat/core test wire ws-client`, `pnpm -r typecheck` pass.
- [ ] **Step 5: Commit** with subject `feat: a tab can ask the server to undo or redo a change, and is warned of broken links`.

### Task 23: The stack in the tab, and every own change on it

**Files:**
- Create: `src/client/core/src/undo-stack.ts`, `src/client/core/src/undo-stack.test.ts`, `src/client/core/src/undo-label.ts`, `src/client/core/src/undo-label.test.ts`, `src/client/shell/src/lib/worldSession.undo.test.ts`
- Modify: `src/client/core/src/index.ts`, `src/client/core/src/ws-client.ts`, `src/client/shell/src/lib/worldSession.svelte.ts`, `src/client/ui-kit/src/appContext.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/client/ui-kit/src/__fixtures__/SurfaceHarness.svelte`, `src/server/src/ws/handlers/documents.rs` (the intent handler of Task 7), `src/server/src/ws/conn.rs` (the doc comments of `MAX_INTENT_DOCS` and `WS_MAX_MESSAGE_BYTES`), `src/server/tests/intent_ops_cap.rs`
- Test: also `src/client/core/src/e2e/tools/documents.e2e.test.ts`

**Interfaces:**
- Consumes: `WsClient.undoChange` and `moveRequest` (Task 22).
- Changes: `WsClient.toggleDoor`, `placeEffect` and `choosePortal` get the same optional last argument `requestId` as `moveRequest`.
- Produces: `UndoLabel`, `UndoItem`, `UndoDeps`, `UndoResult`, `UndoHistory`, `UndoStack` (index file), `UNDO_LIMIT = 100`; `export function labelOf(ops: WireOperation[], docs: { get(id: string): WireDocument | undefined }): UndoLabel`.
- Produces: `AppContext.undo: UndoApi` (index file); `history` is reactive.
- Produces, on the server: `MAX_INTENT_OPS_GM: usize = 500` beside `MAX_INTENT_DOCS` (16).

How `UndoStack` works:
- `push` drops every item past the current point, adds the item, and drops the oldest one past `UNDO_LIMIT`.
- `undo` and `redo` run one after another, never two at once. Each first waits until the tab's own changes that are under way are answered (`deps.settled()`), so an undo right after an edit takes back that edit.
- Both call `deps.putBack(item.change)`. When the server accepts, `item.change` becomes the command the answer names, and the current point moves by one. When the answer names none, there was nothing to write: `item.empty` is set, and the next redo of that item only moves the point back, with no call.
- Offline, paused, `forbidden` and `conflict` (the reason `"failed"`) leave the item and the point, since the same press may work later. Only `invalid` takes the item out, so older changes can still be undone, and the result says so (`"impossible"`).
- `jump(index)` calls `undo` or `redo` until `index` items are applied, stops at the first answer that is not ok, and gathers the warnings.
- `clear` empties the stack and tells the listeners.
- `dropMovesOf(token)` takes out every item whose `playerMoveOf` is that token, applied and undone ones alike. The current point goes down by the number of applied items taken out. While an undo or redo is under way it waits for the answer first.

**Changes in the session.** `dispatchIntent` keeps its signature, so no caller changes. It makes the label from the confirmed store, sends, and keeps the label by intent id. `moveRequest` picks its own request id and does the same with the label "moved". So do `toggleDoor` (label "changed", the wall), `placeEffect` ("added", a region) and `choosePortal` with a destination ("moved", the token). These three count as answered when their event, a refusal or the silence that means success has come. `#applyCommand` with an id that is waiting pushes the item with the command's number and that id. A refusal, `#undoLostIntents`, a move that did not get anywhere and a stopped session drop the waiting label. The page's own first scene for an empty world is sent through a private `#sendIntent(ops)` that keeps no label. The command an undo causes is no own change, so it gives no item. For anyone but a GM, the item of a move or a chosen portal carries `playerMoveOf`. When a command by another person writes the position of a token or moves it to another scene, the session calls `dropMovesOf` for it. This is the same test the server makes in `changed_by_others`; the server's refusal (Task 21) stays for an undo pressed before the event has come, and for a move the player was not shown.

**What is on no stack.** File work in the asset browser: uploading, moving, tagging, converting and deleting files, and deleting a folder with what is in it. It goes through web routes, and undo works on documents. Making, renaming and moving a folder is a document change and gives an item. Chat, rolls, combat steps and sound controls give none, as the design says.

**The server's limit.** An intent may hold 16 operations today. "Import: 50 effects" as one item needs more. The intent handler allows `MAX_INTENT_OPS_GM` for a GM and keeps 16 for a player. The limit on the size of a frame stays, so one frame costs the server no more memory than now.

**How long the stack lives:**

| What happens | The stack |
|---|---|
| Events were missed, the socket reconnects, or the tab loads the world's documents again | Stays. The server holds the history. An own change whose event comes during the load still gives its item. One whose event was never received gives none |
| The connection ends while an undo is under way | Stays. The replayed event answers it. If it was missed, the next press asks again and gets the same command |
| The server restarts | Stays. The records are in the database |
| The page is reloaded, the person leaves the world, or a GM changes the person's role (the page then opens the world anew) | Gone |
| Documents or the whole world are restored from a backup | Stays |

- [ ] **Step 1:** Make the changes. The test context gets a stub with an empty history.
- [ ] **Step 2: Run it once.** In a browser as GM: rename an actor, move a token over a trap, delete a scene with 20 walls. Call undo three times and redo three times from the console, and watch a second browser. Restart the server between two of them. Keep the output to show the user.
- [ ] **Step 3: Write the tests.** `undo-stack.test.ts`, on a fake `deps`:
  - `undo then redo names the command the undo made`: `putBack` gets number 5, then the 6 the first answer gave, then 7.
  - `a new item after an undo drops the redos`; `the 101st item drops the oldest`.
  - `paused, offline, forbidden and conflict leave the item`: after each, the next undo names the same change; `an impossible one leaves the stack and the older one can still be undone`.
  - `an undo with nothing to write can be redone without a call`.
  - `jump goes one at a time and stops at the first refusal`: five items, the third is refused; `putBack` was called three times.
  - `undo waits for a change that is under way`.
  - `moves of a token someone else moved leave the stack`: of the items move A, rename, move B, move A (undone), `dropMovesOf(A)` leaves rename and move B, both applied.
  `undo-label.test.ts`: one changed document has its name; 50 created ones have the count; a deletion has the name from before.
  `worldSession.undo.test.ts`, on the fake socket `worldSession.test.ts` uses:
  - `a confirmed change is one item and a refused one is none`; `a move is one item with its own number`, and one that did not get anywhere is none.
  - `a door, a placed effect and a chosen portal are one item each`; a refused one and a declined portal are none; `a file moved in the asset browser is none`.
  - `undo and redo add no item`; `the first scene of an empty world adds no item`; `another person's change adds no item`.
  - `a GM's move of the token takes the player's moves of it off the list`: the player's history no longer has them, before any key is pressed, and a change of the token's name by the GM takes nothing off. A GM's own list keeps its moves when a player moves the token.
  - `a reload of the world state keeps the stack`, and an own change confirmed during it is on it.
  `intent_ops_cap.rs`: a GM's intent with 17 operations is stored; with 501 it is refused as `invalid`; a player's with 17 is refused.
  Tool test: `does: 50 documents in one intent`, with one command in the answer.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm docs:check-examples`, `cargo test -p shadowcat --test intent_ops_cap`, `pnpm --filter @shadowcat/core test:e2e` pass.
- [ ] **Step 5: Commit** with subject `feat: every change a person makes in the tab can be undone and redone`.

### Task 24: Buttons, shortcuts and the history list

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

**Telling the person.** An undo or redo with warnings shows one notice when it is done, also after a jump. It has a line for each kind of warning, with the document's name when there is one and the tab has it, else the number: "Undone. Goblin was changed by someone else since and is back as it was"; "2 documents are gone and were skipped"; "Goblin names something that is gone or that you can't open" (a GM reads "that is gone"). A result that is not ok shows a notice too: "Can't undo while offline", "Can't undo while the session is paused", "You can't undo this now" with the server's text after it (`forbidden`, such as "it is not this token's turn", and `"failed"`), or the server's text with "Removed from the history" for `"impossible"`.

- [ ] **Step 1:** Build it. Icons: `arrow-u-up-left`, `arrow-u-up-right` and `clock-counter-clockwise` from the icon set in use, named `undo`, `redo` and `history` in `ICONS`.
- [ ] **Step 2: Run it once** in a real browser at phone, tablet and desktop width. Take a screenshot of the panel and of the top bar at each to show the user.
- [ ] **Step 3: Write the tests.** `keybindings.test.ts`: with `byLetter`, an event with `code: "KeyY", key: "z", ctrlKey: true` runs undo and not redo; an override is matched by `code`. `HistoryPanel.test.ts`: the current point is marked; choosing the second item calls `jump` with its index; an empty stack shows `EmptyState`; a result with two warnings of one kind and one of another shows one notice with two lines. `TopBar.test.ts`: both buttons are disabled on an empty stack, for a player too. `docTypeLabel.test.ts`: a known type, a type with a module's message, a type with none. `undo.spec.ts`: a player moves their own token, presses "Undo" and the token is back; Ctrl+Z inside a text field changes only the text; a GM deletes an actor, opens the history, chooses "Start" and the actor is back; a second GM renames the same actor between a rename and its undo, and the first GM sees the notice; a player opens a door, presses "Undo" and it is closed; a GM drags a player's token after the player moved it, the player presses "Undo", the token stays and the notice says that someone else has moved it.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:aria-labels`, `pnpm lint:scroll-fade`, `pnpm --filter @shadowcat/shell e2e undo` pass.
- [ ] **Step 5: Commit** with subject `feat: undo and redo buttons, shortcuts and a history to jump through`.

### Task 25: Editors save once, when the person leaves the field

Level names and heights, and the number fields for auras and sounds, send a change on every key press. The light editor already sends when a value is set, but in a number field each press of an arrow key counts as that. So one edit can be many undo items. When a field saves later, another token may be selected by then, so each edit must remember which document it belongs to.

**Files:**
- Create: `src/client/ui-kit/src/saveOnLeave.ts`, `src/client/ui-kit/src/saveOnLeave.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`; the editors `src/modules/scene-tools/src/LevelsEditor.svelte`, `src/client/ui-kit/src/EmissionEditor.svelte`, `src/client/ui-kit/src/LightEmissionEditor.svelte`; every component that holds one of them: `TokenEmissionControl`, `TokenLightControl`, `SelectionInspector`, `ToolOptions`, `ActorSheet`, `ActorsPanel` (find the files with the Grep tool: `EmissionEditor|LevelsEditor`)
- Test: the test file of each changed component, `src/client/shell/e2e/levels.spec.ts`, `src/client/shell/e2e/session-pause.spec.ts`, `src/client/shell/e2e/undo.spec.ts`

**Interfaces:**
- Produces, in `saveOnLeave.ts`, a Svelte action:

```ts
export interface SaveOnLeave { target: string; value: string; save(target: string, typed: string): void; onChange?: boolean }   // onChange: also save on the field's change event
export function saveOnLeave(node: HTMLInputElement, options: SaveOnLeave): { update(next: SaveOnLeave): void; destroy(): void };
```

- Changes: the three editors get a prop `target: string`, the id of the document they show. Their callbacks become `onAura(target: string, change: (now: AuraEmission | null) => AuraEmission | null)`, the same for `onSound` and `onVfx`; `onCommit(target: string, change: (now: LightEmission) => LightEmission)`; `onCommit(scene: string, change: (now: SceneLevel[]) => SceneLevel[])`.

**The field.** The action owns the field's text, so the field has no `value` attribute of its own. At the first `input` it notes the target and the value shown, and it keeps what is typed. It calls `save` with the noted target, once, and only when the text differs from the value it noted:
- on `blur`;
- when `update` brings another target, before the new target's value is shown;
- on `destroy`, when the editor closes.

While a person types, a new value for the same target is not written over the text.

**The editors.** Text and number fields use the action. Colour fields and sliders use it with `onChange`, which comes once, when the picker closes or the slider is let go. Checkboxes and choices save at once, as now, for the present target. The checks on each value stay. A level is found by its id inside `change`. A background picture that is picked goes to the scene that was shown when the picker opened.

**The panels.** `write(target, change)` reads that document from the store, not the live selection. It calls `change` with the value stored there and sends the result with that value as `old`. When the document is gone or the result is equal, it sends nothing. The elevation field of a light in `SelectionInspector` is saved the same way. In the create form of `ActorsPanel` there is no document; its target is `"new"` and `change` works on the pending values.

**What stays as it is.** The permissions editor sends one change per person, an import of world settings one per document, and a player who drags several tokens sends one move per token. Each of these is one undo item, and the jump in the history takes back several at once.

- [ ] **Step 1:** Write the action and change the editors and panels.
- [ ] **Step 2: Run it once** in a real browser, by keyboard and by touch: type a level name, step a radius with the arrow keys, pick a colour, and type a radius and then click another token. Watch that each gives one line in the history and that the right token changed. Show it to the user.
- [ ] **Step 3: Write the tests.** `saveOnLeave.test.ts`: `five inputs and one blur save once`; `leaving without a change saves nothing`; `another target saves the typed text to the first one and shows the second's value`; `closing saves`; `a later value of the same target does not replace what is typed`.
  Editors: in `LevelsEditor.test.ts` a typed name calls `onCommit` once with the scene, and its `change` alters only that level; in `EmissionEditor.test.ts` the same for the aura's radius and the sound's volume, and the colour calls `onAura` once; in `LightEmissionEditor.test.ts` three arrow steps (`input` and `change` each) and one `blur` call `onCommit` once.
  Panels: `TokenEmissionControl`, `TokenLightControl` and `SelectionInspector`: type a radius for A, select B, and one change goes to A with A's stored value as `old`. `ToolOptions`: type a level name, view another scene, and the first scene's level has it. `ActorSheet`: type a radius and close the sheet; it is saved.
  `undo.spec.ts`: type a level name of five letters, leave the field, undo once: the old name is back and the history holds one item for it. `the radius goes to the token it was typed for`: type an aura radius for token A, click token B on the map: A has the new radius and B its own, in the store and in the field. Tests that set one of these fields and then look for the change leave the field first.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm --filter @shadowcat/shell e2e levels session-pause undo` pass.
- [ ] **Step 5: Commit** with subject `fix: level, light and sound fields save once, to the document they were typed for`.

### Task 26: Backup and checkpoint files

This task is built in `.worktrees/backups`. The text says what must hold at the end; Task 26b lists what the built code still has to change.

**Files:**
- Create: `src/server/src/checkpoint/mod.rs` (types and ids), `src/server/src/checkpoint/files.rs` (paths, reading, writing), `src/server/src/checkpoint/store.rs` (`CheckpointStore`), `src/server/src/data/sqlite/saved_documents.rs`
- Modify: `src/server/src/lib.rs`, `src/server/src/config.rs`, `src/server/src/main.rs`, `src/server/src/data/world_seed.rs` (`SETTINGS_DOC_TYPES`), `src/server/src/data/repository.rs`, `src/server/src/data/command.rs` (`WriteOrigin::BackupRestore`), `src/server/src/ws/mod.rs`, `src/server/src/ws/room.rs` (`commit_ops_locked`), `src/server/src/ws/room/registry.rs`, `src/server/src/ws/conn/merge_intents.rs` (`push`), `src/server/src/http/routes.rs` (`delete_world`), `src/server/src/bin/test_server.rs` and `src/client/core/src/e2e/server-process.ts` (a `--world-backups-dir` argument: the store's root, a temporary folder per server), `src/server/test-support/src/lib.rs` (a temporary root per harness server), `src/client/shell/e2e-support/server-process.ts` (its comment that an in-memory server has no backups folder), the fake repository in `src/server/src/ws/vfx/tests.rs`
- Test: `src/server/src/checkpoint/tests.rs`, `src/server/src/http/tests/world_backups.rs`, `src/server/src/ws/room/tests/checkpoints.rs`, `src/server/tests/dry_run.rs`

**Interfaces:**
- Consumes: `WriteTag.preview` (Task 17), `Trash::discard`, `normalize_tags`, `descendants_first`, `world_settings_keys`, `flate2`, `ring::digest`.
- Produces: `BackupId`, `SavedId`, `BackupScope`, `AutomaticReason`, `BackupView`, `CheckpointView`, `CheckpointEntry`, `SavedRow`, `SavedPage`, `BackupFilter`, `Made` (index file).
- Produces: `Config::world_backups_path(&self) -> PathBuf`: `backups_dir`, else `backups/` beside the database, else beside the assets folder as `trash_path` does; then `worlds`.
- Produces: `Repository::read_saved(&self, world: Uuid, scope: &BackupScope) -> Result<SavedDocuments, DataError>` with `SavedDocuments { documents: Vec<SavedDocument>, settings: BTreeMap<String, String> }` (the rows are filled for the scope `Settings` only) and `SavedDocument { document: Document, named: bool }`; `Repository::documents_changed_by(&self, ops: &[Operation]) -> Result<Vec<Uuid>, DataError>`; `SqliteRepository::document_types(&self, world: Uuid) -> Result<Vec<BackupTypeCount>, DataError>`.
- Produces, in `data/world_seed.rs`: `pub const SETTINGS_DOC_TYPES: &[&str]` and `pub fn is_document_to_back_up(doc_type: &str) -> bool`, false for those types and for `system-defaults`.
- Produces, on `CheckpointStore` (async; the file work runs on a blocking thread):

```rust
pub fn new(root: PathBuf, trash: Arc<Trash>) -> Self;
pub async fn make(&self, repo: &dyn Repository, req: MakeBackup) -> Result<Made, BackupFault>;
pub async fn list(&self, world: Uuid, filter: &BackupFilter) -> Result<SavedPage, BackupFault>;
pub async fn entries(&self, world: Uuid, checkpoint: Uuid) -> Result<Vec<CheckpointEntry>, BackupFault>;
pub async fn settings(&self, world: Uuid, checkpoint: Uuid) -> Result<SavedSettings, BackupFault>;
pub async fn read(&self, world: Uuid, backup: BackupId) -> Result<SavedDocument, BackupFault>;
pub async fn update(&self, world: Uuid, item: SavedId, name: Option<String>, tags: Option<Vec<String>>) -> Result<SavedRow, BackupFault>;
pub async fn delete(&self, world: Uuid, item: SavedId) -> Result<(), BackupFault>;
pub async fn drop_old(&self, world: Uuid) -> Result<(), BackupFault>;
pub async fn discard_world(&self, world: Uuid) -> Result<(), BackupFault>;
pub struct MakeBackup { pub world: Uuid, pub scope: BackupScope, pub name: Option<String>, pub tags: Vec<String>, pub made_by: Uuid, pub automatic: Option<AutomaticReason>, pub server: Option<Uuid>, pub port_forwarding: Option<bool>, pub now: i64 }
pub struct SavedSettings { pub rows: BTreeMap<String, String>, pub port_forwarding: Option<bool> }
pub enum BackupFault { NotFound, Damaged { file: String, reason: String }, Invalid(String), Io(std::io::Error), Data(DataError) }
```

- Produces: `AUTOMATIC_CHECKPOINT_OVER: usize = 100`, `AUTOMATIC_KEPT: usize = 20`, `Room::checkpoint_before(&self, repo: &dyn Repository, ctx: &PermissionContext, documents: &[Uuid], ts: i64) -> Result<(), DataError>`, `WsState::with_checkpoints(self, store: Arc<CheckpointStore>) -> Self`. The registry gives the store to each room.

**The folder of one world:** `<backup folder>/worlds/<world id>/`

| File | Holds |
|---|---|
| `backups/<document id>.<hash>.json.gz` | One single backup: the document as stored. |
| `backups/<document id>.<hash>.json` | Its facts: format version, document type and name, name, tags, time, maker and reason. Written last: no such file, no backup. |
| `checkpoints/<checkpoint id>.documents.json.gz` | All its documents as stored, one to a line, packed together. |
| `checkpoints/<checkpoint id>.list.json.gz` | Its backups, each with document id, hash, type, name, parent and whether the scope named it. A settings checkpoint also has the settings rows and, when an admin made it, whether port forwarding was on. |
| `checkpoints/<checkpoint id>.json` | Name, tags, scope, time, maker, reason, number of documents by type, size, and the id of the server backup it is part of. Written last: no such file, no checkpoint. |

A checkpoint is one packed file and not one file for each document: thousands of small files take minutes to write on a disk that a virus scanner watches. Checkpoints share nothing, so each can be deleted without looking at the others.

**Names.** Every file name is made of ids and a hash, so it is legal on every system. A person's name for a thing is inside the file. A caller's text becomes a `Uuid`, or a `BackupId` (a `Uuid`, a dot, 32 hex digits), before a path is built from it. So a caller cannot name a path outside the world's folder. A link in place of a file is not followed. A file with any other name is ignored.

**The hash** is the first 16 bytes of the SHA-256 of the document text. With the document's id it names one saved version, whether that version lies alone or in a checkpoint. It is also the check against damage, and tells that a single backup would save nothing new.

**Writing.** Each file is written under a `.tmp` name in the same folder, flushed to disk and renamed. The order is documents, then the list, then the file with the facts. A file without its facts file is ignored. A lock per world keeps a new backup and a deletion apart.

**No index in the database.** A list reads only the small files with the facts. A document's saved versions are the single backups whose name starts with its id, and the entries for it in the checkpoints' lists; one content that lies in several places is one version. Reading a version that lies only in a checkpoint finds that checkpoint by its list. Step 2 measures the list, and a document's versions, with 200 checkpoints of a world with 5,000 documents. Over 500 ms, stop and tell the user the number before adding an index.

**Damage.** Reading checks the hash of a document and the shape of the rest,. A file that fails is a `SavedRow::Damaged` with its file name and the reason; the rest of the list still shows. Reading or restoring it is refused with the same reason.
**Making.** The documents of the scope and everything under them are read in one transaction. One document gives a backup, more than one a checkpoint. The scopes "world" and "settings" always give a checkpoint, however few documents there are. When nothing changed since a backup asked for alone, `make` returns that one with `unchanged: true` and applies a name or tags that were given. Default names: the document's name, else its type; "N documents"; the type; the world's name; "Settings"; "Before a large change"; "Before a restore". Names have 1 to 255 characters and tags go through `normalize_tags`, as for assets. A scope that names an unknown document is `NotFound`; a type with no document is `Invalid`.

**Settings are not documents to back up.** A type counts as a setting when it is edited in the Game settings or Modules screens: `world-settings`, `vision-modes`, `light-gradation`, `chat-settings`, `dice-settings`, `resource-registry` and `module-settings`. They are in the scope `Settings`, with the five rows of `world_settings_keys` (modules, permission settings, schemas, contracts), and in no other scope. Factions, conditions, chat channels, what is playing, and each scene's own overrides are documents. `system-defaults` is in no backup, because the server copies it from the enabled game system. A scope that names a settings type or the id of such a document is `Invalid`: "settings are backed up on their own". The key that signs logins and the agent keys are in no scope.

**Types.** `document_types` counts the documents of each type the world holds now, settings left out. So a type that a module adds is listed by itself. `standalone` is true when at least one document of the type has no parent, or sits in a folder or under its own type. Those come first (scenes, actors, items, notes). Types that only live inside others (walls, combatants) come after.

**The server's own checkpoint.** It is made before any one call that changes or deletes more than `AUTOMATIC_CHECKPOINT_OVER` documents that exist. It holds those documents as they are now, and no others. So it is quick to make, and restoring it puts back what that call did and leaves everyone else's work alone. New documents are not counted: there is nothing of them to save.

| Where | Which documents, before the first write |
|---|---|
| `commit_ops_locked` | `documents_changed_by`: those the operations name, and by query what sits under a deleted document, all walls of a scene whose `wallsVisible` setting changes, and all tokens linked to an actor whose picture pool (`/engine/visual`) is saved, because the server writes those too |
| `push` of a template, which writes one command per copy | The copies it is about to write |

`checkpoint_before` does nothing at or under the limit, and in a dry run it only adds the note "the real call makes a checkpoint first". A restore (`BackupRestore`) does not call it, since it makes its own backup. In `commit_ops_locked` the command runs once as a preview before the checkpoint, so a call that would be refused makes nothing. A push has worked out who may write what before it starts. A failed checkpoint refuses the call with "no backup could be made, so nothing was changed" (for a push, `merge_error` with `internal`). After the write `drop_old` runs; a failure there is logged. The checks inside hold `publish_guard`, and `checkpoint_before` takes it when the caller does not hold it (`push`).

**How long the world waits.** While this checkpoint is written, nobody else's change in that world is saved. The limit is 2 seconds for a call that changes 5,000 documents. Step 2 measures it. Over the limit, stop and report the number.

**Deleting.** A single backup and a checkpoint are deleted on their own; neither touches the other. A version that lies only in a checkpoint has nothing of its own to delete and is `NotFound`. The files are first moved into one folder `removed-<uuid>` beside them, the file with the facts first, and that folder goes to `Trash::discard` as one entry. A `removed-` folder left by a crash goes to the trash at the next start. `drop_old` counts server-made settings checkpoints, other server-made checkpoints and server-made single backups apart, keeps `AUTOMATIC_KEPT` of each, and removes the oldest over that in the same way. Deleting a world sends its folder to the trash, beside its assets.

- [ ] **Step 1:** Write the types, the files and the store.
- [ ] **Step 2: Run it once** from a scratch test, release build, on a world with 5,000 documents: a world checkpoint and a second one, with times and sizes; the list, and one document's versions, with 200 checkpoints of 5,000 documents; and how long another person's change waits while the server makes its own checkpoint for a call that changes all 5,000, and for the deletion of a scene with 1,000 walls (limit: 2 seconds). Show the numbers to the user.
- [ ] **Step 3: Write the tests.** `checkpoint/tests.rs`:
  - `one_document_is_a_backup_and_a_scene_with_walls_is_a_checkpoint`; a type and a group give checkpoints; a world's holds a whisper.
  - `settings_are_only_in_the_settings_scope`: a world's checkpoint and `document_types` have no `dice-settings` and no `system-defaults`, and no row; the scope `Settings` has the seven types and the rows and no actor; the type `dice-settings` and the id of that document are `Invalid`.
  - `an_unchanged_document_is_not_saved_again`: a second single backup of the same content is the first one, with `unchanged`.
  - `a_checkpoint_without_its_own_file_is_not_listed`.
  - `a_damaged_file_is_named_and_the_rest_is_listed`: a cut list, a changed byte in a document, text that is no JSON. Reading each gives `Damaged`.
  - `a_deleted_checkpoint_is_one_entry_in_the_trash`, and a single backup of a document it held is still there.
  - `the_versions_of_a_document`: one content in a single backup and two checkpoints is one version that names both; another content is a second one, and reads back.
  - `the_oldest_server_made_one_is_dropped`: with 21 checkpoints and 20 single backups made by the server, one checkpoint goes and no single backup; with 21 of each, one of each; 20 settings checkpoints do not push another kind out. Older ones a person asked for are still there.
  - `a_type_added_by_a_module_is_listed_with_its_count`: a document of type `mock-vehicle`.
  - `only_ids_become_paths`: `..`, `a/b`, `C:\\x`, a `Uuid` with a tail, and a 31-digit hash do not parse as `SavedId`.
  - `names_and_tags_live_in_the_files`: a new store on the same folder lists them.
  `ws/room/tests/checkpoints.rs`: `a_call_over_100_documents_makes_a_checkpoint_first`: 101 updates give one, which holds those 101 with the values from before and nothing else; 100 give none, and so do 200 new documents; deleting a scene with 100 walls gives one. `what_the_server_adds_is_counted`: saving the picture pool of an actor with 100 linked tokens (101 documents) gives one and with 99 none; the same for `wallsVisible` on a scene with 100 and with 99 walls. `an_undo_whose_checkpoint_fails_can_be_tried_again`: the root is a file, the undo of a large change is `NotNow` and nothing changes; with a good root the same request works. `a_refused_large_call_makes_no_checkpoint`; `a_large_call_whose_checkpoint_fails_is_refused` (the root is a file). `a_push_to_101_copies_makes_a_checkpoint_before_it_starts`: it holds all 101 copies as they were; a push to 100 makes none. In `src/server/tests/dry_run.rs`: a dry run of the push to 101 copies has the note. In `src/server/src/http/tests/world_backups.rs` (new, declared in `http/tests.rs`): `deleting_a_world_trashes_its_backups`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat checkpoint`, `cargo test -p shadowcat`, `pnpm lint:walk-sites` pass. If the last one names the new folder reads, add them to `scripts/walk-sites.json` with their reason.
- [ ] **Step 5: Commit** with subject `feat: the server keeps backups and checkpoints of a world as files`.

### Task 26b: Bring the built backup files to the new design

The code of Task 26 lies uncommitted in `.worktrees/backups`. It was built when a world checkpoint still held the world's settings. This task changes only what the list names; the rest of that code stays.

**Files:**
- Modify: `src/server/src/checkpoint/mod.rs`, `files.rs`, `store.rs`, `tests.rs`, `src/server/src/data/sqlite/saved_documents.rs`, `src/server/src/data/world_seed.rs`, `src/server/src/http/tests/world_backups.rs`, `src/server/src/ws/room/tests/checkpoints.rs`; restore `src/server/src/backup/catalog.rs` and `src/server/src/backup/catalog/tests.rs` to what is committed

**Interfaces:** as Task 26 and the index file state them now.

- [ ] **Step 1: Change the code.**
  1. `SETTINGS_DOC_TYPES` and `is_document_to_back_up` in `world_seed.rs`. The scopes `World`, `Type` and `Documents`, and `document_types`, use the second; a scope that names such a type or document is `Invalid`.
  2. The new scope `BackupScope::Settings` reads the documents of `SETTINGS_DOC_TYPES` and the five rows. The other scopes read no rows.
  3. `created_seq` leaves `SavedDocument` and the files. A document that is made again gets a new one, as any new document does, and chat is ordered by `created_at`.
  4. `MakeBackup` gains `server` and `port_forwarding`; `CheckpointView` gains `server`; the list file of a settings checkpoint holds `SavedSettings`. No file of the old form exists outside a test folder, so nothing reads the old form.
  5. `BackupFilter.scope` also takes `settings`. With no scope given, `list` leaves settings checkpoints out.
  6. `drop_old` counts server-made settings checkpoints apart.
  7. A checkpoint is one packed file, single backups lie in `backups/` with their facts, and nothing is shared between them, as the table of Task 26 says. `BackupFault::Listed` and the reading of other checkpoints on deletion go.
  8. The server's own checkpoint holds only the documents the call changes. `count_changed` becomes `documents_changed_by`. `WriteTag.size_checked`, `planned_tokens` and the calls in `publish_correlated` and `commit_combat_and_fire` go.
  9. The refusal of the name "worlds" in `resolve_backup` goes, with its test: Task 26c removes that code.
- [ ] **Step 2: Measure** as step 2 of Task 26 says, before the tests.
- [ ] **Step 3: Change the tests** to the list of Task 26: add `settings_are_only_in_the_settings_scope`, extend `the_oldest_server_made_one_is_dropped`, trash nothing but the test bodies the list no longer has.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat checkpoint`, `cargo test -p shadowcat --lib http::tests::world_backups` and `cargo test -p shadowcat --test dry_run` pass.
- [ ] **Step 5: Commit** with subject `feat: the server keeps backups and checkpoints of a world as files`, together with Task 26.

### Task 26c: The full copy of the server goes: server and command line

The user decided that the program makes no full copy of the server any more. To be safe against a dead disk, a person stops the server and copies its folder. The screen of the full copy goes with Task 30.

**Files:**
- Trash: `src/server/src/backup.rs`, `src/server/src/backup/`, `src/server/src/http/backups.rs`, `src/server/tests/backup_cli.rs`, and the generated types `BackupEntry`, `BackupListing`, `BackupManifest`, `BackupRetention`, `PruneResult`, `RestoreStaged` in `src/types/generated`
- Modify: `src/server/src/lib.rs`, `src/server/src/main.rs`, `src/server/src/config.rs`, `src/server/src/http/mod.rs`, `src/server/src/commands/tests/routes.rs`, `src/server/src/http/assets.rs`, `src/server/src/http/assets/uploads.rs`, `src/server/src/http/routes.rs`, `src/server/src/http/world_bundle.rs`, `src/server/src/chat/post_publish.rs`, `src/server/src/bin/test_server.rs`, `src/server/src/http/tests.rs`, `src/server/src/ws/conn/tests/tab_close.rs`, `src/server/tests/tls_cli.rs`, `src/server/tests/first_run.rs`, `src/server/tests/audio_monitor_cli.rs` (its comment), `src/server/tests/agent_keys.rs` (its list of admin routes names `/api/admin/trash` in place of `/api/admin/backups`), every other file that names `write_barrier` (most are doc examples that build an `AppState`), `src/types/index.ts`, `scripts/check-skill-api-refs.mjs` and its test (the route they name as an example), `docs/site/guides/hosting.md`

**What goes**
- The six routes under `/api/admin/backup` and `/api/admin/backups`. Task 28c uses the second path again for the server backup.
- The command-line options `--backup-to`, `--restore-from`, `--force` (only those two used it), `--backup-keep-last` and `--backup-keep-days`, with `run_backup`, `run_restore`, the rules on which options exclude each other, and `apply_staged_restore` at start.
- The config keys `backup_keep_last` and `backup_keep_days`. A config file that still has them starts the server as before, because unknown keys are ignored. No code is needed for that.
- `write_barrier`, in `AppState` and wherever it is read. Only the full copy ever held it for writing, so without it the lock guards nothing.

**What stays**
- `backups_dir`: the world backups lie in its folder `worlds`. Folders of old full copies beside it are never read or removed.
- `WsState::trigger_shutdown` (the graceful stop uses it), `db::database_file`, `db::open_read_only_pool`, which other code uses. `LogSink` moves from `backup/tests.rs` to `src/server/src/test_log.rs` (`#[cfg(test)]`), because two other tests use it.
- The rule that `trash_dir` may not lie in or around `backups_dir`.

**The guide.** "Backup and restore" in `hosting.md` says instead: stop the server, copy the folder that holds the database (and any folder the config file puts elsewhere), start the server. To go back, stop it, put the copy in place, start it. The copy holds everything: accounts, password hashes, agent keys and the certificate's private key, so keep it private. The rows of the two config keys, the passages on in-app copies, on the manual start and on `restore-failed.json`, the troubleshooting line on `--backup-to`, and the mention beside `--tls-regenerate` go. One line says that old copies in the backups folder are not used by the program and can be put back by hand: `world.db` is the database and `assets/` the files. "Trash" keeps its placement rule without the sentence on what a backup copies.

- [ ] **Step 1:** Remove it. Search the whole of `src`, `scripts` and `docs/site` for each removed name afterwards; what is left is in the client files that Task 30 lists, and in history documents.
- [ ] **Step 2: Tests.** No new test. The tests of the full copy go with it, in `http/tests.rs` and `tls_cli.rs` too. A test that used `write_barrier` or the backup options only as a means keeps its subject and loses that part.
- [ ] **Step 3: Verify.** `cargo clippy --all-targets -- -D warnings`, `cargo test -p shadowcat`, `pnpm docs:check-rust-examples`, `pnpm lint:walk-sites` pass. Start the program once with a config file that has `backup_keep_last = 5`: it serves.
- [ ] **Step 4: Commit** with subject `feat!: the program no longer makes full copies of the server`.

### Task 27: Put documents or a whole world back

**Files:**
- Create: `src/server/src/ws/room/restore.rs`
- Modify: `src/server/src/data/sqlite.rs` (the checks named below), `src/server/src/ws/room.rs`
- Test: `src/server/src/ws/room/tests/restore.rs`

**Interfaces:**
- Consumes: Task 26; `may_stand_alone` and `keeps_saved_state` (Task 20); `settle_region_membership`, `placed_tokens`, `standing_tokens`.
- Produces: `Room::restore(&self, repo: &SqliteRepository, ctx: &PermissionContext, what: RestoreOf, ts: i64) -> Result<RestoreReport, DataError>`.
- Produces: `pub enum RestoreOf { Documents(Vec<SavedDocument>), World(Vec<SavedDocument>) }` and `RestoreReport` (index file). Task 28b adds the settings to both.
- Produces: `RESTORE_COMMAND_BYTES: usize = 4 * 1024 * 1024`.

Both kinds are one function, in the open room, under `publish_guard` from start to end. They differ in one thing: a world restore also takes away the documents that the checkpoint does not have. There is no restart, no reload and no second room.

| Now | Operation |
|---|---|
| Missing | `Create` as saved, parents first |
| There, other parent | `Move` |
| There, other content | One `Update` with each top-level field that differs, whole |
| Equal | None |
| There, not in the checkpoint, world restore only | `Delete`. Settings and `system-defaults` (`is_document_to_back_up` is false) stay |

`created_at` and `updated_at` are left out, of the comparison and of the `Update`: no one may write them, and the server sets the second at every write. A document that is made again keeps its saved `created_at`, so a chat message returns to its place.

Rules:
- For documents, everything else is left alone, documents made since included.
- The saved parent is gone and is not in the same restore: a document that may stand alone (`may_stand_alone`) goes to the top level, and the report lists it under `moved_to_top`. For any other the whole restore is refused as `invalid`, and the text names the document and says to restore its parent too. A world checkpoint whose list was cut meets the same rule.
- A document whose type exists once per world (factions, conditions, channels, what is playing) is matched by its type and not by its id, so the saved content goes into the one the world has.
- An owner whose account is gone is left out.
- The writes have the origin `WriteOrigin::BackupRestore`. For this origin only, these checks allow it: a new or changed `audio-state` or `message` document; the paths `/base`, `/source` and `/schema_version` in an `Update`; and what `keeps_saved_state` keeps for a `Create`. The engine-body, size, containment and wall checks run as always.
- It fires no region triggers. After it, `settle_region_membership` runs for each token that was put back or moved, and a glide of it that is still running ends, as after an undo.
- **No picture is drawn at random,** because of `keeps_saved_state`. A token that comes back or goes back keeps the picture it was saved with, and restoring an actor leaves the pictures of its linked tokens alone.
- **The rest of what the server adds to a change still happens.** The clearest case: a restored scene whose `wallsVisible` differs from now also changes the roles of its walls, those made since included.
- The active scene and the pause are settings and stay. When a world restore takes the active scene away, the world shows its oldest scene, as after any deletion of the active scene.
- What players have explored, members, invites and asset files are not touched. A file in a folder made since the checkpoint goes to no folder, as when such a folder is deleted.

**Order of the operations.** First, every combat that is active now and was not active in the same scene then is turned off, because a scene has one active combat. Then `Create` and `Move`, parents before children in the saved tree. Then `Update`. Last `Delete`, children before parents, one per document.

**In this order:**
1. Work out the operations. Run them all once as one preview. A refusal ends here, names the document, and has made and changed nothing. A dry run ends here too and answers with the operations.
2. Make the safety backup with the reason `BeforeRestore`: for a world, a world checkpoint; for documents, those it is about to change, as they are now. When every one of them is missing now, there is nothing to save and `safety` is empty.
3. Write. The operations go out as one command, or as several when their text is over `RESTORE_COMMAND_BYTES`, cut between two operations. One huge command would do harm: the server closes a connection that takes longer than `stall_timeout` (60 seconds) for one message, and a slow player who connects again would be sent the same message again. `RestoreReport.seq` is the number of the last command.

A store fault between two commands ends the restore with the error. What was written stays valid, the safety backup holds the state before, and the same restore can be asked for again and does the rest.

**Undo.** A restore is on nobody's stack; the safety backup takes it back. Older items stay and follow their usual rule: undo sets the fields that change had touched, and warns where they hold something else by now.

- [ ] **Step 1:** Write it.
- [ ] **Step 2: Run it once.** Two browsers, GM and player. Make a world checkpoint; change an actor, delete a scene, send chat, put an asset in another folder; restore only the scene and what was in it; then restore the whole world and watch both follow without a reload. Then on a world with 5,000 documents and 5,000 chat messages, half of them changed or deleted since: write down how long the restore holds other people's changes, and how long an open tab takes to follow. Over 10 seconds for either, stop and tell the user the numbers. Record the first part to show the user.
- [ ] **Step 3: Write the tests,** all in `ws/room/tests/restore.rs`:
  - `a_changed_document_goes_back_and_a_deleted_one_returns`: id, owner, permissions, `base` and parent equal the saved ones; a wall added since is still there; an actor not in the restore is unchanged.
  - `a_world_goes_back_whole`: the documents and the chat, in its order, equal those of the checkpoint; a document made since is gone; a changed `dice-settings` and the enabled modules are as they were just before the restore; members are unchanged; an asset in a folder made since has no folder.
  - `a_table_whose_folder_is_gone_goes_to_the_top` (in `moved_to_top`), and `a_token_whose_scene_is_gone_is_refused_and_nothing_changes`: no new file either.
  - `a_document_swaps_places_with_its_parent`: folder A was in folder B and B is in A now; the world restore puts both right.
  - `another_combat_is_active_now`: the saved one is active again and the present one, made since, is gone.
  - `times_are_not_compared`: a document that was changed and changed back has another `updated_at`; the restore writes nothing for it.
  - `no_picture_is_drawn`: an actor with a random picture and two linked tokens are saved. Then the pool changes so that it can no longer give the saved pictures, and a third linked token is placed. The actor and one unchanged token are restored. Each token keeps the picture it had.
  - `walls_outside_the_restore_follow_their_scene`: the scene was saved with `wallsVisible` on and has it off now; restoring only the scene makes a wall drawn since readable for players.
  - `a_restore_can_be_taken_back`: restoring `safety` of a world restore gives the state before.
  - `a_restore_fires_no_triggers`: a token goes back out of a region with an enter trigger, in the middle of a glide; no further command follows, and the token can move at once.
  - `a_player_receives_a_restore_filtered`: the event a player gets lacks the GM-only part.
  - `a_large_restore_is_sent_in_parts`: documents of 5 MiB in all give two commands, the parent in the first; `seq` is that of the second.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat --lib ws::room` passes.
- [ ] **Step 5: Commit** with subject `feat: a backup, a checkpoint or a whole world can be put back while the world is open`.

### Task 27b: Old chat that comes back stays quiet

A restore brings deleted chat messages back as ordinary new documents. Today the page would then roll the 3D dice and show a speech bubble for each of them.

**Files:**
- Modify: `src/modules/dice-3d/src/trigger.ts`, `src/modules/dice-3d/src/DiceOverlay.svelte`, `src/modules/chat-bubbles/src/bubbles.ts`, `src/modules/chat-bubbles/src/BubbleOverlay.svelte`, `src/modules/chat/src/channels.ts` (a comment)
- Test: `src/modules/dice-3d/src/trigger.test.ts`, `src/modules/chat-bubbles/src/bubbles.test.ts`

**Interfaces:**
- Produces: `scanForPlays(state: TriggerState, documents: ReadableDocuments, now: number)` and `scanNewMessages(seen: Set<string>, documents: ReadableDocuments, now: number)`. Both callers pass `ctx.audio.serverNow()`, the server's clock as the page knows it.
- Produces: `export const NEW_MESSAGE_MS = 60_000` in `src/client/core/src/chat-docs.ts`.

A message that was not seen before is played or shown only when its `updated_at` is at most `NEW_MESSAGE_MS` before `now`. An older one counts as seen and does nothing. A message that is made again keeps its saved `updated_at`, and a hidden roll that the GM reveals gets a new one, so revealed rolls still play. The comment at `deriveVisibleDocs` that says messages are never removed is changed to what the code does.

- [ ] **Step 1:** Build it.
- [ ] **Step 2: Write the tests,** one in each test file: an unseen message two minutes old gives nothing, then or at the next scan; one of now does. In `trigger.test.ts` also: a roll in an old message whose `updated_at` is now plays.
- [ ] **Step 3: Verify.** `pnpm --filter @shadowcat/module-dice-3d test`, `pnpm --filter @shadowcat/module-chat-bubbles test`, `pnpm -r typecheck` pass.
- [ ] **Step 4: Commit** with subject `fix: chat that comes back does not roll dice or show bubbles again`.

### Task 28: Backup tools and routes

**Files:**
- Create: `src/server/src/http/world_backups.rs`, `src/client/core/src/world-backup-rest.ts`, `src/client/core/src/world-backup-rest.test.ts`, `src/client/core/src/e2e/tools/backups.e2e.test.ts`
- Modify: `src/server/src/http/mod.rs`, `src/server/src/commands/list.rs` (each entry names its route, so the route test of Task 15 passes), `src/server/src/agent/route_tools.rs`, `src/server/src/agent/door.rs` (`get_info`), `src/client/core/src/index.ts`
- Test: also `src/server/tests/dry_run.rs`, `src/server/tests/agent_keys.rs`

**Interfaces:**
- Consumes: Tasks 26 and 27; `Caller`, `accept_agent_key`, `call_route_tool`.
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

- Produces, in `world-backup-rest.ts` on `apiPath`: `createWorldBackup`, `listWorldBackups`, `listBackupTypes`, `listBackupDocuments`, `getBackupDocument`, `updateWorldBackup`, `restoreWorldBackup`, `deleteWorldBackup`, each with the world's id first.

`limit` is 50 by default and at most 200. `backup_list` leaves settings backups out unless `scope` is `settings`. `backup_restore` on a world checkpoint with no `documents` restores the world (`RestoreOf::World`). In every other case it restores documents: the named ones, or all. It reads every backup it needs first; a damaged one refuses the whole restore with its name. `children` is true by default and adds what sat under a named document in that checkpoint. It has `DryRun::Supported`. A dry run gives the operations as any other, of a world too, or the refusal the real call would give; it makes no checkpoint. Settings checkpoints are restored by Task 28b, which adds them to these same tools. The other tools that change something have `NotApplicable`, because they change no document.

`BackupFault` maps to a tool error: `NotFound` → `not_found`; `Damaged` and `Invalid` → `invalid`, with the reason; `Io` → `internal`. A server with no backup folder set up answers `unavailable`.

`get_info` gains one line: before risky work made of many calls, make a checkpoint with `backup_create`, and put it back with `backup_restore` when the work went wrong.

- [ ] **Step 1:** Write the routes, the entries and the client functions.
- [ ] **Step 2: Run it once.** With the terminal agent: back up all actors, change three, read one as saved, put that one back, then the rest. Keep the output to show the user.
- [ ] **Step 3: Write the tests.** Tool tests, a `does` and a `refuses` for each of the eight. `backup_document` `does: shows a whisper as it was saved`. `backup_restore` `does: one scene with its walls out of a world checkpoint, and the rest stays`, `does: a whole world`. `backup_list` `does: the versions of one document from two checkpoints`. Each `refuses` uses an item of a second world the same GM runs (`not_found`); `backup_create` refuses a document that is not there. In `dry_run.rs`: `backup_restore` for documents and for a world, through `assert_untouched`, which now also compares the names of the files in the backup folder. In `agent_keys.rs`: `a_player_reaches_no_backup`: 403 on all eight routes with a player's login. In `src/server/src/http/tests/world_backups.rs`: `an_item_with_a_path_in_it_is_refused`: `..%2F..%2Fx` → 404 and no file read; `a_damaged_backup_refuses_the_world_restore`: the text names the file, the world is unchanged and no checkpoint was made. Rest functions: the path carries the base path, and an error answer becomes the thrown text.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat`, `pnpm --filter @shadowcat/core test`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm lint:route-prefix` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM and a program can make, read and restore backups`.

### Task 28b: Back up and put back the settings

Settings have their own backup. It holds a world's settings documents, its enabled modules and its permission settings, and for an admin also the server's own setting. The only server setting that can be changed in the program is port forwarding; all others are in the config file.

**Files:**
- Modify: `src/server/src/ws/room/restore.rs`, `src/server/src/data/sqlite.rs` (`replace_settings`), `src/server/src/http/world_backups.rs`, `src/server/src/http/module_routes.rs`, `src/server/src/http/port_forward.rs`, `src/server/src/commands/list.rs`, `src/server/src/agent/route_tools.rs`, `src/client/core/src/world-backup-rest.ts`
- Test: `src/server/src/ws/room/tests/restore.rs`, `src/server/src/http/tests/world_backups.rs`, `src/client/core/src/e2e/tools/backups.e2e.test.ts`, `src/server/tests/dry_run.rs`

**Interfaces:**
- Consumes: Tasks 26, 27 and 28.
- Produces: `RestoreOf::Settings { documents: Vec<SavedDocument>, rows: BTreeMap<String, String> }`; `RestoreReport.left_out: Vec<LeftOut>` with `LeftOut::Module { id: String }` and `LeftOut::PortForwarding` (index file).
- Produces: `SqliteRepository::replace_settings(&self, keys: &[String], rows: &BTreeMap<String, String>) -> Result<(), DataError>`: one transaction that writes `rows` and removes each of `keys` that is not in them.
- Produces, in `module_routes.rs`: `fn cannot_enable(entry: &WorldModuleEntry, installed: &[InstalledModule]) -> Option<String>` (not installed, or not made for this server version), taken out of `set_world_enabled_modules`, which keeps using it; and `async fn announce_modules(state: &AppState, world: Uuid) -> Result<(), AppError>`, the reseeding and the `ModulesChanged` message that route ends with.
- Produces, in `port_forward.rs`: `async fn set_port_forwarding(state: &AppState, on: bool) -> Result<(), AppError>`, the body of `put_status`, with its refusal when the config file fixes the value.

**Making.** `backup_create` takes the scope `settings`. When the caller is a server admin signed in with a password, the route passes whether port forwarding is on. With an agent key it never does, since no key does admin work. `made_by` says who made it.

**Reading.** The answer of `backup_documents` gains `settings: SavedSettingsView | null`, filled for a settings checkpoint: `{ modules: WorldModuleEntry[], permissions: { defaults, requirements }, port_forwarding: boolean | null }`. `port_forwarding` is null for everyone but an admin signed in with a password.

**Restoring.** `backup_restore` on a settings checkpoint puts all of it back; `documents` with it is `invalid`. In the order of Task 27, with a settings backup as the safety backup, which holds port forwarding too when the restore may set it:
- The documents go back by type, as every document whose type exists once. Three fields of `world-settings` say what is going on at the table and keep their present value: `/engine/activeScene`, `/engine/session/paused` and `/engine/session/message`.
- Then the rows go in with `replace_settings`. A module that `cannot_enable` names is left out of the enabled set and stands in `left_out`; the rest is put back.
- Then `announce_modules`, so open tabs load and unload modules as after a change on the Modules screen. Permission settings count from the next request on, as when they are changed today.
- Last, for an admin signed in with a password, `set_port_forwarding` when the backup has a value that differs from now. When the config file fixes it, it stands in `left_out`.

A dry run answers with the document operations, and a note for the modules that would change or be left out.

- [ ] **Step 1:** Build it.
- [ ] **Step 2: Run it once** in two browsers: back up the settings, change the dice settings, switch a module off, pause the game, restore; the module is back in both, and the game is still paused.
- [ ] **Step 3: Write the tests.**
  - `ws/room/tests/restore.rs`: `settings_go_back_and_the_table_goes_on`: dice settings and all five rows equal the saved ones, a row that did not exist then is gone, actors are unchanged, and the active scene and the pause keep their present value.
  - `http/tests/world_backups.rs`: `a_module_that_is_gone_is_left_out_and_named`, with one `ModulesChanged` sent; `port_forwarding_goes_with_the_admin`: an admin's backup has it and the admin's restore sets it; the same item read or restored by a GM who is no admin, or with the admin's agent key, neither shows nor sets it.
  - `backups.e2e.test.ts`: `backup_create` and `backup_restore` `does: the settings of a world`.
  - `dry_run.rs`: a settings restore through `assert_untouched`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat --lib ws::room::tests::restore`, `cargo test -p shadowcat --lib http::`, `cargo test -p shadowcat --test dry_run`, `pnpm --filter @shadowcat/core test:e2e` pass.
- [ ] **Step 5: Commit** with subject `feat: a world's settings have a backup of their own`.

### Task 28c: Back up the documents of every world

A server backup is one ordinary world checkpoint in each world, made one after the other and joined by one id. So it is saved, listed, opened and restored by the code of Tasks 26 and 27.

**Files:**
- Create: `src/server/src/http/server_backups.rs`, `src/client/core/src/server-backup-rest.ts`, `src/client/core/src/server-backup-rest.test.ts`
- Modify: `src/server/src/checkpoint/store.rs` (`server_checkpoints`), `src/server/src/http/mod.rs`, `src/server/src/http/world_backups.rs` (the refusal below), `src/server/src/commands/tests/routes.rs` (the four routes, with the reason "server administration, signed in with a password only"), `src/client/core/src/index.ts`
- Test: `src/server/src/http/tests/world_backups.rs`

**Interfaces:**
- Consumes: Tasks 26, 26c and 27; `AdminUser`, which refuses an agent key.
- Produces: `CheckpointStore::server_checkpoints(&self) -> Result<Vec<(Uuid, CheckpointView)>, BackupFault>`: of every world folder, the checkpoints with a `server` id.
- Produces `ServerBackup` and `ServerRestoreRow` (index file) and these routes:

| Route | Answer |
|---|---|
| `GET /api/admin/backups` | `ServerBackup[]`, newest first |
| `POST /api/admin/backups { name? }` | `ServerBackup` |
| `POST /api/admin/backups/{id}/restore` | `ServerRestoreRow[]`, one per world |
| `DELETE /api/admin/backups/{id}` | 204 |

- Produces, in `server-backup-rest.ts` on `apiPath`: `listServerBackups()`, `createServerBackup(name?: string)`, `restoreServerBackup(id: string)`, `deleteServerBackup(id: string)`.

Rules:
- Making: when one world fails, those already made for this backup are deleted and the answer is the error with the world's name.
- Restoring runs the world restore of Task 27 in each world that has a checkpoint of this id. A refused or failed world is reported in its row, and the others go on. Each world gets its own safety checkpoint. Worlds made since stay as they are. A world deleted since is not in the list, because its backups went to the trash with it; it does not come back.
- A GM sees the checkpoint of their world among the world's backups, may open it and may restore their world from it. `backup_delete` refuses it with `conflict`: "part of a server backup; an admin can delete it".
- There is no tool: work on all worlds is admin work, which an agent key does not open.

- [ ] **Step 1:** Build it. **Run it once** on a server with three worlds and keep the output to show the user.
- [ ] **Step 2: Write the tests.** `a_server_backup_puts_every_world_back`: two worlds changed, restored, both as saved; a third made since is unchanged; accounts, an agent key made since and a member added since are still there. `one_refused_world_does_not_stop_the_others`: one damaged file. `a_gm_cannot_delete_a_part_of_it`. `server_backups_are_for_admins`: 403 on all four for a GM and 401 with an admin's agent key. Rest functions: the path carries the base path, and an error answer becomes the thrown text.
- [ ] **Step 3: Verify.** `cargo test -p shadowcat --lib http::tests::world_backups`, `cargo test -p shadowcat --lib commands::`, `pnpm --filter @shadowcat/core test`, `pnpm lint:route-prefix` pass.
- [ ] **Step 4: Commit** with subject `feat: an admin backs up and restores the documents of every world`.

### Task 29: The backup browser

**Files:**
- Create: `src/modules/backup-browser/` with `package.json`, `tsconfig.json`, `svelte.config.js`, `typedoc.json`, `vitest.config.ts`, `vitest.setup.ts` (copies of the scene browser's, with the new name), `src/index.ts`, `src/BackupBrowserPanel.svelte`, `src/BackupFilters.svelte`, `src/CheckpointRow.svelte`, `src/DocumentChecklist.svelte`, `src/SavedDocument.svelte`, `src/restoreText.ts`, `src/BackupBrowserPanel.test.ts`, `src/CheckpointRow.test.ts`, `src/SavedDocument.test.ts`, `src/restoreText.test.ts`; `docs/site/modules/backup-browser.md`; `src/client/ui-kit/src/backupNav.svelte.ts`, `src/client/ui-kit/src/backupNav.test.ts`; `src/client/shell/e2e/backup-browser.spec.ts`
- Modify: `src/client/shell/src/App.svelte` (the module list), `src/client/shell/package.json`, `pnpm-lock.yaml`, `src/client/ui-kit/src/appContext.ts`, `src/client/ui-kit/src/index.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/client/ui-kit/src/__fixtures__/SurfaceHarness.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/.vitepress/config.mts`, `docs/site/modules/index.md`

**Interfaces:**
- Consumes: `world-backup-rest.ts`, `docTypeLabel`; from ui-kit `TagChips`, `Select`, `EmptyState`, `scrollFade`, `ContextMenu`, `RowMenuButton`, `createContextMenuTrigger`, `createArrowGroup`, `confirmDialog`, `promptDialog`, `SystemTreeEditor`.
- Produces: the panel `backup-browser:panel` (`icon: "archive"`, `group: "content"`, order 7, `gmOnly: true`).
- Produces: `BackupNav` (index file), in the shape of `SettingsNav`; on the context as `AppContext.backupNav`. Write this file first: Tasks 30 and 30c wait for it.
- Produces: `DocumentChecklist.svelte` with the props `items: ChecklistItem[]`, `checked: SvelteSet<string> | null` (null: no checkboxes), `onopen?: (id: string) => void` and `export interface ChecklistItem { id: string; docType: string; name: string | null; parentId: string | null }`: rows with a checkbox, children under their parent, a search field and a type filter above when there are more than 50 rows. Task 30b uses it for the documents of the world.
- Produces: `restoreText(ctx: AppContext, what: { item: SavedRow; chosen: CheckpointEntry[] | null; settings: SavedSettingsView | null }): { titleKey: string; messageKey: string; messageParams: Record<string, string | number> }`.

**List.** Checkpoints first, as folders, then single backups. A row has the name; the scope in words ("World", "Actors", "Crypt", "12 documents", "Settings"); "Server" when it is part of a server backup; time; size; tags; and "Auto" for a server-made one. Above it a search field and a "Filters" button with tags, type, scope and "Auto", laid out like the asset browser's `FilterBar.svelte`. It loads 50 rows at a time and more as it scrolls. A damaged file shows as a row with "Damaged" and the reason, and offers only "Delete".

The filter on the scope "Settings" shows settings backups, and only them; without it they are not in the list, because they hold no documents of play. A request of `backupNav` with a scope sets that filter.

**One document's versions.** When a document's menu opened the panel, a chip with the document's name shows and can be removed. The list then has that document's saved versions, each with its time and the checkpoints that hold it.

**Inside a checkpoint.** Opening the folder loads its documents into `DocumentChecklist`. Checking a row checks what is under it; each can be unchecked. Choosing a document shows it as it was saved, read-only, in `SystemTreeEditor` with `readOnly` and the whole document as its root. Nothing is hidden, whispers included. On a phone the document covers the list, with "Back". A settings backup has no checkboxes, since it goes back as a whole; it shows its documents the same way, and under them "Modules", "Permissions" and, for an admin, "Port forwarding" as they were saved.

**Row menu,** by the "..." button, right click or long press: Restore, Rename, Tags, Delete. "Restore" on a checkpoint puts back the checked documents, or the whole when none is checked. "Rename" uses `promptDialog`. "Delete" asks first and says it goes to the server's trash; for a checkpoint it says how many saved documents go with it, and that single backups stay. A backup inside a checkpoint has only "Restore" and "Rename"; naming it makes it a single backup as well, which stays when the checkpoint goes. The row of a server backup has no "Delete": an admin deletes it in the settings.

**Restore asks first.** The text says what will be put back. For documents: how many, by name up to five, that everything else stays, and that their present state is saved first. For one version of a document that had others in it, such as a scene: that only the scene itself goes back, and that its checkpoint holds the rest. For a world: that all documents and the chat go back to the time of the checkpoint, that work since then leaves the world but is kept in a checkpoint made first, and that settings, files, members and invites stay. For settings: that the world's settings, modules and permission settings go back, that open pages load or unload modules, and, when the backup says so for this person, that port forwarding is switched on or off; it reads the backup first to know. The buttons for a world and for settings are red. After it a notice says what came back, names documents that went to the top level, and names modules that were left out because they are not installed or do not fit this version, or says that the config file fixes port forwarding.

- [ ] **Step 1:** Build it.
- [ ] **Step 2: Run it once** in a real browser at phone, tablet and desktop width, on a world with a few hundred documents and 60 checkpoints. Take screenshots of the list, an open checkpoint, a saved document and both restore texts to show the user.
- [ ] **Step 3: Write the tests.** `BackupBrowserPanel.test.ts`: a search, a type and a scope filter reach `listWorldBackups` as parameters; a pending `backupNav` request for a document shows its chip and is used once, and one for settings sets the filter; a damaged row shows its reason and no "Restore". `CheckpointRow.test.ts`: its documents are asked for only when it opens; checking a scene checks its walls; "Restore" sends the checked ids with `children: false`; "Cancel" sends nothing. `SavedDocument.test.ts`: no input is enabled. `restoreText.test.ts`: one document, seven documents, a single scene version, a world, settings with and without port forwarding. `backupNav.test.ts`: `consume` empties it. `backup-browser.spec.ts`, one path from end to end: back up an actor through its route, rename the actor, find the backup by name, open it, see the old name, restore, see the old name on the actor; a player has no such panel.
- [ ] **Step 4: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:scroll-fade`, `pnpm lint:aria-labels`, `pnpm build:all`, `pnpm --filter @shadowcat/shell e2e backup-browser` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM browses, opens and restores backups in a panel`.

### Task 30: "Backups" in the settings

**Files:**
- Create: `src/modules/settings/src/WorldBackupSection.svelte`, `src/modules/settings/src/WorldBackupSection.test.ts`, `src/modules/settings/src/SettingsBackupSection.svelte`, `src/modules/settings/src/SettingsBackupSection.test.ts`, `src/modules/settings/src/ServerBackupSection.svelte`, `src/modules/settings/src/ServerBackupSection.test.ts`
- Trash: `src/modules/settings/src/BackupManager.svelte` and its test, `src/client/core/src/backup-rest.ts` and its test, `src/client/shell/e2e/backups-restore.spec.ts`
- Modify: `src/client/core/src/index.ts`, `src/client/core/src/route-prefix-rest.test.ts`, `src/modules/settings/src/Settings.svelte`, `src/modules/settings/src/index.ts`, `src/client/ui-kit/src/locales/en.ts` (the keys `settings.backups.*`), `src/modules/settings/src/userSettingsTransfer.ts` (`BUILTIN_CATEGORIES`), `docs/site/modules/settings.md`, `src/client/shell/e2e/backups.spec.ts`, and `base-controls.spec.ts`, `cover-support.ts` and `onboarding.spec.ts` in the same folder
- Test: also `src/modules/settings/src/Settings.test.ts`, `src/modules/settings/src/index.test.ts`, `src/modules/settings/src/userSettingsTransfer.test.ts`

**Interfaces:**
- Consumes: `createWorldBackup`, `listBackupTypes`, the functions of `server-backup-rest.ts`, `BackupNav` (Task 29), `docTypeLabel`.

A new category "Backups" (id `backups`) between "Invites" and "Server", with three parts. The GM sees the first two, an admin the third. Each part has one line that says what it holds and what it leaves alone.

| Part | Holds |
|---|---|
| "World" | One choice of what to back up, a name field that may stay empty, "Back up", and "Restore", which opens the backup browser. The choice starts with "World" and then lists what `listBackupTypes` gives, each with its count: "Actors (24)". That list comes from the documents in the world at that moment. So a type a module adds is there as soon as one such document exists, under the module's own label, or under the type's name when the module gives none |
| "Settings" | A name field, "Back up", and "Restore", which opens the browser with the filter on settings. For an admin the line also names port forwarding |
| "Server" | A name field and "Back up"; below it the list of server backups: name, time, number of worlds, size, with "Restore" and "Delete" in each row. "Restore" asks first: the documents of each named world go back to that time and each world's present state is saved first; worlds deleted since do not come back; accounts, members, settings, agent keys and files stay. After it, a refused world shows with its reason. `BackupManager.svelte` has the layout to take over |

"Back up" shows a progress notice until the server answers, in all three.

The screen of the full copy goes with everything only it used: the section `settings:backups` in `index.ts`, its rest functions, its texts and its browser test of the restore after a server start. `withHeldNotice` in `cover-support.ts` holds the `POST` of a world backup instead and presses "Back up" in the part "World"; its callers open the new category first.

- [ ] **Step 1:** Build it. Look at the three parts at phone, tablet and desktop width; take screenshots to show the user.
- [ ] **Step 2: Write the tests.** `WorldBackupSection.test.ts`: the choice lists the types the server gave, one with a module's label and one with a bare type name; "Back up" on a type sends `{ kind: "type", doc_type }`. `SettingsBackupSection.test.ts`: "Back up" sends `{ kind: "settings" }`; "Restore" opens the browser with the settings filter. `ServerBackupSection.test.ts`: "Restore" asks and then shows the refused world with its reason; "Cancel" sends nothing. `Settings.test.ts`: the category in its order; a GM who is no admin has two parts. `userSettingsTransfer.test.ts` has it among those that cannot be reset. `backups.spec.ts`, one path: an admin makes a server backup, renames an actor, restores, and sees the old name with no reload.
- [ ] **Step 3: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:aria-labels`, `pnpm --filter @shadowcat/shell e2e backups base-controls onboarding card-placement` pass. A search for `BackupListing`, `restore-failed` and `settings.backups` finds nothing the new screen does not use.
- [ ] **Step 4: Commit** with subject `feat: back up and restore a world, its settings or the whole server from the settings`.

### Task 30c: "Back up" and "Restore" in document menus

**Files:**
- Create: `src/client/ui-kit/src/backupMenu.ts`, `src/client/ui-kit/src/backupMenu.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/DocFolderTree.svelte`, `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/modules/actors/src/ActorsPanel.svelte`, `src/modules/notes/src/NoteTree.svelte`, `src/modules/tables/src/TablesPanel.svelte`, `src/modules/audio/src/AudioPanel.svelte`, `src/client/ui-kit/src/locales/en.ts`
- Test: the test file of each changed panel, `src/client/shell/e2e/backup-browser.spec.ts`

**Interfaces:**
- Consumes: `createWorldBackup`, `BackupNav`.
- Produces: `export function backupMenuItems(ctx: AppContext, doc: { id: string; name: string | null }): ContextMenuItem[]`. For a GM it gives "Back up" and "Restore" after a divider; for anyone else an empty list. "Back up" makes the backup and shows a notice with "Open"; for an unchanged document the notice says it was already saved. "Restore" calls `ctx.backupNav.open({ document: id, name })` and opens `backup-browser:panel`.

The two items go into the row menus of scenes, actors, notes, tables, table folders and playlists. Playlist rows have no menu today; they get one with these two items, by "...", right click and long press. `DocFolderTree` takes `backup?: boolean`, which the tables panel sets. The asset browser does not set it, because a backup of an asset folder would not hold its files.

- [ ] **Step 1:** Build it. Look at one menu at the three widths; take screenshots to show the user.
- [ ] **Step 2: Write the tests.** `backupMenu.test.ts`: two items for a GM, none for a player; "Restore" sets the request and opens the panel. One case in the test file of each of the five panels: the row's menu holds both items for a GM. `backup-browser.spec.ts`: right click on an actor, "Back up", then "Restore" shows the panel with that one version.
- [ ] **Step 3: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:aria-labels`, `pnpm --filter @shadowcat/shell e2e backup-browser` pass.
- [ ] **Step 4: Commit** with subject `feat: back up a document from its menu`.

### Task 30b: Pick several documents for one backup

**Files:**
- Create: `src/modules/backup-browser/src/NewBackup.svelte`, `src/modules/backup-browser/src/NewBackup.test.ts`
- Modify: `src/modules/backup-browser/src/BackupBrowserPanel.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/backup-browser.md`
- Test: also `src/client/shell/e2e/backup-browser.spec.ts`

**Interfaces:**
- Consumes: `DocumentChecklist.svelte` (Task 29), `listBackupTypes`, `createWorldBackup`, `ctx.documents`.

The backup browser gets a button "New" above its list. It opens a view in the panel, in the place of the list, with "Back" on top: `DocumentChecklist` over the documents the world has now, a name field that may stay empty, and "Back up (3)" with the number chosen, off while it is 0. The list holds the documents of every type for which `listBackupTypes` says `standalone`, by type and then name, with the search field and the type filter. What sits inside a document, such as a scene's walls, comes with it; a line above the list says so. The choice stays while the search or the filter changes. "Back up" sends `{ kind: "documents", ids }`, goes back to the list and shows the new row.

- [ ] **Step 1:** Build it. Look at it at phone, tablet and desktop width on a world with a few hundred documents; take screenshots to show the user.
- [ ] **Step 2: Write the tests.** `NewBackup.test.ts`: two documents of two types, the second found by search after the first was chosen, are sent as `ids` with the name; a wall is not in the list; with none chosen the button is off. `backup-browser.spec.ts`: pick an actor and a note, back up, and the new row opens with both.
- [ ] **Step 3: Verify.** `pnpm --filter @shadowcat/module-backup-browser test`, `pnpm -r typecheck`, `pnpm lint:scroll-fade`, `pnpm lint:aria-labels`, `pnpm --filter @shadowcat/shell e2e backup-browser` pass.
- [ ] **Step 4: Commit** with subject `feat: a GM picks several documents for one backup`.

### Task 31: The key screen and the roster mark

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

## Order of the backup tasks

Two checkouts: "backups" is `.worktrees/backups`, "main" is the main checkout. Two tasks that change Rust never run at once in one checkout, because a half-edited tree breaks the other's compile.

| Task | Where | Waits on | Files it shares with others |
|---|---|---|---|
| 26b Bring the built files to the new design | backups | 26 | the `checkpoint/` folder with 28c |
| 26c Full copy goes: server and command line | main, the only Rust there | 26b, merged into main | `http/mod.rs` and `commands/tests/routes.rs` with 28 and 28c; `http/tests.rs` with 26b |
| 27 Put documents or a world back | backups | 26b; 22 and 23 merged in | `ws/room/restore.rs` with 28b |
| 27b Old chat stays quiet | main | none | none |
| 28 Backup tools and routes | backups | 27 | `http/world_backups.rs` with 28b and 28c; `world-backup-rest.ts` with 28b; `core/src/index.ts` with 28c and 30 |
| 28b Settings backup | backups | 28 | as named for 27 and 28 |
| 28c Server backup | backups | 28b; 26c merged in | as named for 26b, 26c and 28 |
| 29 Backup browser | main | 28c, merged into main; 31 | `en.ts` with 30, 30b and 30c; `backup-browser.spec.ts` with 30b and 30c |
| 30 "Backups" in the settings | main | 28c, merged into main; 31; the `BackupNav` file of 29 | `en.ts`; the settings module with 31 |
| 30c Document menus | main | 28, merged into main; the `BackupNav` file and the spec file of 29 | `en.ts`, `backup-browser.spec.ts` |
| 30b Pick several documents | main | 29, 30 and 30c | `en.ts`, `backup-browser.spec.ts` |

26c, 27 and 27b run at the same time. The builder of 29 writes `backupNav.svelte.ts` first; after that 29, 30 and 30c run at the same time. Each adds its own block of keys to `en.ts`. 26b, 27 and 28b touch locking or the order of writes, and 28b and 28c touch who may do what: they are the ones to review with most care.
