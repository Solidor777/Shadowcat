# Phase 6: sessions, undo and the two screens

Shared types are in the index file's "Interfaces used by more than one task".

**How undo decides.** The unit is one stored command. Undo takes a session's commands newest first. It skips those already reversed and those that are themselves a reversal. For each it checks every operation; if one check fails, the whole command is skipped with a reason, and undo goes on with the next.

| Operation the session made | Reversed by | Checked first |
|---|---|---|
| Set or remove fields | Setting the old values, or removing a key that was new | Writing the session's values again would change nothing. That is: apply them to a copy of the document as it is now, run `normalize_engine_opt`, and compare with the document. This also holds when the stored form filled in defaults. |
| Create a document | Deleting it | The document still exists, equals what the session created (leaving out server time stamps), and has no child or embedded item that is still there. A child the session made was reversed earlier, so one that is left was made or changed by someone else. |
| Delete a document | Creating it again with the same id, parents before children | No document has that id, and its parent exists or is created in the same reversal. |
| Move to another parent | Moving back | It is still under the parent the session chose, and the old parent exists. |

Newest first matters: when a session wrote A to B and then B to C, reversing the second brings back B, so the first one's check holds. When someone set D in between, both are skipped and D stays.

**Reasons for a skip:** `changed_since`, `has_children`, `missing` (the document or its parent is gone), `exists_again`, `refused` (the engine-body check in `apply_command` failed, with its text).

**What undo cannot reverse:** anything outside the command log. The report names it from `outside_changes` and sets `assets_touched` when an asset command is among them.

### Task 19: Reverse a session in the store and the room

**Files:**
- Create: `src/server/src/data/sqlite/undo.rs`, `src/server/src/ws/room/undo.rs`
- Modify: `src/server/src/data/command.rs` (`invert`), `src/server/src/data/sqlite.rs` (`apply_command`), `src/server/src/data/repository.rs`, `src/server/src/ws/room.rs`
- Test: `src/server/src/data/command/tests.rs`, `src/server/src/data/sqlite/tests/undo.rs`, `src/server/src/ws/room/tests/undo.rs`

**Interfaces:**
- Produces: `StoredCommand.created: Vec<CreatedKey>` (empty by default and left out of the JSON when empty), with `CreatedKey { op: u32, change: u32 }`. The store lists each field change whose path had no value before the write.
- Changes: `Operation::invert(&self, created: &[u32]) -> Operation` and `Command::invert(&self, created: &[CreatedKey]) -> UnsequencedCommand`. A listed change inverts to a removal. Only tests call them today.
- Produces: `Repository::apply_tagged_command(&self, cmd: UnsequencedCommand, tag: WriteTag) -> Result<StoredCommand, DataError>`. `apply_command(cmd)` becomes a provided method that calls it with `WriteTag::default()`.
- Produces: `SqliteRepository::reverse_session(&self, req: ReverseRequest) -> Result<Reversal, DataError>` with `ReverseRequest { world: Uuid, session: Uuid, back_to: Option<i64>, author: Uuid, ts: i64, preview: bool, tag: WriteTag }` and `Reversal { stored: Vec<StoredCommand>, skipped: Vec<SkippedChange> }`.
- Produces: `Room::undo_session(&self, repo: &SqliteRepository, ctx: &PermissionContext, session: Uuid, back_to: Option<i64>, ts: i64) -> Result<UndoReport, DataError>`; `pub(super) async fn announce_locked(&self, stored: StoredCommand) -> Command`, the part of `commit_ops_locked` after the store call.

Why `created` is stored: an old value of `null` stands both for "no key" and for a key that held `null`. Only the write knows which. It is kept beside the command and not on `FieldChange`, so the wire form and the many places that build a `FieldChange` stay as they are. To be complete for undo, Task 9 already adds the field, so every session has it from its first command.

The whole undo is one database transaction, with a savepoint per command. A command whose check or write fails goes back to its savepoint. A dry run ends in a rollback, so later reversals still see the earlier ones. The shared body of `apply_command` takes the open transaction. When `tag.undoes` is set, that body first runs `align_wall_roles` on the operations, as the normal write path does. So a wall that comes back, or a scene whose setting comes back, gets the right visibility, and the correction is part of the stored command that clients receive.

`Room::undo_session` holds `publish_guard` throughout, requires the GM role, and calls `announce_locked` for each stored reversal in order. So every client learns of it as normal `event` frames and needs no new code. It then clears the room's memory that no document holds: `turn_round_dedup` for each combat touched, and `moving` and open portal offers for each token touched. It fires no triggers and starts no sound.

- [ ] **Step 1:** Fix `invert` with the `created` list.
- [ ] **Step 2:** Write the store part, then the room part.
- [ ] **Step 3: Run it once.** With the terminal agent change an actor, make a scene with two walls, advance a combat and send a message; then call `undo_session` from a scratch test and compare the world with a snapshot taken before.
- [ ] **Step 4: Write the tests.**
  In `data/command/tests.rs`: `reversing_a_new_key_removes_it`: apply, invert, apply gives the first document exactly, for a new key and for a key that held `null`.
  In `data/sqlite/tests/undo.rs`:
  - `a_whole_session_goes_back`: create, set, move, delete with children, a chat message and a combat advance; afterwards all documents equal the ones before, time stamps aside.
  - `back_to_a_point_keeps_what_came_before`.
  - `a_field_changed_since_is_kept_and_reported`: another user's value stays; the skip is `changed_since` with that seq; a change to another document is still reversed.
  - `one_changed_field_keeps_the_whole_command`: a command that set two fields of which one was changed is skipped whole.
  - `a_created_document_with_someone_elses_child_is_kept` (`has_children`), and `a_created_document_edited_since_is_kept`.
  - `a_deleted_tree_comes_back_with_its_ids_and_order`, and `a_deleted_child_whose_parent_is_gone_is_reported` (`missing`).
  - `defaults_added_by_the_store_do_not_block_undo`: a whole `/engine` write that left out optional fields.
  - `a_wall_is_right_after_undo`: the session deleted a wall, then the GM changed the scene's wall visibility; the wall that comes back follows the new setting.
  - `undo_twice_changes_nothing`: the second report has nothing reversed.
  - `a_dry_run_of_undo_reports_the_same_and_changes_nothing`.
  In `ws/room/tests/undo.rs`: `clients_see_each_reversal_as_an_event`: a player's connection gets the reversals in seq order, filtered for that player. `a_player_cannot_undo` → `Forbidden`.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat undo`, `cargo test -p shadowcat command` pass.
- [ ] **Step 6: Commit** with subject `feat: the server can reverse what one agent session changed`.

### Task 20: List and undo sessions from tools and from the browser

**Files:**
- Create: `src/server/src/http/agent_sessions.rs`, `src/client/core/src/agent-rest.ts`, `src/client/core/src/agent-rest.test.ts`
- Modify: `src/server/src/http/mod.rs`, `src/server/src/commands/list.rs`, `src/server/src/agent/tools.rs`, `src/client/core/src/index.ts`
- Test: `src/client/core/src/e2e/tools/sessions.e2e.test.ts`, `src/server/tests/agent_door.rs`

**Interfaces:**
- Consumes: `Room::undo_session`, `UndoReport`.
- Produces `Agent` entries: `session_list {}`; `session_changes { session?, offset?, limit? }`; `session_undo { session?, back_to?, dry_run? }`, which supports a dry run. `session` defaults to the caller's own. `back_to` is a sequence number that is kept.
- Produces routes on the login cookie, GM only (`require_gm`): `GET /api/worlds/{id}/agent-sessions` → `AgentSessionView[]`; `GET /api/worlds/{id}/agent-sessions/{session}/changes` → `SessionChange[]`; `POST /api/worlds/{id}/agent-sessions/{session}/undo` with `{ back_to?: number, dry_run?: boolean }` → `UndoReport`.
- Produces, in `agent-rest.ts`, on `apiPath`: `listAgentKeys()`, `createAgentKey(label: string)`, `revokeAgentKey(id: string)`, `listAgentSessions(world: string)`, `listSessionChanges(world: string, session: string)`, `undoAgentSession(world: string, session: string, opts: { backTo?: number; dryRun?: boolean })`.

Every session of the world is listed, whoever's key it was, because undo is for the GM of the world. A reversal made by a session is stored with that session's id and is left out of its list of changes.

- [ ] **Step 1:** Write the entries, routes and client functions.
- [ ] **Step 2: Write the tests.** Add `session_undo` to the table in `src/server/tests/dry_run.rs`. Tool tests per entry: `session_undo` `does: a session's own changes go back`, `does: it says that uploads stay` (`assets_touched == true` after an `asset_upload`), `refuses: a session of another world` (`not_found`). In `agent_door.rs`: `a_player_cannot_list_or_undo_sessions` → 403 on all three routes. Rest functions: the path carries the base path, and an error answer becomes the thrown text.
- [ ] **Step 3: Verify.** `pnpm --filter @shadowcat/core test`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm lint:route-prefix` pass.
- [ ] **Step 4: Commit** with subject `feat: a GM can list agent sessions and undo them`.

### Task 21: The two screens and the roster mark

**Files:**
- Create: `src/modules/settings/src/AgentKeys.svelte`, `AgentKeys.test.ts`, `AgentSessions.svelte`, `AgentSessions.test.ts`
- Modify: `src/modules/settings/src/index.ts`, `src/modules/settings/src/Settings.svelte` (the built-in categories), `src/client/ui-kit/src/locales/en.ts`, `src/client/ui-kit/src/appContext.ts` (`agents: ReadonlySet<string>`), `src/client/shell/src/lib/worldSession.svelte.ts`, `src/client/shell/src/lib/Table.svelte`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts`, `src/modules/topbar/src/Presence.svelte`, `docs/site/modules/settings.md`
- Test: `src/client/shell/e2e/agents.spec.ts`, `src/modules/topbar/src/Presence.test.ts`

**Interfaces:**
- Consumes: the functions of `agent-rest.ts`; `AgentPresence` and `Welcome.agent_users`.

Layout, within the existing settings surfaces:
- **"Agents"**, a settings category for the GM (the same visibility rule as "Invites"), with two sections: "Keys" and "Sessions". The category "Shortcuts" already uses the id `keys`, so this one's id is `agents`.
- **Keys** follows `InviteManager.svelte`: a name field and a "Create" button; the new key once, in a read-only field with "Copy", with one line under it to paste into a terminal; the list with name, last use ("never" when none) and "Revoke" behind `confirmDialog`. The line holds this world's door address, made with `apiPath` and the page's origin, and the key in the `Authorization` header. The text says the key cannot be shown again.
- **Sessions** lists key name, start, last use, whether it is active and the number of changes. "Changes" opens the list of that session. "Undo" on a session, and "Undo to here" on a change, first ask the server for a dry run and show in `confirmDialog` how many changes go back, how many are kept because someone changed them since, and what cannot be undone. After the undo the same counts are shown, with the kept changes by name.
- **Roster:** `Presence.svelte` shows a small agent icon beside a member whose id is in `ctx.agents`, with a translated text label, as its other badges do.

Labels are one word where possible, two at most. Lists use the shared `scrollFade` action. Touch targets are 44px. Checked at phone, tablet and desktop width.

- [ ] **Step 1:** Build both sections and the mark. Open them in a real browser at the three widths, with one live agent session. Take a screenshot of each to show the user.
- [ ] **Step 2: Write the tests.** `AgentKeys.test.ts`: the key is shown after "Create" and is gone after the list reloads; "Revoke" asks first. `AgentSessions.test.ts`: the confirm text holds the counts of the dry run, and "Cancel" sends no undo. `Presence.test.ts`: the mark shows for a member in `agents` who is offline, and that member still shows as offline. `agents.spec.ts`, one browser test from end to end: make a key on the screen, use it to change an actor's name, see the mark and the new name, press "Undo", see the old name.
- [ ] **Step 3: Verify.** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint:scroll-fade`, `pnpm lint:aria-labels` and `pnpm --filter @shadowcat/shell e2e agents` pass.
- [ ] **Step 4: Commit** with subject `feat: a GM manages agent keys and undoes agent sessions in the settings`.
