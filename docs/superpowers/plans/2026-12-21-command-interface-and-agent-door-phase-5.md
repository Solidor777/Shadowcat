# Phase 5: dry run

Shared types are in the index file's "Interfaces used by more than one task".

**Where a dry run stops.** Every document write ends in `Room::commit_ops_locked`, which calls `Repository::apply_correlated_intent`. That function opens a database transaction, runs every check (capability, old values, schema, size, engine body, containment, walls), writes the rows and commits. A dry run takes the same path to the last line and rolls the transaction back in place of committing. `commit_ops_locked` then returns the would-be command and skips the rest: the scene state, the ring, the sequence number, the send and the count.

**Notices.** All frames that are not commands go through `Room::broadcast_aux_shared`. In a dry run it records the frame in the call's report and sends nothing.

**Follow-on work.** Code after a commit that starts more work asks `dry_run()` and, when true, adds a plain name to the report instead.

**How it is shown that nothing happened.** The helper `assert_untouched` below compares the whole database and the room, and listens on a second connection.

### Task 17: The dry-run path for documents, chat, merges and combat

**Files:**
- Modify: `src/server/src/data/snapshot.rs` (`WriteTag`), `src/server/src/data/repository.rs`, `src/server/src/data/sqlite.rs`, the fake repository in `src/server/src/ws/vfx/tests.rs`, `src/server/src/commands/call.rs`, `src/server/src/ws/room.rs`, `src/server/src/ws/handlers/chat.rs`, `src/server/src/chat/mod.rs` (`enrich`), `src/server/src/agent/tools.rs`
- Create: `src/server/tests/dry_run.rs`

**Interfaces:**
- Consumes: `CallScope.mode`, `CallReport`.
- Produces: `WriteTag` (index file). Changes: `Repository::apply_correlated_intent(.., tag: WriteTag) -> Result<Applied, DataError>` in place of `intent_id: Option<Uuid>` and of a bare `StoredCommand`, with `pub struct Applied { pub stored: StoredCommand, pub drew_picture: bool }`.
- Produces: `pub fn dry_run() -> bool` and `pub fn note_follow_on(what: &str)` in `commands::call`; `DryRunReport` (index file).
- Produces, in `tests/dry_run.rs`: `async fn assert_untouched<F>(h: &Harness, call: F)`. It opens a second socket and copies every row of `documents`, `world_events`, `assets`, `explored_fog` and `link_preview_cache` and `room.current_seq()`; runs the call; compares all of them; then has the GM send one ping and asserts that it is the first frame the second socket receives.

- [ ] **Step 1: The store.** `apply_correlated_intent` ends with `if tag.preview { tx.rollback() } else { tx.commit() }`. The command it returns has the next sequence number; the report leaves the number out, since the real call may get another. `drew_picture` is true when the write drew a random picture for a token (`resolve_token_random_variants`, `redraw_linked_token_art`).
- [ ] **Step 2: The two funnels.** `commit_ops_locked` and `broadcast_aux_shared` as described above. In a dry run a validator module that faults is not switched off. When `drew_picture` is true, `commit_ops_locked` adds the note "the real call draws again, so a token may get another picture", once per call.
- [ ] **Step 3: What follows a publish.** In `publish_correlated`, skip and name: pausing sounds (`on_session_pause`), background sound (`background_after`), playlist changes (`on_playlist_tracks`), placement triggers (`fire_placement_triggers`, one line with the token count). In `commit_combat_and_fire`: skip the `turn_round_dedup` removal, and name the turn and round triggers in the plan.
- [ ] **Step 4: Chat.** Skip `link_preview::enrich` and `spawn_enrichment`; name "fetch link previews" when the message has links. For `send_message` with a roll, `recalc_roll`, `draw_table` and `combat_roll` add the note "the real call rolls again, so its numbers will differ".
- [ ] **Step 5: The door.** `dry_run: true` sets the scope's mode. For an entry with `NotApplicable` the call does not run, and the answer is `{ "dry_run": { "applies": false } }`. A dry run uses the rate budgets like a real call, because it does the same work.
- [ ] **Step 6: Run it once.** With the terminal agent, dry-run an `intent` and a `combat_advance`, watch that a second browser shows nothing, then make the real calls. Keep the output to show the user.
- [ ] **Step 7: Write the tests** in `tests/dry_run.rs`, each through `assert_untouched`:
  - `intent_reports_the_change`: `would_change` equals the operations the real call then stores, for one create, one update and one delete with children.
  - `a_drawn_picture_is_noted`: placing a token whose picture comes from a pool, and changing the picture of an actor with a linked token, both have the note; an ordinary rename has none.
  - `a_dry_run_reports_the_same_refusal`: a wrong old value gives `conflict` in both modes.
  - `chat_messages`: one table-driven test over send, edit, delete, recalc, revise audience and draw table. The send has a link: `follow_on` names the fetch, and the local preview server of the test got no request.
  - `combat`: table-driven over the ten kinds. For the advance, `follow_on` names the region trigger that the real call then fires.
  - `merges`: table-driven over pull, push and revert.
  - `commands_that_change_no_document_say_so`: for each offered entry with `NotApplicable`, `applies == false`.
- [ ] **Step 8: Verify.** `cargo test -p shadowcat --test dry_run` passes. Turn the rollback into a commit for a moment and see `intent_reports_the_change` fail; restore it.
- [ ] **Step 9: Commit** with subject `feat: document, chat, merge and combat commands can be checked without being carried out`.

### Task 18: The dry-run path for moves, doors, effects, portals, sound and folders

**Files:**
- Modify: `src/server/src/ws/room/movement.rs`, `src/server/src/ws/room/portal.rs`, `src/server/src/ws/room/placement.rs`, `src/server/src/audio/transport.rs`, `src/server/src/http/assets/mutate.rs`
- Test: `src/server/tests/dry_run.rs`

**Interfaces:**
- Consumes: `dry_run()`, `note_follow_on`, `assert_untouched`.

What each needs beyond the two funnels:
- `move_request`: do not add the token to `moving`; skip and name the region triggers. The answer carries the `move_stream` frame (the route, the stop, the cost, whether it was cut short) and both would-be commands (the position and the movement budget).
- `choose_portal`: read the offer in place of removing it; the hop itself writes through the funnel, and its triggers are named. `open_portal`: do not store the offer; the recorded frame shows it.
- `place_effect`, `toggle_door`, `audio_transport`: the funnel is enough. Any timer or sweep that is started after the write is skipped and named.
- `asset_folder_delete` with its assets: skip deleting the files and rows; name "delete N files" with the real count.

- [ ] **Step 1:** Make the changes. Search `src/server/src/ws/room`, `src/server/src/audio` and `src/server/src/combat` with the Grep tool for `.insert(`, `.remove(` and `tokio::spawn` on state a command reaches after its commit. Each hit is either behind `dry_run()` or belongs to work that is already skipped.
- [ ] **Step 2: Write the tests**, each through `assert_untouched`:
  - `a_move_reports_its_route_and_stop`: on a path that an arrest region cuts short, `reply.stop` equals the stop of the real move made after it. The real move then succeeds, so the dry run left no lock.
  - `a_portal_choice_leaves_the_offer_open`: the real choice works afterwards.
  - `open_portal`, `toggle_door`, `place_effect`, `audio_transport`: one each, comparing `would_change` with the real call's operations.
  - `a_folder_delete_keeps_its_files`: every file is still on disk and `follow_on` names the count.
  - `every_changing_command_was_tried`: the names tried in this file equal the names of `entries()` with `DryRun::Supported`, so a command added later without a dry-run test fails here. Tasks 27 and 34 add theirs.
- [ ] **Step 3: Verify.** `cargo test -p shadowcat --test dry_run` and `cargo test -p shadowcat` pass.
- [ ] **Step 4: Commit** with subject `feat: moves, doors, effects, portals, sound and folder deletes can be checked without being carried out`.
