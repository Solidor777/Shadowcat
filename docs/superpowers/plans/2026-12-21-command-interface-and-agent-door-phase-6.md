# Phase 6: undo and redo in the browser, backups, and the screens for keys and history

Shared types are in the index file's "Interfaces used by more than one task".

**Undo in one paragraph.** The stack lives in the tab. It only remembers which confirmed changes were the person's own, in order. To undo one, the tab names it, and the server puts it back from what it recorded when the change was made. The answer names the command that did this, and redo takes back that command in the same way. So a chain of undo and redo stays exact.

**Backups in one paragraph.** A backup is a file with one document in it. A checkpoint is a file with a list of backups. Both lie in the server's backup folder, one folder per world, and there is no table for them in the database. Restoring documents is an ordinary write in the room. Restoring a whole world replaces the world's rows and makes every tab load the world again.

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
| The whole world is restored from a checkpoint | Empties (Task 27) |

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

**Files:**
- Create: `src/server/src/checkpoint/mod.rs` (types and ids), `src/server/src/checkpoint/files.rs` (paths, reading, writing), `src/server/src/checkpoint/store.rs` (`CheckpointStore`), `src/server/src/data/sqlite/saved_documents.rs`
- Modify: `src/server/src/lib.rs`, `src/server/src/config.rs`, `src/server/src/main.rs`, `src/server/src/backup/catalog.rs` (`resolve_backup`), `src/server/src/data/repository.rs`, `src/server/src/data/command.rs` (`WriteOrigin::BackupRestore`), `src/server/src/ws/mod.rs`, `src/server/src/ws/room.rs` (`commit_ops_locked`, `publish_correlated`, `commit_combat_and_fire`), `src/server/src/ws/room/registry.rs`, `src/server/src/ws/conn/merge_intents.rs` (`push`), `src/server/src/http/routes.rs` (`delete_world`), `src/server/src/bin/test_server.rs` and `src/client/core/src/e2e/server-process.ts` (a `--world-backups-dir` argument: the store's root, a temporary folder per server), `src/server/test-support/src/lib.rs` (a temporary root per harness server), `src/client/shell/e2e-support/server-process.ts` (its comment that an in-memory server has no backups folder), the fake repository in `src/server/src/ws/vfx/tests.rs`
- Test: `src/server/src/checkpoint/tests.rs`, `src/server/src/backup/catalog/tests.rs`, `src/server/src/ws/room/tests/checkpoints.rs`, `src/server/tests/dry_run.rs`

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

- Produces: `AUTOMATIC_CHECKPOINT_OVER: usize = 100`, `AUTOMATIC_KEPT: usize = 20`, `Room::checkpoint_before(&self, repo: &dyn Repository, ctx: &PermissionContext, documents: usize, ts: i64) -> Result<(), DataError>`, `WriteTag.size_checked: bool`, `WsState::with_checkpoints(self, store: Arc<CheckpointStore>) -> Self`. The registry gives the store to each room.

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

**The server's own checkpoint.** It is made before any one call that changes more than `AUTOMATIC_CHECKPOINT_OVER` documents. The count is for the call and not for each command, because some calls commit in a loop:

| Where | What is counted, before the first write |
|---|---|
| `commit_ops_locked`, for a call with one command | `count_changed`. By query it includes what sits under a deleted document, all walls of a scene whose `wallsVisible` setting changes, and all tokens linked to an actor whose picture pool (`/engine/visual`) is saved, because the server writes those too |
| `push` of a template, which writes one command per copy | The copies it is about to write |
| `publish_correlated`, when placed tokens may fire triggers afterwards | `count_changed` and one more for each placed token |
| `commit_combat_and_fire`, when turn or round triggers follow | `count_changed` and one more for each token in the plan |

The three last call `checkpoint_before` themselves and set `size_checked` on their commits, so `commit_ops_locked` does not count again. Look through the callers of `publish` and `commit_ops_locked` for one more loop whose length has no limit under 100; if there is one, give it a row here.

`checkpoint_before` does nothing at or under the limit, and in a dry run it only adds the note "the real call makes a checkpoint first". A restore (`BackupRestore`) does not call it, since it makes its own backup. Where the call is one command, that command runs once as a preview before the checkpoint, so a call that would be refused makes nothing. A push has worked out who may write what before it starts. A failed checkpoint refuses the call with "no backup could be made, so nothing was changed" (for a push, `merge_error` with `internal`). After the write `drop_old` runs; a failure there is logged. The checks inside hold `publish_guard`, and `checkpoint_before` takes it when the caller does not hold it (`push`).

**How long the world waits.** While this checkpoint is written, nobody else's change in that world is saved. The limit is 2 seconds for a world with 5,000 documents, for the first checkpoint, which writes every document, and for a second one. Step 2 measures both. Over the limit, stop and ask the user, with the two numbers.

**Deleting.** A backup that a checkpoint lists is refused as `Listed` with those checkpoints' names. Deleting a checkpoint also takes the documents that no other checkpoint lists and that have no file in `backups`. The files are first moved into one folder `removed-<uuid>` beside them, the checkpoint's own file first, and that folder goes to `Trash::discard` as one entry. A `removed-` folder left by a crash goes to the trash at the next start. `drop_old` counts server-made checkpoints and server-made single backups apart, keeps `AUTOMATIC_KEPT` of each, and removes the oldest over that in the same way. Deleting a world sends its folder to the trash, beside its assets.

**The whole-server backup** keeps its own folders in the same place. Its list already skips a folder without `world.db`, so `worlds` never shows and is never pruned. `resolve_backup` accepts any folder name, though, so a request to delete "worlds" would throw every world's backups away: it refuses that name from now on. A whole-server backup copies the database and the assets, and not this folder.

- [ ] **Step 1:** Write the types, the files and the store.
- [ ] **Step 2: Run it once** on a copy of a real world, from a scratch test: a world checkpoint, a second one right after, and one after changing three documents. Write down times, sizes and the number of new files, and the time of a list with 200 checkpoints of 5,000 documents. In the same world, measure how long another person's change waits while the server makes its own checkpoint, the first time and the second time (limit: 2 seconds). Show the numbers to the user.
- [ ] **Step 3: Write the tests.** `checkpoint/tests.rs`:
  - `one_document_is_a_backup_and_a_scene_with_walls_is_a_checkpoint`; a type and a group give checkpoints; a world's holds a whisper and the settings rows.
  - `an_unchanged_document_is_not_saved_again`: two checkpoints with one change between them add one file, and the second lists the first's files.
  - `the_same_number_with_other_content_is_saved_again`: a document with the same `seq` and other text gets a new file.
  - `a_checkpoint_without_its_own_file_is_not_listed`, and its documents are used by the next one.
  - `a_damaged_file_is_named_and_the_rest_is_listed`: a cut list, a changed byte in a document, text that is no JSON. Reading each gives `Damaged`.
  - `a_backup_in_a_checkpoint_cannot_be_deleted_alone`; `deleting_a_checkpoint_keeps_what_another_lists`; `a_deleted_checkpoint_is_one_entry_in_the_trash`; `with_a_damaged_list_no_document_file_is_removed`.
  - `the_oldest_server_made_one_is_dropped`: with 21 checkpoints and 20 single backups made by the server, one checkpoint goes and no single backup; with 21 of each, one of each. Older ones a person asked for are still there.
  - `a_type_added_by_a_module_is_listed_with_its_count`: a document of type `mock-vehicle`.
  - `only_ids_become_paths`: `..`, `a/b`, `C:\\x`, a `Uuid` with a tail, and a 31-digit hash do not parse as `SavedId`.
  - `names_and_tags_live_in_the_files`: a new store on the same folder lists them.
  `backup/catalog/tests.rs`: `the_world_backups_folder_is_no_whole_server_backup`: not listed, not planned for pruning, and `resolve_backup(root, "worlds")` is an error.
  `ws/room/tests/checkpoints.rs`: `a_call_over_100_documents_makes_a_checkpoint_first`: 101 updates give one, which holds the values from before; 100 give none; deleting a scene with 100 walls gives one; undoing that deletion gives one. `what_the_server_adds_is_counted`: saving the picture pool of an actor with 100 linked tokens (101 documents) gives one and with 99 none; the same for `wallsVisible` on a scene with 100 and with 99 walls. `an_undo_whose_checkpoint_fails_can_be_tried_again`: the root is a file, the undo of a large change is `NotNow` and nothing changes; with a good root the same request works. `a_refused_large_call_makes_no_checkpoint`; `a_large_call_whose_checkpoint_fails_is_refused` (the root is a file). `a_push_to_101_copies_makes_a_checkpoint_before_it_starts`: it holds all 101 copies as they were; a push to 100 makes none; with a root that is a file the push is refused and no copy has changed. `a_call_and_its_triggers_count_together`: 60 tokens placed on a trap make one before the first of them is written. In `src/server/tests/dry_run.rs`: a dry run of the push to 101 copies has the note. In `src/server/src/http/tests/world_backups.rs` (new, declared in `http/tests.rs`): `deleting_a_world_trashes_its_backups`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat checkpoint`, `cargo test -p shadowcat`, `pnpm lint:walk-sites` pass. If the last one names the new folder reads, add them to `scripts/walk-sites.json` with their reason.
- [ ] **Step 5: Commit** with subject `feat: the server keeps backups and checkpoints of a world as files`.

### Task 27: Restore documents, and restore a world

**Files:**
- Create: `src/server/src/ws/room/restore.rs`, `src/server/src/data/sqlite/world_restore.rs`
- Modify: `src/server/src/data/sqlite.rs` (`connect` and the checks named below), `src/server/src/ws/room.rs`, `src/server/src/ws/room/registry.rs`, `src/server/src/ws/conn.rs` (`replay`, the send loop, `handle_socket`), `src/server/src/ws/protocol.rs` (`Welcome`), `src/server/src/ws/room/undo.rs`, `src/client/core/src/wire.ts`, `src/server/src/agent/events.rs`, `src/server/src/agent/session.rs`, `src/client/shell/src/lib/worldSession.svelte.ts` (`#reloadWorldState`, the `welcome` handler)
- Test: `src/server/src/ws/room/tests/restore.rs`, `src/server/tests/world_restore.rs`, `src/client/shell/src/lib/worldSession.test.ts`, `src/client/shell/src/lib/worldSession.undo.test.ts`, `src/client/core/src/wire.test.ts`

**Interfaces:**
- Consumes: Task 26.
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

`created_at` and `updated_at` are left out, of the comparison and of the `Update`: no one may write them, and the server sets the second at every write. A document that is made again keeps its saved `created_at`.

Rules:
- Everything else is left alone, documents made since included.
- The saved parent is gone and is not in the same restore: a document that may stand alone (`may_stand_alone`, Task 20) goes to the top level, and the report lists it under `moved_to_top`. For any other the whole restore is refused as `invalid`, and the text names the document and says to restore its parent too.
- An owner whose account is gone is left out.
- The writes go through the room's ordinary write path with `WriteOrigin::BackupRestore`, as one command. Open tabs get it as an ordinary event. It fires no region triggers. After it, `settle_region_membership` runs for each token that was put back or moved, and a glide of it that is still running ends, as after an undo. The new origin joins three matches in `WriteOrigin`: `is_server_authored`, `skips_capability_gates` and `keeps_saved_state`.
- **No picture is drawn at random,** because of `keeps_saved_state` (Task 20). A token that comes back or goes back keeps the picture it was saved with, and restoring an actor leaves the pictures of its linked tokens alone.
- **The rest of what the server adds to a change still happens.** The clearest case: a restored scene whose `wallsVisible` differs from now also changes the roles of its walls, those made since included. So "everything else is left alone" holds for what people wrote, and not for what the server works out from it.
- For this origin only, these checks allow it: a new or changed `audio-state`, `system-defaults` or `message` document; the paths `/base`, `/source` and `/schema_version` in an `Update`; and what `keeps_saved_state` keeps for a `Create`. The engine-body, size, containment and wall checks run as always. A config document whose type exists once per world and now has another id is refused, with its name.
- Before it: the operations run once as a preview, so a restore that would be refused makes nothing. Then the server backs up the documents it is about to change, as they are now, with the reason `BeforeRestore`. When every one of them is missing now, there is nothing to save and `safety` is empty.

**Restoring a world.** For a whole world checkpoint. In this order:
1. Read every backup of the checkpoint and its settings. Run each document through `normalize_engine_opt`, and look for its parent in the checkpoint. A document that is damaged, fails or has a parent that is not there refuses the restore with its name, before anything is made or changed. This step is one function, `check_world_checkpoint`; a dry run calls it too, so both give the same refusal.
2. Hold the live room's `publish_guard`. Make a world checkpoint with the reason `BeforeRestore`.
3. Mark the world as being restored in the registry. From here `get_or_create` answers `Err(DataError::Conflict("the world is being restored"))` for it, before it looks at the open rooms. `join_refusal` turns that into `internal`, after which a tab tries again by itself. It must not be `Ok(None)`, as for a world being deleted: a tab takes "world not found" as final. The mark goes on every way out, also after an error.
4. One transaction, `replace_world_rows`: with foreign keys checked at the end, write every saved document, keeping `created_seq`; then delete the documents the checkpoint does not hold, children first, with `delete_document_tx`. Not "delete all, then insert": that would take every asset out of its folder. Then write the five settings rows, work out the folder tags of assets again, raise `worlds.seq` by one and store that number in `world_restores`. Search text follows each write. An owner whose account is gone is left out. If it fails, the old room goes on as before.
5. Mark the old room as retired. `commit_ops_locked` on a retired room answers `conflict` ("the world was restored; read it again"), so a call that was under way cannot write old state.
6. Build the new room from the database with `open_room`, the part of `get_or_create` that reads and places a room, which does not look at the mark. It takes the old room's place. Run `reseed_world_config` on it. Steps 5 to 8 are one function, `RoomRegistry::swap_restored_room`.
7. Take the mark away. A tab that joins from now on gets the new room.
8. Only now close every connection of the old room, with `RoomEvent::Restart`, a new kind that ends the socket without the frame that tells a tab it was removed. The tab connects again by itself.

**No way out leaves the old room in use.** From the end of step 4 a guard holds the old room. When the function ends in any way before step 8, by an error or because the caller went away, the guard marks the old room as retired, takes it out of the registry, takes the mark away and closes every connection of the old room. The next tab that joins then opens the room from the database.

One gap is left: a connection that took the old room before step 5 and subscribes to it after step 8 would never be closed. So `handle_socket` looks at the room once more after it subscribed, and refuses with `internal` when it is retired.

The room's own memory (moves under way, open portal offers, the ring of recent events, sound timers) ends with the old room. This is the same as after a server start: the music of the active scene starts again when a person enters. The combat clock is in documents and comes back as saved. What players have explored is not part of a checkpoint and stays as it is, also for a scene that comes back (Task 20). A picture deleted since shows as missing, and files added since stay.

**How tabs reload.** `RoomRegistry::get_or_create` reads the number in `world_restores` into the room. `replay` starts no lower than one past it, so a tab that asks for older events sees the gap it already knows (`onReplayGap`) and loads the world again. `events_wait` gives `gap: true` below the same number. `#reloadWorldState` also calls `reconcileInstalledModules`, because the enabled modules may have changed.

**The undo stacks.** `Welcome` gains `restored_at: Option<i64>`, the number in `world_restores`. A tab that sees another value than at its last `welcome` empties its stack. The server also refuses to put back a change at or below that number, with "the world was restored since", so a tab that asks at the wrong moment cannot write old values into the restored world.

An agent's session goes on; `AgentSessions::touch` marks the agent in the new room at its next call.

- [ ] **Step 1:** Write the restore of documents.
- [ ] **Step 2:** Write the restore of a world.
- [ ] **Step 3: Run it once.** Two browsers, GM and player. Make a world checkpoint; change an actor, delete a scene, send chat, put an asset in another folder; restore only the scene and what was in it; then restore the whole world and watch both reload. Record both to show the user.
- [ ] **Step 4: Write the tests.**
  `ws/room/tests/restore.rs`:
  - `a_changed_document_goes_back_and_a_deleted_one_returns`: id, owner, permissions, `base` and parent equal the saved ones; a wall added since is still there; an actor not in the restore is unchanged.
  - `some_documents_come_back_out_of_a_world_checkpoint`: a scene with its walls and one chat message, of five changed documents.
  - `a_table_whose_folder_is_gone_goes_to_the_top` (in `moved_to_top`), and `a_token_whose_scene_is_gone_is_refused_and_nothing_changes`: no new file either.
  - `times_are_not_compared`: a document that was changed and changed back has another `updated_at`; the restore writes nothing for it, and one that did change is restored with no refusal over `/updated_at`.
  - `no_picture_is_drawn`: an actor with a random picture and two linked tokens are saved. Then the pool changes so that it can no longer give the saved pictures, and a third linked token is placed. The actor and one unchanged token are restored. That token has its saved picture, and so has the second, which is not in the restore; the third keeps the one it had.
  - `walls_outside_the_restore_follow_their_scene`: the scene was saved with `wallsVisible` on and has it off now; restoring only the scene makes a wall drawn since readable for players.
  - `a_restore_can_be_taken_back`: restoring `safety` gives the state before.
  - `a_restore_fires_no_triggers`: a token goes back out of a region with an enter and a turn trigger, in the middle of a glide; no further command follows, and the token can move at once. Then its turn comes: the turn trigger does not fire. A token restored into the region does fire it at its turn.
  - `a_player_receives_a_restore_filtered`: the event a player gets lacks the GM-only part.
  `tests/world_restore.rs`:
  - `a_world_goes_back_whole`: documents, chat and settings rows equal those of the checkpoint, and a document made since is gone; members and invites are as they were at the restore; an asset in a folder that stayed is still in it; one in a folder made since has no folder.
  - `open_connections_restart_and_see_a_gap`: the socket closes with no `evicted` frame; a new one that names an old number gets `resync_begin` with `from_seq` above it.
  - `tabs_that_connect_during_the_restore_end_in_the_restored_world`: the test holds the store's one connection, so step 4 waits. One tab that was in the world reconnects and one that was not joins. Both are refused with `internal` and never with `world_not_found`; when the store is free they try again and get the restored documents. A third takes the old room before the restore and subscribes after it: it is refused with `internal`.
  - `a_failed_restore_leaves_the_world_open`: the test adds a trigger to its database that refuses the write to `world_restores`, so step 4 fails; the old room still takes writes and a new tab joins.
  - `a_checkpoint_that_lacks_a_parent_is_refused_first`: a list with the scene of a token taken out; the refusal names the token, no checkpoint was made and the world is unchanged.
  - `a_failure_after_the_rows_were_replaced_closes_the_old_room`: `swap_restored_room` with a store whose pool is closed gives an error; the registry has no room for the world, the old connection is closed, and with an open store a new tab gets the restored documents.
  - `an_undo_from_before_the_restore_is_refused`: the answer is `invalid` and nothing changes.
  - `a_write_under_way_does_not_reach_the_restored_world`: a held intent on the old room gets `conflict`.
  - `a_damaged_backup_refuses_the_world_restore`: the world is unchanged and a new connection gets `welcome`.
  - `events_wait_reports_the_restore_as_a_gap`.
  `worldSession.test.ts`: a reload after a gap calls `reconcileInstalledModules`. `worldSession.undo.test.ts`: `a restored world empties the stack`, and a `welcome` with the same number keeps it.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat restore`, `cargo test -p shadowcat --test world_restore --test ws_convergence`, `pnpm --filter @shadowcat/core test wire`, `pnpm --filter @shadowcat/shell test worldSession` pass.
- [ ] **Step 6: Commit** with subject `feat: a backup, a checkpoint or some of its documents can be put back while the world is open`.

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

- Produces, in `world-backup-rest.ts` on `apiPath`: `createWorldBackup`, `listWorldBackups`, `listBackupTypes`, `listBackupDocuments`, `getBackupDocument`, `updateWorldBackup`, `restoreWorldBackup`, `deleteWorldBackup`, each with the world's id first. The names `listBackups`, `restoreBackup` and `deleteBackup` belong to the whole-server backup.

`limit` is 50 by default and at most 200. `backup_restore` on a world checkpoint with no `documents` restores the world. In every other case it restores documents: the named ones, or all. `children` is true by default and adds what sat under a named document in that checkpoint. It has `DryRun::Supported`. A dry run of documents gives the operations as any other. A dry run of a world runs every check of step 1 in Task 27 and gives the same refusal as the real call. Without one it changes nothing, makes no checkpoint, and gives a note with the number of documents that go back, return and leave. The other tools that change something have `NotApplicable`, because they change no document.

`BackupFault` maps to a tool error: `NotFound` → `not_found`; `Listed` → `conflict`, with the checkpoints' names; `Damaged` and `Invalid` → `invalid`, with the reason; `Io` → `internal`. A server with no backup folder set up answers `unavailable`.

`get_info` gains one line: before risky work made of many calls, make a checkpoint with `backup_create`, and put it back with `backup_restore` when the work went wrong.

- [ ] **Step 1:** Write the routes, the entries and the client functions.
- [ ] **Step 2: Run it once.** With the terminal agent: back up all actors, change three, read one as saved, put that one back, then the rest. Keep the output to show the user.
- [ ] **Step 3: Write the tests.** Tool tests, a `does` and a `refuses` for each of the eight. `backup_document` `does: shows a whisper as it was saved`. `backup_restore` `does: one scene with its walls out of a world checkpoint, and the rest stays`, `does: a whole world`. `backup_list` `does: the versions of one document from two checkpoints`. Each `refuses` uses an item of a second world the same GM runs (`not_found`); `backup_create` refuses a document that is not there; `backup_delete` also `refuses: a backup a checkpoint lists` (`conflict`). In `dry_run.rs`: `backup_restore` for documents, for a world, and for two world checkpoints, one with a damaged backup and one that lacks a parent (each refused with the same text as the real call), all through `assert_untouched`, which now also compares the names of the files in the backup folder. In `agent_keys.rs`: `a_player_reaches_no_backup`: 403 on all eight routes with a player's login. In `src/server/src/http/tests/world_backups.rs`: `an_item_with_a_path_in_it_is_refused`: `..%2F..%2Fx` → 404 and no file read. Rest functions: the path carries the base path, and an error answer becomes the thrown text.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat`, `pnpm --filter @shadowcat/core test`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm lint:route-prefix` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM and a program can make, read and restore backups`.

### Task 29: The backup browser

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

### Task 30: "Back up" in the settings and in document menus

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
