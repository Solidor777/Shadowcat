# Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect, remove or label every accepted item of the unused-features audit: items 1 to 18, 24 and 28 to 34, and the parts of item 36 that need no further ruling.

**Architecture:** Each feature is reached through a screen, route or component that already exists. No new base class, dependency, tool or script. Protocol work comes first and runs alone, because it changes the generated types every other task reads.

**Tech Stack:** Rust (axum, sqlx, ts-rs), Svelte 5 runes, TypeScript, SCSS, Vitest, Playwright, VitePress.

**Spec:** `~/.claude/projects/C--Dev-Shadowcat/campaign/unused-features-audit/corrected-list.md` (the accepted list). Evidence for each item is in the slice files beside it.

**Execution method:** parallel-subagent-development from Task 15 on, by the user's instruction: builders run in batches, related tasks are reviewed as a group, and the full test suite runs once, after every fix is in. Until then a task runs only the tests related to its own change. `shadowcat-codebase:shadowcat-coder` writes the code; `shadowcat-codebase:shadowcat-spec-reviewer` and `shadowcat-codebase:shadowcat-code-reviewer` review it. The `## Lanes` section says which tasks may overlap if the method is changed to parallel.

**Not in this plan:** middleware pipelines (part of item 24; they go with the document hooks), sandboxed validators and `examples/validator-rust`, items 19 to 23, 25, 26, 27 and 35, the caller-following check, and all document hook work.

## Global Constraints

Copy these into every task brief. The implementer does not read this plan or the project's CLAUDE.md.

- Repository root: `C:/Dev/Shadowcat`. All paths below are relative to it. Work on branch `audit-fixes`.
- Invoke `shadowcat-codebase:shadowcat-codebase-core` first, then the subsystem skill the task names.
- Re-check each fact the task states against the code before changing anything. If a "nobody uses this" claim is wrong, stop and report it. Do not delete the item.
- Show the new behaviour once before writing the rest of its tests. One test per situation. Each test fails without the change and passes with it.
- New screen text goes in `src/client/ui-kit/src/locales/en.ts`, the only locale file. One word is best, two are fine. Never show a key or a raw English string in a component.
- Docs: every function, method and class needs a doc comment with a description, params and an `@example`. Every property, type, enum member and named arrow needs a doc comment. Every Rust item, private too, needs one, and a Rust function needs a doc example. Examples must compile.
- Comments are in the present tense and describe the current code only. No task numbers, dates, plans, history, source file names or line numbers.
- Never add a lint suppression (`#[allow]`, `#[expect]`, `eslint-disable`, `@ts-ignore`, `svelte-ignore`). Change the code instead.
- Rust unit tests go in their own file (`<stem>/tests.rs`, or `<stem>/tests/<subject>.rs`), never in an inline module.
- No source file may pass 5,000 lines. `ws/room.rs` is at 4,632, so add as little there as possible.
- `src/types/generated` is written by ts-rs. Change the Rust type, run `cargo test --all` to regenerate, then mirror the change in the Zod schemas of `src/client/core/src/wire.ts`. `src/types/index.ts` re-exports by hand.
- Client requests use `apiPath` and `wsUrl`, never a bare `/api/` string. Every new REST helper gets a case in `src/client/core/src/route-prefix-rest.test.ts`.
- No browser API that needs a secure page (use `randomUuid` from `@shadowcat/core`). Scroll areas use `scrollFade`. Touch targets are at least 44px on coarse pointers. Nothing is hover-only.
- Permanent deletes are banned. To remove a tracked file run `trash <path>`, then `git add <path>`, then check `git status`.
- `dist/` must exist before a cargo build (`pnpm build:all` makes it).
- Commit once per task with `git commit -- <paths>`. The hook runs `pnpm gate:commit`; a red gate is fixed, never skipped. Do not push. End the message with these two lines:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01GuTjnSfEemXVWEi1bTSUE2`
- The tests a task names are run with `pnpm --filter <package> test -- <file>` for TypeScript and `cargo test -p shadowcat <name>` for Rust. "Expected: FAIL" means the named assertion fails, not that the file does not compile for another reason.

## Review Focus

Each line names an input or failure that the main steps do not exercise, and the task that owns its test.

1. A change sent just before the connection drops, then a reconnect: the screen must not keep showing a change the server never got (Task 1).
2. The same user in two tabs: an event caused by tab B must not confirm tab A's pending change (Task 1).
3. A failed world import or export (too large, not an archive, signed out): the page stays open and says why (Task 23).
4. The last GM demoting or removing themselves: the server refuses, and the list still shows the true role afterwards (Task 24).
5. Deleting a combat group while a member belongs to a combatant the GM has hidden: the combatant stays hidden and ungrouped (Task 17).

---

## Part A: protocol tasks (each runs alone)

### Task 1: Match your own events to your own changes by id

List item 1 (B7). Skills: `shadowcat-codebase:shadowcat-codebase-realtime-sync`. High risk: a wrong match loses or repeats a user's edit.

Today the client treats the next event with its own user id as the answer to its oldest pending change. Chat sends, token moves, door toggles and another tab of the same user also produce such events, so the wrong prediction is confirmed. `ServerMsg::Event` already has an `intent_id` field; the server always sends null.

**Files:**
- Modify: `src/server/src/data/snapshot.rs` (`StoredCommand`), `src/server/src/data/sqlite.rs` (`apply_command`, `apply_intent`), `src/server/src/data/repository.rs`, `src/server/src/ws/room.rs` (`publish`, `commit_ops_locked`), `src/server/src/audio/transport.rs` (caller), `src/server/src/ws/conn.rs` (`send_filtered_event`, the `ClientMsg::Intent` arm), `src/server/src/ws/protocol.rs` (doc comment of `ServerMsg::Event`)
- Modify: `src/client/core/src/optimistic.ts`, `src/client/core/src/ws-client.ts`, `src/client/core/src/mock-server.ts`, `src/client/shell/src/lib/worldSession.svelte.ts`, `src/client/shell/src/App.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/protocol.md`
- Test: `src/client/core/src/optimistic.test.ts`, `src/client/core/src/ws-client.test.ts`, `src/client/shell/src/lib/worldSession.test.ts`, `src/server/tests/ws_convergence.rs`, plus the `Repository` test doubles in `src/server/src/ws/room/tests/mod.rs` and `src/server/src/ws/vfx/tests.rs`

**Interfaces (produced):**
- `StoredCommand.intent_id: Option<Uuid>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`. Old stored rows still load.
- `Repository::apply_correlated_intent(&self, ctx, world_id, ops, ts, origin, intent_id: Option<Uuid>)`. The existing `apply_intent` keeps its signature and becomes a provided method that passes `None` (it has about 400 callers).
- `Room::publish_intent(&self, repo, ctx, intent_id: Uuid, ops, ts, origin)`. The existing `publish` keeps its signature and passes `None`.
- `Room::commit_ops_locked` gains `intent_id: Option<Uuid>`. Seven parameters including `self` is the clippy limit; if it would pass that, put the request values in a small struct.
- `WsClientHandlers.onCommand(cmd: WireCommand, intentId: string | null): void`
- `WsClientHandlers.onDisconnected?(): void`, fired when the live transport closes and not for a replaced one.
- `OptimisticClient.applyCommand(cmd: WireCommand, intentId: string | null): void`. The constructor's `self` parameter is removed, because nothing reads it afterwards.
- `WorldSessionOpts.onIntentsLost?(): void`

- [ ] **Step 1: Reproduce the mismatch.** In `optimistic.test.ts` add `an own event that carries no intent id leaves the pending prediction alone`. It applies a pending intent `"a"` that renames a document, then a command by the same author with another change:

```ts
client.applyCommand(otherOwnCommand, null);
expect(client.pendingIntents()).toEqual(["a"]);
expect(client.get("doc-1")?.name).toBe("Predicted");
client.applyCommand(confirmation, "a");
expect(client.pendingIntents()).toEqual([]);
```

  Run it with the second argument ignored. Expected: FAIL, `pendingIntents()` is `[]` after the first command.
- [ ] **Step 2: Add the server test.** In `ws_convergence.rs` add `the_author_gets_its_intent_id_and_others_get_null`: user A sends an intent with a known id; A's event frame has `intent_id == id`, user B's has null, and a reconnect of A from the earlier sequence number replays the event with the id. Expected: FAIL, A's value is null.
- [ ] **Step 3: Carry the id on the server.** Implement the interfaces above. The `ClientMsg::Intent` arm calls `publish_intent`. `send_filtered_event` sends `stored.intent_id` only when `stored.command.author == ctx.user_id`, for live and replayed events. Server-authored writes (chat, moves, combat, audio) pass `None`.
- [ ] **Step 4: Match by id on the client.** `applyCommand` removes only the pending entry whose id equals `intentId`. The `"event"` case passes `msg.intent_id`. The mock server echoes the id to the sender only. Fix every caller of the changed constructor and method.
- [ ] **Step 5: Undo changes lost with a connection.** In `worldSession.test.ts` add two cases:
  - `a change lost with the connection is undone after the resync`: dispatch while connected, close the transport before any reply, reconnect, finish the resync without that event. Expect the prediction gone and `onIntentsLost` called once.
  - `a change confirmed by the replay, and one queued offline, are kept`: `onIntentsLost` is not called, and the queued one is sent.

  Implement: on `onDisconnected` add `pendingIntents()` minus the ids in `#offlineQueue` to a set. On `onResyncComplete` call `reject` for each id in the set that is still pending, clear the set, call `onIntentsLost` once if any was rejected, then run `#flushOfflineQueue()`. Do not collect the ids at welcome: a change sent between socket open and welcome is still alive. `App.svelte` shows `t("intent.lost")` as a warning. Text: "The connection dropped before your last change was saved, so it was undone."
- [ ] **Step 6: Correct the words.** Change the file header of `optimistic.ts`, the `ServerMsg::Event` doc and the two places in `docs/site/protocol.md` that say the id is always null. New meaning: the author's own event carries the id of the intent that caused it; for everyone else, and for events no intent caused, it is null.
- [ ] **Step 7: Run** the tests above, then `cargo test --all` and `pnpm -r test`. Expected: PASS. `git diff src/types/generated` shows doc text at most.
- [ ] **Step 8: Commit** `fix: match your own events to your own changes by intent id`.

### Task 2: Remove protocol fields nobody reads

List item 24 (B5, E3, I6, J6, B8). Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync`.

**Files:**
- Modify: `src/server/src/ws/protocol.rs`, `src/server/src/ws/room.rs` (replay return type), `src/server/src/ws/conn.rs` (resync replay), `src/client/core/src/wire.ts`, `src/client/core/src/mock-server.ts`, `src/types/index.ts`, `src/types/generated/` (regenerated), `docs/site/protocol.md`
- Test: `src/server/src/ws/protocol/protocol_tests.rs`, `src/server/src/ws/room/tests/mod.rs`, `src/client/core/src/wire.test.ts`

- [ ] **Step 1: Re-check uses.** `ResyncBegin.from_seq` stays: the client compares it with what it asked for, to notice a replay that starts too late. Search `src`, `examples`, `docs/site` and `src/client/shell/e2e` for `PublishFailed`, `publish_failed`, `ResyncSource` and the `resync_begin` fields `to_seq` and `source`. Continue only if every hit is a definition, a test, a mock, a log line or a doc line.
- [ ] **Step 2: Change the tests first.** In `protocol_tests.rs` the `resync_begin` case becomes `assert_eq!(serde_json::to_value(ServerMsg::ResyncBegin { from_seq: 2 }).unwrap(), json!({"type": "resync_begin", "from_seq": 2}))`. In `wire.test.ts` the frame `{ type: "resync_begin", from_seq: 2 }` must parse. Expected: FAIL.
- [ ] **Step 3: Remove** `WsErrorCode::PublishFailed`, the `to_seq` and `source` fields of `ResyncBegin`, `ResyncSource` and its re-export. Keep the frame. The room's replay function returns only the events.
- [ ] **Step 4: Regenerate.** Run `cargo test --all`. `ResyncSource.ts` is no longer produced: trash it. `docs/site/protocol.md` keeps `from_seq` and drops the other two fields.
- [ ] **Step 5: Run** `cargo test --all`, `pnpm -r test`, `pnpm -r typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `refactor: drop the unused publish_failed code and two resync_begin fields`.

### Task 3: Remove the one-shot paged search

List item 30 (B3). Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync`. The live search (`subscribeSearch`) stays; every screen uses it. The asset list has its own paging and is not touched.

**Files:**
- Modify: `src/server/src/ws/protocol.rs` (`ClientMsg::Search`: drop `cursor` and `subscribe`; `ServerMsg::SearchResult`: drop `next_cursor`), `src/server/src/ws/conn.rs` (drop the one-shot arm; every search subscribes), `src/server/src/data/repository.rs`, `src/server/src/data/sqlite.rs` and `src/server/src/data/search.rs` (`search` loses its `cursor` parameter and returns `Vec<SearchHit>`; `SearchPage` goes), `src/client/core/src/ws-client.ts` (`search`, `SearchPage`, `WsSearchOptions.cursor`), `src/client/core/src/wire.ts`, `src/client/core/src/index.ts`, `src/types/generated/`, `docs/site/protocol.md`
- Test: `src/server/src/data/sqlite/tests/search_and_worlds.rs`, `src/server/src/chat/tests.rs`, `src/server/src/chat/blind_settings_tests.rs`, `src/server/tests/chat_content.rs`, `src/server/src/ws/room/tests/mod.rs`, `src/server/src/ws/vfx/tests.rs`, `src/server/src/ws/protocol/protocol_tests.rs`, `src/client/core/src/ws-client.test.ts`, `src/client/core/src/ws-client-generations.test.ts`, `src/client/core/src/ws-client-typed-errors.test.ts`, `src/client/core/src/wire.test.ts`, `src/client/core/src/e2e/search.e2e.test.ts`, `src/client/core/src/e2e/name-privacy.e2e.test.ts`

- [ ] **Step 1: Re-check** that no file outside `src/client/core` calls `WsClient.search`, and that no module or example sends a `search` frame.
- [ ] **Step 2: Move the tests to the live search.** Where a client test calls `client.search(q, opts)`, use `subscribeSearch` and read the first `onUpdate` call. Add to `ws-client.test.ts`: the sent frame equals `{ type: "search", request_id, query: "dragon", limit: 5, doc_types: [] }`. Expected: FAIL, the frame has `subscribe`.
- [ ] **Step 3: Keep the visibility tests.** In `search_and_worlds.rs` the two paging tests become limit tests: `limit 2` returns two hits the player may read, even when hidden documents rank above them.
- [ ] **Step 4: Remove** the fields, parameter, type and method. Keep the loop inside the server's `search` that reads further rows until the limit is filled with readable documents.
- [ ] **Step 5: Docs.** `docs/site/protocol.md`: `search` opens a live search, `search_result` is its first answer, `search_update` the later ones, `unsubscribe` ends it. `docs/design/ARCHITECTURE.md`'s "Core.search API over FTS5" row says "live search over FTS5".
- [ ] **Step 6: Run** `cargo test --all`, `pnpm -r test` and `pnpm --filter @shadowcat/core test:e2e`. Expected: PASS.
- [ ] **Step 7: Commit** `refactor: remove the unused one-shot search`.

### Task 4: Keep the client's clock right

List item 12 (B1), and `calibrate` from item 36. Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync`. The wire does not change. The client gets its clock offset once, from the welcome, and that value includes the network delay. `time_ping` and `time_pong` exist and nobody sends the first.

**Files:**
- Modify: `src/client/core/src/ws-client.ts` (the `welcome`, `resync_end`, `ping` and `time_pong` cases), `src/server/src/ws/time.rs` (remove `calibrate`), `docs/site/protocol.md` (`time_ping` row)
- Test: `src/client/core/src/ws-client.test.ts`, `src/server/src/ws/time/time_tests.rs` (remove the `calibrate` test)

- [ ] **Step 1: Write the failing tests** with a fake `now`:
  - `asks for the time when the resync completes and on each server ping`: the sent frames contain `{ type: "time_ping", client_t0: <now> }` after each.
  - `takes half the round trip off the offset`: ping at 1000, pong with `server_t: 5050` arrives at 1100, so `client.serverNow()` at 1100 is `5100`.
  - `ignores a slow sample`: after a sample with a 100 ms round trip, one with 201 ms leaves the offset unchanged, and one with 200 ms changes it.
  - `accepts the first sample of a new connection whatever its delay`.

  Expected: FAIL, no `time_ping` is sent.
- [ ] **Step 2: Implement.** Send one ping each time `onResyncComplete` is raised, and one after each `pong` reply to a server `ping`. No timer. On `time_pong`: `rtt = now() - client_t0`, `offset = server_t - (client_t0 + now()) / 2`. Keep the best round trip of the connection; reset it when a connection opens; ignore a sample whose `rtt > 2 * best`. Fix tests that count sent frames.
- [ ] **Step 3: Remove** `ws::time::calibrate` and its test after checking nothing else calls it.
- [ ] **Step 4: Run** `pnpm --filter @shadowcat/core test` and `cargo test -p shadowcat time`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: keep the client clock aligned with the server`.

---

## Part B: server tasks

### Task 5: Remove unused server functions

List item 24 (C2, C3, J5). Skill: `shadowcat-codebase:shadowcat-codebase-documents-permissions`.

**Files:**
- Modify: `src/server/src/data/sqlite/membership.rs` (`set_role`, `user_exists`), `src/server/src/data/repository.rs` and `src/server/src/data/sqlite.rs` (`documents_by_source`), `src/server/src/dice/outcome.rs` and `src/server/src/dice/mod.rs` (`RollResult`), `docs/design/M2-data-foundation.md` (two mentions of `documents_by_source`)
- Test: `src/server/src/data/sqlite/tests/rows_and_validation.rs`, `.../search_and_worlds.rs`, `.../commands_and_intents.rs`, `src/server/src/http/tests.rs`, `src/server/tests/chat_audience.rs`, and the doubles in `src/server/src/ws/room/tests/mod.rs` and `src/server/src/ws/vfx/tests.rs`

- [ ] **Step 1: Re-check** the five names in `src`, `src/server/tests`, `src/server/test-support`, `docs/site`, `examples` and `src/types/generated`. `RollOutcome` and `compare_labels` stay.
- [ ] **Step 2: Point the tests at what production uses.** `set_role(world, user, role)` becomes `upsert_member(world, user, role)`, and the case that refuses to demote the last GM keeps its assertion; `user_exists(id)` becomes `user_by_id(id).await.unwrap().is_some()`. Remove the `documents_by_source` test. Run them. Expected: PASS before any removal.
- [ ] **Step 3: Remove** the functions, the type, their doc examples and their mentions in comments.
- [ ] **Step 4: Run** `cargo test --all` and `cargo clippy --all-targets -- -D warnings`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor: remove server functions nothing calls`.

### Task 6: Take test-only server code out of the product

List item 36 (D7, E4, I8, F3, `SceneEcs::entity_count`), the part that needs no ruling. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`, `shadowcat-codebase:shadowcat-codebase-formula`.

A test of this crate can use `#[cfg(test)]` items. A file in `src/server/tests`, the `test-support` crate and a doc example cannot. An item marked `#[cfg(test)]` therefore loses its doc example; `scene_world_extent` in `scene/mod.rs` is the pattern.

| Item | Action |
|---|---|
| `SceneEcs::system_defaults_doc`, `vision_modes_doc`, `gradation_doc` | `#[cfg(test)]` |
| `scene::lighting::cell_illumination` | `#[cfg(test)]`; comments that cite it name `cell_illumination_from` |
| `SceneEcs::entity_count` | `#[cfg(any(test, debug_assertions))]`, the gate of its one caller, the debug-only `identity` channel |
| `chat::plain_text_content` | `#[cfg(test)]` |
| `data::engine::validate_engine` | `#[cfg(test)]`; `tests/client_bounds_parity.rs` calls `normalize_engine_opt(..)` instead; comments that cite it name `normalize_engine_opt` |
| `formula::graph` and its re-export, and `MAX_GRAPH_VISITS` if only the graph uses it | `#[cfg(test)]`; the module doc of `formula` says the graph is compiled for the conformance tests only |
| `http::serve` | remove; the five test callers use `http::serve_with(source, state, fut, ConnLimits::for_config(&state.config))` |
| `TlsRuntime::admin_status` and `admin_status_at` | remove; tests call `admin_status_for(PeerScope::Lan, now)`, through a private `lan_status(rt)` helper in `tests/tls_policy.rs` |

Leave `with_challenges` alone: it belongs to automatic certificates, which the user keeps. The items in "Waiting for the user" also stay.

**Files:** Modify `src/server/src/scene/mod.rs`, `scene/lighting.rs`, `scene/visibility_compute.rs`, `chat/mod.rs`, `chat/sanitize.rs`, `data/engine/mod.rs`, `data/engine/token.rs`, `data/validation.rs`, `formula/mod.rs`, `formula/types.rs`, `http/mod.rs`, `http/tests.rs`, `tls/mod.rs`; `src/server/test-support/src/lib.rs` (comment); `src/client/core/src/scene-docs.ts` (comment citing `validate_engine`); `src/server/tests/{client_bounds_parity,graceful_shutdown,tls_listener,tls_http,tls_policy}.rs`; `src/types/generated/engine/ActorEngine.ts` (regenerated comment).

- [ ] **Step 1: Re-check** each item's callers outside test code. An item with a production caller is left alone and reported.
- [ ] **Step 2: Apply the table.** If another item becomes unused because of it, gate that too and list it in the report.
- [ ] **Step 3: Prove it.** Run `cargo build --release -p shadowcat`, `cargo test --all`, `cargo clippy --all-targets -- -D warnings`, `cargo clippy --all-targets -- -D missing-docs -D clippy::missing-docs-in-private-items` and `pnpm docs:check-rust-examples`. Expected: all pass, and the number of tests that run is unchanged except for the removed doc examples.
- [ ] **Step 4: Commit** `refactor: compile test-only server helpers for tests only`. The regenerated type file is part of it, so this task does not overlap Part A.

### Task 7: Log monitor failures and repeat the certificate warning

List item 13 (J2, J8). Skills: `shadowcat-codebase:shadowcat-codebase-tls`, `shadowcat-codebase:shadowcat-codebase-server-ops`.

**Files:**
- Modify: `src/server/src/audio_monitor/server.rs` (polling thread), `src/server/src/audio_monitor/mod.rs` (doc of `MonitorError::Backend`), `src/server/src/tls/mod.rs` (`maintenance_tick`), `docs/site/guides/hosting.md`
- Test: `src/server/src/audio_monitor/server/` (its existing test file), `src/server/tests/tls_policy.rs`. `src/server/tests/peer_slots_refusal_log.rs` shows how a test here reads log lines

**Interfaces (produced):** `fn poll_failure_to_log(previous: Option<&str>, result: &Result<Vec<SessionLevel>, MonitorError>) -> Option<String>` in `server.rs`: the text to log, or `None` when the poll worked or failed with the same text as last time.

- [ ] **Step 1: Write the failing tests.** `a_repeated_monitor_failure_is_logged_once`: first failure gives `Some(text)`, the same text again gives `None`, a success then the same failure gives `Some(text)`. `the_daily_check_warns_about_an_expiring_operator_certificate`: with a certificate inside the warning window, the daily tick warns again a day after start, and does not warn on ticks in between or for a certificate the server made itself. Expected: FAIL.
- [ ] **Step 2: Implement.** The polling thread logs with `tracing::warn!`, never at the 10 Hz poll rate. In the daily block of `maintenance_tick` call the existing `warn_if_expiring` for the installed primary when `primary_source == Some(TlsSource::Operator)`.
- [ ] **Step 3: Docs.** `MonitorError::Backend`: a failure at start is sent to the browser as the reason; a later one is logged. `hosting.md`: the certificate warning repeats daily in the log.
- [ ] **Step 4: Run** `cargo test -p shadowcat audio_monitor` and `cargo test -p shadowcat tls`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: log audio monitor failures and repeat the certificate expiry warning`.

### Task 8: Say when a roll ignored part of its notation, and document the notation

List items 18 (J4) and 13 (J3). Skills: `shadowcat-codebase:shadowcat-codebase-dice`, `shadowcat-codebase:shadowcat-codebase-chat`.

In total mode the parser accepts `e`, `rs`, `xs` and `xf` and drops them without a word. The roll must still work; the sender also gets a private system message.

**Files:**
- Modify: `src/server/src/dice/notation/parser.rs`, `src/server/src/dice/notation/mod.rs`, `src/server/src/chat/rolls.rs`, `src/server/src/chat/body.rs`, `src/server/src/chat/mod.rs`, `docs/site/.vitepress/config.mts`, `docs/site/modules/chat-composer.md` (link)
- Create: `docs/site/guides/dice-notation.md`
- Test: `src/server/src/dice/notation` tests, `src/server/tests/chat_rolls.rs`

**Interfaces (produced):**
- `pub fn ignored_in_total(input: &str, ctx: ParseContext) -> Result<Vec<&'static str>, ParseError>` in `dice::notation`: the dropped token names in the order `e`, `rs`, `xs`, `xf`; empty when the roll counts successes. `RollSpec` does not change, because it is stored in messages.
- The chat compose path returns the ignored names beside its content.

- [ ] **Step 1: Write the failing tests.**

```rust
assert_eq!(ignored_in_total("4d6e2rs3", total_ctx()).unwrap(), vec!["e", "rs"]);
assert!(ignored_in_total("4d6cs>=5e2", total_ctx()).unwrap().is_empty());
assert!(ignored_in_total("4d6kh3", total_ctx()).unwrap().is_empty());
```

  In `chat_rolls.rs`: `a_total_roll_with_ignored_tokens_also_sends_a_private_notice`. `/roll 4d6e2` gives the sender the roll and one `system` message that only the sender receives; a second player receives the roll alone. The same for an inline roll in a sentence. Two inline rolls in one message give one notice. Expected: FAIL.
- [ ] **Step 2: Implement.** After the message is published, publish a second message built with `build_system_error_notice` and `now + 1`, so it sorts after the roll. Text: "This roll adds up its dice, so these parts were ignored: {names}. They only count when a roll counts successes." A failure to publish the notice is logged and does not fail the send. Rolls without a typing sender (tables, initiative) send no notice.
- [ ] **Step 3: Correct the parser comments** that call the drop silent.
- [ ] **Step 4: Write the reference page.** One table row per form the grammar accepts, read from `parser.rs`: `NdS`, arithmetic and brackets, keep and drop (`kh kl dh dl`), reroll (`r ro`), explode (`!`, `!!`, `!p`), clamp (`mn mx`), success counting (`cs cf cse cso`), the target (`t`, which is a difficulty for the sum in total mode and a per-die target in success mode), the success-only extras (`e rs xs xf`), tiers (`tr`) and the functions. Each row has the form, the meaning in one sentence and an example. Say which forms need success counting. Link it in the Guides sidebar as "Dice notation" and from the chat composer page. Check each example with a `parse` test in the notation tests.
- [ ] **Step 5: Run** `cargo test -p shadowcat notation`, `cargo test --test chat_rolls`, `node scripts/check-notation-modifier-parity.mjs` and `pnpm build:all`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: tell the sender when a roll ignores part of its notation`.

---

## Part C: client tasks without new screen text

### Task 9: Draw the background picture of the level being viewed

List item 2 (E1). Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`. The levels editor saves a picture per level; the canvas reads only the scene's own picture.

**Files:**
- Modify: `src/client/render/src/scene-scope.ts`, `src/client/render/src/reconciler.ts`, `src/client/render/src/engine.ts` (construction of `SceneReconciler`, `reapplyViewedLevel`), `src/client/render/src/index.ts`, `src/modules/stage/src/Stage.svelte` (`emptyScene`, `dataset.background`), `docs/site/modules/scene-tools.md`
- Test: `src/client/render/src/reconciler.test.ts`, `src/modules/stage/src/Stage.test.ts`, `src/client/shell/e2e/levels.spec.ts`

**Interfaces (produced):** `viewedBackground(store: ReadableDocuments, sceneId: string, levelId: string | null): string | null` in `scene-scope.ts`: the level's `background` when it is set and not empty, else the scene's `engine.background`, else `null`. `SceneReconciler`'s constructor gains a last parameter `viewedLevel: () => string | null = () => null`.

- [ ] **Step 1: Write the failing tests.** In `reconciler.test.ts`, with a scene picture `"scene-bg"` and levels `low` (`"low-bg"`) and `high` (none): viewing `low` draws `"low-bg"`; viewing `high` draws `"scene-bg"`; going from `low` to a level of a scene with no picture at all clears the old one. In `Stage.test.ts`: a scene with only a level picture is not an empty scene. Expected: FAIL.
- [ ] **Step 2: Implement.** The reconciler, `emptyScene` and `dataset.background` all use `viewedBackground`. `reapplyViewedLevel()` calls `this.reconciler.reconcile()`. The scene's picture position and scale apply to level pictures too. The camera does not move on a floor change.
- [ ] **Step 3: Show it.** Extend `levels.spec.ts`: give two levels different pictures, switch floors, and expect the stage's `data-background` to follow.
- [ ] **Step 4: Docs, run, commit.** `scene-tools.md`: what a level picture does and when the scene picture is used. Run `pnpm --filter @shadowcat/render test`, `pnpm --filter @shadowcat/module-stage test` and the levels spec. Commit `feat: draw the background picture of the viewed level`.

### Task 10: Remove the empty tiles layer and a test-only render method

List items 28 (G6) and 36 (`toLightingForTest`, G5). Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/client/render/src/layers.ts`, `src/client/render/src/engine.ts` (`toLighting`, `toLightingForTest`)
- Create: `src/client/render/src/lighting-payload.ts`
- Test: `src/client/render/src/layers.test.ts`, `src/client/render/src/engine.test.ts`, new `src/client/render/src/lighting-payload.test.ts`

**Interfaces (produced):** `parseLightingPayload(payload: unknown, sceneId: string | null, levelId: string | null, grid: Grid): LightingInput | null`, not exported from the package index. If `toLighting` reads anything else from the engine, pass that value as a further parameter.

- [ ] **Step 1: Re-check** `"tiles"` in `src`, `examples` and `docs/site`, and whether any module gives a numeric layer `order` that depends on the indexes after it. If one does, change that number in this task so the layer stays between the same neighbours.
- [ ] **Step 2: Tiles.** Change `layers.test.ts` to expect the list without `"tiles"` (Expected: FAIL), then remove it from `CoreLayerId` and `CORE_LAYERS`. The tiles idea in `docs/TODO.md` stays.
- [ ] **Step 3: Lighting.** Move the body of `toLighting` into `parseLightingPayload` unchanged; the engine calls it. Move the payload cases of `engine.test.ts` that used `toLightingForTest` to the new test file with the same expected values. Remove `toLightingForTest`. `badgesForTest` stays: the stage uses it.
- [ ] **Step 4: Run** `pnpm --filter @shadowcat/render test` and `pnpm -r typecheck`. Commit `refactor: drop the empty tiles layer and a test-only render method`.

### Task 11: Stop the false module warning and define the tutorial hook

List items 15 (A4) and 14 (A3). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/core/src/topology.ts`, `examples/module-initiative-tracker/src/index.ts`, `docs/site/guides/creating-a-module.md` (if it shows the hook)
- Test: `src/client/core/src/topology.test.ts`, new `examples/module-initiative-tracker/src/index.test.ts`

- [ ] **Step 1: Write the failing tests.** `an empty server list warns about nothing`: `reconcileTopology([declaration], [], logger)` makes no `logger.warn` call. `the example defines the hook it emits`: call the module's `register` with a context that uses a real `HookBus`, emit a scene click the way the module does, and expect a listener on `example-initiative-tracker:scene-click` to run. Expected: FAIL.
- [ ] **Step 2: Implement.** Return early when `remote.length === 0`; the doc says an empty list means the server publishes none. Tests that used an empty list to mean "absent" get a list with one unrelated entry. The example calls `ctx.hooks.defineHook("example-initiative-tracker:scene-click", { version: "1.0.0", kind: "info" })` before it registers anything.
- [ ] **Step 3: Run** both packages' tests. Commit `fix: stop the false module list warning and define the example's hook`.

### Task 12: Document the document routes

List item 29 (I4). Skill: `shadowcat-codebase:shadowcat-codebase-documents-permissions`.

**Files:** Modify `docs/site/protocol.md`. Read `src/server/src/http/routes.rs` (the handlers of the routes below) and their tests in `src/server/src/http/tests.rs`.

- [ ] **Step 1: Write a section "Document routes over HTTP"** after the frame catalogs, read from the handlers: `GET` and `POST /api/worlds/{id}/documents`, and `GET`, `PATCH` and `DELETE /api/documents/{id}`. For each: who may call it, the query or body, the answer, and every status code the handler returns. State that a write makes the same `event` as an `intent` and passes the same checks, that answers are filtered for the caller like events, and that a screen should use `intent` because it predicts and rolls back.
- [ ] **Step 2: Verify.** For each status code in the text, name the handler line or test that returns it in the task report. Run `pnpm build:all`. Expected: PASS.
- [ ] **Step 3: Commit** `docs: describe the HTTP document routes`.

---

## Part D: client tasks that share `en.ts` or the core index (one at a time)

### Task 13: Remove unused client core code and manifest fields

List items 24 (A6, D8, part of I5), 31 (A7) and 36 (`systemModule`, `pickSheet`). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/core/src/manifest.ts` (`HookDecl`, `hooks`, `capabilities`), `src/client/core/src/index.ts` (`isHealthy`, exports), `src/client/core/src/assets.ts` (`onListingInvalidated`), `src/client/core/src/modules.ts` (`systemModule`), `src/client/core/src/sheets.ts` (`pickSheet`), `src/client/core/src/contributions.ts` and `src/modules/chat-card/src/MessageCard.svelte` (comments), `src/server/src/modules.rs` (comment), `examples/module-initiative-tracker/module.json`, `examples/system-minimal/module.json`, `docs/site/modules/sheet-fallback.md`, `docs/site/guides/creating-a-module.md`, `docs/site/guides/creating-a-system.md`
- Test: `manifest.test.ts`, `index.test.ts`, `assets.test.ts`, `modules.test.ts`, `sheets.test.ts` in `src/client/core/src`

- [ ] **Step 1: Re-check** every name in `src`, `examples`, `docs/site`, `src/client/shell/e2e` and `src/types/generated`. `HookKind` stays if the hook bus uses it. `SYSTEM_CONTRACT`, the manifest's `requirements`, and `collectRequirements` stay.
- [ ] **Step 2: Change the tests first.** The manifest test that lists `hooks` and `capabilities` expects them gone from the parsed result (Expected: FAIL). Unknown keys are dropped without an error, so an older `module.json` still loads. The `pickSheet` cases call `pickSheetContribution(registry, doc)?.component ?? null` with the same expected values. The `systemModule` cases go, because the activation tests already cover a single provider of a contract. The `isHealthy` and `onListingInvalidated` cases go.
- [ ] **Step 3: Remove** the code and correct the comments and docs that name it. Remove the two empty `"capabilities": []` lines.
- [ ] **Step 4: Run** `pnpm -r test`, `pnpm -r typecheck` and `pnpm docs:check-examples`. Commit `refactor: remove unused client core code and manifest fields`.

### Task 14: Remove unused interface code and labels

List items 24 (H2, H3, H4) and 36 (F4). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Trash: `src/client/shell/src/lib/reactiveStore.svelte.ts`
- Modify: `src/client/shell/src/lib/worldSession.svelte.ts` (the comment that cites `makeReactiveStore`), `src/client/ui-kit/src/performance.svelte.ts` and `src/client/ui-kit/src/index.ts` (`activePerformance`), `src/modules/asset-browser/src/folderOps.ts` and `src/modules/asset-browser/src/index.ts` (`folderSiblings`), `src/modules/chat/src/channels.ts` (the parse counter and its two functions), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/chat/src/ChatPanel.test.ts`, and the tests of `activePerformance` and `folderSiblings` if they exist

Labels to remove: `assetBrowser.removeTagChip`, `assetBrowser.title`, `combatTracker.moveUp`, `combatTracker.moveDown`, `gameSettings.scene.bounds`, `gameSettings.dice.channelOverride`.

- [ ] **Step 1: Re-check** each name and label, and labels built from parts (`t(` with a template string that could produce one).
- [ ] **Step 2: Keep the parse test without the counter.** In `ChatPanel.test.ts`, a `vi.mock` counts the calls of `parseMessageEngine` of `@shadowcat/core` made while `deriveVisibleDocs` runs, and calls the real ones. The unread counter in `unread.ts` parses too and is not counted. The assertions do not change: more than zero calls at mount, no further call after the edit. Run it. Expected: PASS before the counter goes. Then break the cache on purpose once, see the test fail, and restore the file.
- [ ] **Step 3: Remove** the rest. **Step 4: Run** `pnpm -r test` and `pnpm -r typecheck`. Commit `refactor: remove unused interface code and labels`.

### Task 15: Add the missing chat and movement switches

List items 3 (F7, C5, K3) and 17 (E2, C4). Skills: `shadowcat-codebase:shadowcat-codebase-chat`, `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/modules/game-settings/src/ChatSettings.svelte` (`TOGGLES`), `src/modules/game-settings/src/MovementSettings.svelte`, `src/modules/game-settings/src/worldSettingsTransfer.ts` (`CHAT_RESET_KEYS`, `PAGE_KEYS.movement`), `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/game-settings.md`, `docs/POST_WORK_FINDINGS.md` (the note that says the leniency switch is missing)
- Test: `ChatSettings.test.ts`, `MovementSettings.test.ts`, `worldSettingsTransfer.test.ts` in `src/modules/game-settings/src`

| Key | Label | Hint |
|---|---|---|
| `gameSettings.chat.markdown` | Markdown | Lets messages use Markdown, such as **bold** and lists. |
| `gameSettings.chat.html` | HTML | Lets messages use a safe set of HTML tags. |
| `gameSettings.chat.emails` | Email links | Turns email addresses into links. Needs Markdown or HTML. |
| `gameSettings.movement.partialCellLeniency` | Partial cells | Lets a token enter a cell that a wall covers only in part. |

Check each hint against what the server does (`ChatContentPolicy`; `partialCellLeniency` in the movement code) and correct the text if it differs. Put hints under the key pattern the page already uses.

- [ ] **Step 1: Write the failing tests.** Each chat switch writes `/engine/markdown`, `/engine/html` or `/engine/emails` with `true`. The leniency switch shows on when nothing is set, writes `/engine/scene/partialCellLeniency` with `false`, and its reset returns to the system value. Page reset and settings export include all four. Expected: FAIL.
- [ ] **Step 2: Implement** with the rows these pages already use. The server defaults do not change.
- [ ] **Step 3: Show it.** Turn Markdown on in the running app, send `**bold**` and see bold text.
- [ ] **Step 4: Docs, run** `pnpm --filter @shadowcat/module-game-settings test`, commit `feat: add the Markdown, HTML, email and partial cell switches`.

### Task 16: Create image, PDF and video notes

List item 4 (F5, K2). Skill: `shadowcat-codebase:shadowcat-codebase-tables-notes`.

**Files:**
- Modify: `src/modules/notes/src/NotesPanel.svelte` (`create()` and its form), `src/client/ui-kit/src/locales/en.ts`, `src/client/shell/e2e/note-media.spec.ts`, `docs/site/modules/notes.md`, `docs/site/modules/sheet-note.md`
- Test: `src/modules/notes/src/NotesPanel.test.ts`

**Interfaces (consumed):** `buildNoteDoc`'s `kind: NotePageKind` (text, or `{ kind: "image" | "pdf" | "video", asset_id }`); `ctx.pickAsset({ kind: "image" | "other" })` as `NoteSheet`'s `changeMedia` uses it.

- [ ] **Step 1: Write the failing tests.** Choosing "Image", typing a name and creating opens the asset picker and sends a `create` whose `engine.kind` is `{ kind: "image", asset_id: "a1" }`. Closing the picker without a choice creates nothing and keeps the typed name. "Text" creates at once, as now. Expected: FAIL.
- [ ] **Step 2: Implement.** A `Select` in the create form (label `notes.kind` "Kind"; options Text, Image, PDF, Video, reusing `notes.kind*` keys where they exist). Image asks for `"image"`; PDF and video ask for `"other"`. Refuse a picked file whose type does not match, with the message `NoteSheet` uses for that case.
- [ ] **Step 3: Extend `note-media.spec.ts`** with one note made through the form, and correct its comment that says only a seeded document can be one. Run it and `pnpm --filter @shadowcat/module-notes test`. Expected: PASS.
- [ ] **Step 4: Docs, commit** `feat: create image, PDF and video notes`.

### Task 17: Move, rename and delete combat groups

List item 5 (E8). Skill: `shadowcat-codebase:shadowcat-codebase-combat`.

**Files:**
- Modify: `src/client/core/src/combat.ts`, `src/modules/combat-tracker/src/combatMenu.ts`, `src/modules/combat-tracker/src/CombatantRow.svelte`, `src/modules/combat-tracker/src/CombatTrackerPanel.svelte`, `src/modules/combat-tracker/src/__fixtures__/fakeCombatApi.ts`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/combat-tracker.md`
- Test: `src/client/core/src/combat.test.ts`, `combatMenu.test.ts`, `CombatantRow.test.ts`, `CombatTrackerPanel.test.ts`

**Interfaces (produced, on `CombatApi`):**
- `renameGroup(groupId: string, name: string): void`, one update of `/engine/name`.
- `deleteGroup(groupId: string): void`, one intent: `/engine/group` to `null` on every member the store holds, then the `delete` of the group document.
- Consumed: `setGroup(combatantId, groupId | null)`, `groups(combatId)`.

- [ ] **Step 1: Write the failing tests** in `combat.test.ts`: `deleteGroup` with two members dispatches one intent of three operations, the delete last; `renameGroup` carries the stored name as `old`; both do nothing for an unknown id. Add to `src/server/src/ws/conn/tests/combat_intents.rs` `a_deleted_group_leaves_its_members_rollable`: after that intent, rolling for both former members gives each its own result. This also shows that the server accepts the deletion. Expected: FAIL for the client cases; if the server refuses the intent, stop and report its reason.
- [ ] **Step 2: Implement** the two methods.
- [ ] **Step 3: Row menu.** `combatMenuItems` gains `{ id: "group", labelKey: "combatTracker.group" }` when the user may edit the combatant and the combat has a group. It opens a `Select` under the row with "No group" and every group; choosing one calls `setGroup` and closes it. This is the move pattern of the note tree.
- [ ] **Step 4: Group list.** Above `AddCombatants` in the panel, for users who may edit the combat and only when a group exists: one line per group with its colour, its name in a text field that saves on Enter and on leaving the field (an empty name restores the old one), and a Delete button that asks first with `confirmDialog`. Text: "Delete group {name}? Its members stay in the combat."
- [ ] **Step 5: Component tests.** The menu entry is absent for a player who may not edit; choosing "No group" calls `setGroup(id, null)`; a declined confirmation deletes nothing; deleting the group of a hidden combatant leaves its permissions unchanged.
- [ ] **Step 6: Show it** in the running app, then docs, `pnpm -r test` and commit `feat: move, rename and delete combat groups`.

### Task 18: Choose the look of your 3D dice

List item 7 (G1, I2). Skill: `shadowcat-codebase:shadowcat-codebase-dice-3d`. The settings are stored and read per device, but no screen writes them, and `material` is never used.

**Files:**
- Create: `src/modules/dice-3d/src/DiceAppearance.svelte`, `src/modules/dice-3d/src/DiceAppearance.test.ts`
- Modify: `src/modules/dice-3d/src/index.ts` (contribution; add the settings section contract to `requires`), `src/modules/dice-3d/src/DiceOverlay.svelte`, `src/modules/dice-3d/src/DiceEngine.ts`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/dice-3d.md`
- Test: `DiceEngine.test.ts`, `DiceOverlay.test.ts`

**Interfaces (produced):** `DiceEngine.setAppearance(look: { color: string; labelColor: string; material: "plastic" | "metal" | "glass" }): void`. It is a constructor option too.

- [ ] **Step 1: Write the failing tests.** Choosing a colour calls through to `writeDice3DSettings` with that colour and keeps the others. "Use theme" clears it. `setAppearance` with `"metal"` gives the next die a material with `metalness` 1. A roll after a change uses the new look although the engine is still alive from an earlier roll. Expected: FAIL.
- [ ] **Step 2: Implement the section** in the existing "appearance" settings category: `<input type="color">` for Dice colour and Number colour, each with a "Use theme" button, and a `Select` for Material (Plastic, Metal, Glass). It is a device setting, for every user.
- [ ] **Step 3: Implement the look.** `DiceOverlay` calls `setAppearance` in `ensureEngine` for each roll. Values: plastic is the look in the code today; metal is metalness 1, roughness 0.35; glass is metalness 0, roughness 0.1, `transparent`, opacity 0.55. Numbers on a glass die stay readable. Meshes already on the table keep their look.
- [ ] **Step 4: Show it.** One screenshot per material in the running app, put in the campaign folder named in the dispatch, not in the repository.
- [ ] **Step 5: Docs, run** `pnpm --filter @shadowcat/module-dice-3d test`, commit `feat: choose the colour and material of your 3D dice`.

### Task 19: Change the volume of a playing sound, and say why the monitor is unavailable

List items 8 (G2, B9) and 13 (J1). Skill: `shadowcat-codebase:shadowcat-codebase-core`. Both are small changes in the audio modules.

**Files:**
- Modify: `src/modules/audio/src/AudioPanel.svelte`, `src/modules/ducking/src/osMonitor.ts` (`handleMessage`), `src/modules/ducking/src/DuckingSettings.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/audio.md`, `docs/site/modules/ducking.md`
- Test: `AudioPanel.test.ts`, `osMonitor.test.ts`, `DuckingSettings.test.ts`

**Interfaces (produced):** `OsMonitorSource.reason: string | null`, the `reason` of the last `hello` frame, cleared on reconnect. The status listener fires after it is set.

- [ ] **Step 1: Write the failing tests.** Moving the slider of track `t1` to half calls `playOp({ type: "set_gain", id: "t1", gain: sliderPositionToGain(0.5) })`. A player who is not the GM has no such slider. When another GM changes the gain, the slider follows. An unsupported `hello` with `reason: "needs PipeWire"` shows that text under the status line; a supported one shows none. Expected: FAIL.
- [ ] **Step 2: Implement.** A range input beside the seek slider (`data-testid="playing-gain"`, label `audio.trackGain` "Volume") with `gainToSliderPosition` and `sliderPositionToGain`, sending when the slider is released, as seek does. The monitor's reason is the server's own sentence and is shown as it is.
- [ ] **Step 3: Docs, run** both modules' tests, commit `feat: set the volume of a playing sound and show why the monitor is unavailable`.

### Task 20: Draw from a table privately

List item 9 (F6). Skill: `shadowcat-codebase:shadowcat-codebase-tables-notes`. The server and the client request already support it.

**Files:**
- Modify: `src/modules/sheet-table/src/TableSheet.svelte` (`draw()`, `.draw-controls`), `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/sheet-table.md`, `docs/site/modules/tables.md`
- Test: `src/modules/sheet-table/src/TableSheet.test.ts`, `src/client/shell/e2e/tables.spec.ts`

- [ ] **Step 1: Write the failing test.** Choosing "GM only" and drawing passes `audience` equal to the wire value for `gm_only` (the `WireAudience` shape in `wire.ts`); "Blind" passes `blind`; the default passes `public` or leaves it out. Expected: FAIL.
- [ ] **Step 2: Implement** a `Select` labelled "Audience" (`sheetTable.audience`) with Everyone, GM only and Blind. It is not stored. Quick draw in the list and table links in chat stay public.
- [ ] **Step 3: Extend `tables.spec.ts`:** a GM-only draw by one player does not appear in a second player's chat.
- [ ] **Step 4: Docs, run, commit** `feat: draw from a table for the GM only or blind`.

### Task 21: Make a linked copy from a template

List item 10 (K1). Skill: `shadowcat-codebase:shadowcat-codebase-templates`. A module can stamp a linked copy with `ctx.templates.stampInstance`, and token placement does. No screen offers it for an actor or item by itself.

**Files:**
- Modify: `src/client/ui-kit/src/TemplateControls.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/guides/creating-a-system.md` (the sentence that says no built-in screen stamps)
- Test: `src/client/ui-kit/src/TemplateControls.test.ts`

**Interfaces (consumed):** `ctx.templates.stampInstance(source, { worldId, ownerId, parentId, permissions })` returns an unsaved document; the caller dispatches `{ op: "create", doc }`.

- [ ] **Step 1: Write the failing tests.** On an actor sheet, "New copy" dispatches one `create` whose document has the sheet's document as its source, the same parent, the same permissions and the user as owner, then opens it. The button is absent for a `note`, for an embedded document, and for a user whose `ctx.canCreate("actor")` is false. Expected: FAIL.
- [ ] **Step 2: Implement** the button (`templates.action.copy` "New copy") for `actor` and `item` documents at the top level of the world. The bar is shown when any of its buttons is available. Open the copy with `ctx.openDocument` after the create is dispatched.
- [ ] **Step 3: Check the link** in the running app: change the original, open the copy, and see "Template changed".
- [ ] **Step 4: Docs, run** `pnpm --filter @shadowcat/ui-kit test`, commit `feat: make a linked copy from an actor or item sheet`.

### Task 22: Show shortcut conflicts and translate router messages

List items 11 (A2) and 33 (D6). Skills: `shadowcat-codebase:shadowcat-codebase-client-shell`, `shadowcat-codebase:shadowcat-codebase-portmap`.

**Files:**
- Modify: `src/modules/settings/src/KeybindingsSection.svelte`, `src/modules/settings/src/PortForwardSection.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/settings.md`
- Test: `KeybindingsSection.test.ts`, `PortForwardSection.test.ts`

- [ ] **Step 1: Write the failing tests.** Two shortcuts on the same key each show "Also used by {names}" with the other's name; changing one removes both lines; two shortcuts without a key show nothing. A port status with `reason: "no_gateway"` shows the translated text and not `detail`; an unknown reason shows `detail`; `mapped_not_public` and `unreachable_bind` show no second line, because the state line already says it. Expected: FAIL.
- [ ] **Step 2: Implement** the line from `allBindings()` (`settings.keybindings.conflict`). It informs and does not block: two shortcuts may share a key when each works in its own place. Add `settings.portForward.reason.<reason>`:

| Reason | Text |
|---|---|
| `no_gateway` | No router address was found. |
| `no_response` | The router did not answer. Port forwarding may be off in its settings. |
| `refused` | The router refused the request. |
| `untrusted_endpoint` | The router gave an address that is not its own, so it was not used. |
| `io_error` | The network failed while talking to the router. |
| `igd_error` | The router gave an answer that could not be read. |
| `not_listening` | The server is not ready yet. |

  Check the reason list again against `portmap/mapping.rs` and `portmap/runtime.rs`.
- [ ] **Step 3: Docs, run** `pnpm --filter @shadowcat/module-settings test`, commit `feat: show shortcut conflicts and translate router messages`.

### Task 23: Export and import a world

List item 6 (D2, I3). Skills: `shadowcat-codebase:shadowcat-codebase-server-ops`, `shadowcat-codebase:shadowcat-codebase-client-shell`. High risk: the file holds everything in the world, hidden notes included.

The server has `POST /api/worlds/{id}/export` (answers a tar file) and `POST /api/worlds/import` (multipart field `file`, at most 2 GiB, answers `{ world_id, skipped_members, skipped_fog }`). Both are for server admins only and stay so.

**Files:**
- Create: `src/client/core/src/world-bundle-rest.ts`, `src/client/core/src/world-bundle-rest.test.ts`, `src/modules/settings/src/WorldTransfer.svelte`, `src/modules/settings/src/WorldTransfer.test.ts`
- Modify: `src/client/core/src/index.ts`, `src/client/core/src/route-prefix-rest.test.ts`, `src/modules/settings/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/guides/hosting.md`, `docs/site/modules/settings.md`
- Test: those above, and a round trip in a new `src/client/shell/e2e/world-transfer.spec.ts`

**Interfaces (produced):**
- `interface ImportSummary { world_id: string; skipped_members: number; skipped_fog: number }`, the shape of the Rust struct `ImportSummary`.
- `exportWorld(worldId: string): Promise<Blob>` and `importWorld(file: File): Promise<ImportSummary>`. Both throw an `Error` with `restError`'s text.

- [ ] **Step 1: Write the failing REST tests**: method, path through `apiPath`, the field name `file`, and that a 413 rejects with the server's text. Expected: FAIL.
- [ ] **Step 2: Implement the helpers** after `backup-rest.ts`.
- [ ] **Step 3: Write the failing component tests.** A non-admin sees nothing. Export saves `world-<id>.tar` through a temporary link and releases the object URL. A failed export shows the message and the page stays. Import is disabled while one runs; success shows "World imported." and the skipped counts when they are not zero; failure shows the server's text, and the same file can be chosen again. Expected: FAIL.
- [ ] **Step 4: Implement `WorldTransfer.svelte`**, added like `BackupManager` with `serverAdminOnly: true, category: "server"`. Two actions: "Export" for the world that is open, and "Import" with a file field. Text beside Export: "The file holds everything in this world, including hidden notes and secrets. Keep it safe." Announce results through `LiveRegion`.
- [ ] **Step 5: Show it.** The e2e test exports a world with one named actor, deletes that world, imports the file, opens the world and finds the actor. The world must be deleted first: an imported world keeps its id, so the server refuses a file whose world is still there. A component test covers that refusal, and the docs say it.
- [ ] **Step 6: Docs.** `hosting.md` names the screen beside the command it shows now. Run `pnpm -r test` and the new spec. Commit `feat: export and import a world from the settings`.

### Task 24: Change roles, add and remove members, reset a password

List item 16. Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync` (accounts and worlds). High risk: permissions and sessions.

Server routes that exist and do not change: `POST /api/worlds/{id}/members` with `{ user, role }` (GM; sets or adds; refuses to demote the last GM), `DELETE /api/worlds/{id}/members/{user}` (GM; refuses the last GM), `POST /api/users/{id}/password` with `{ password }` (server admin; signs the account out everywhere).

**Files:**
- Modify: `src/client/core/src/user-rest.ts`, `src/client/core/src/index.ts`, `src/modules/settings/src/InviteManager.svelte`, `src/modules/settings/src/UserManager.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/modules/settings.md`, `docs/site/guides/hosting.md`
- Test: `user-rest.test.ts`, `route-prefix-rest.test.ts`, `InviteManager.test.ts`, `UserManager.test.ts`

**Interfaces (produced):** `setWorldMemberRole(world: string, user: string, role: "player" | "spectator" | "gm"): Promise<void>`, `removeWorldMember(world: string, user: string): Promise<void>`, `resetUserPassword(user: string, password: string): Promise<void>`.

- [ ] **Step 1: Write the failing REST tests** for method, path, body, 204, and a refusal that carries the server's text. Implement the three helpers.
- [ ] **Step 2: Write the failing screen tests.**
  - Members list: changing a role sends it and reads the list again. When the server refuses, the message shows and the role field returns to the true role.
  - "Remove" asks first ("Remove {name} from this world?"), and a refused removal leaves the row.
  - "Add member" shows only when `serverRole === "admin"`: a `Select` of accounts that are not members, from `listUsers()`, with a role. A GM who is not an admin does not see it and no `listUsers` request is made.
  - "Reset password" on an account row opens one `PasswordField` and Save. The button is absent on your own row. A refused password shows the server's rule text and keeps the field. After success the field is empty and "Password changed. {name} must sign in again." shows.

  Expected: FAIL.
- [ ] **Step 3: Implement.** A GM who is not an admin keeps adding people by invite code, because the server does not tell a GM which names exist. Change the comment at the top of `InviteManager.svelte` to say who may add directly and why. Never log, store or announce a password.
- [ ] **Step 4: Show it** with two accounts: demote a player to spectator, remove them, add them back as the admin, reset their password and sign in with it.
- [ ] **Step 5: Docs, run** `pnpm -r test`, commit `feat: manage world members and reset passwords`.

### Task 25: Tell players when the GM resets explored fog

List item 34 (B2, client half). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/shell/src/lib/worldSession.svelte.ts` (handlers), `src/client/shell/src/App.svelte`, `src/client/ui-kit/src/locales/en.ts`, `docs/site/protocol.md` (`explored_fog_reset` row, if it says clients ignore it)
- Test: `src/client/shell/src/lib/worldSession.test.ts`

**Interfaces:** consumes `WsClientHandlers.onExploredFogReset(msg: { scene, user, level })`; produces `WorldSessionOpts.onExploredFogReset?(): void`.

- [ ] **Step 1: Write the failing test.** The callback fires for a player when `user` is null or their own id and the scene is in their store. It does not fire for a GM, for another user's id, or for a scene the player cannot read. Expected: FAIL.
- [ ] **Step 2: Implement** the handler; `App.svelte` pushes an information notice: "The GM reset the explored map." (`session.fogReset`).
- [ ] **Step 3: Run** `pnpm --filter @shadowcat/shell test`, commit `feat: tell players when explored fog is reset`.

### Task 28: Send offline edits first, and miss nothing while a world loads

The user's answers 7 and 8. Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync`. High risk: ordering of a user's edits.

Two faults. (a) Between the socket opening and the end of the resync, `dispatchIntent` in `worldSession.svelte.ts` sends a new edit at once while older edits still wait in `#offlineQueue`. The server then saves the older edit and refuses the newer one. (b) The server's `world_snapshot` handler reads the documents first and the sequence number last, so a change saved between the two is missing from the documents but counted as included.

- [ ] **Step 1: Write the failing tests.** In `worldSession.test.ts`: an offline edit of a field, then a reconnect, then another edit of the same field before the resync ends; the server receives them in the order they were made. For the server: a snapshot's `seq` is never newer than its documents; if no existing test seam can stop between the two reads, prove the order by reading and say so in the report instead of adding a seam.
- [ ] **Step 2: Implement.** A new edit joins the offline queue while that queue is not empty or the resync is not finished, and the queue is sent in order afterwards. The snapshot reads the sequence number before the documents; an event that is in both is applied again with the same values.
- [ ] **Step 3: Reload loop.** In `#reloadWorldState`, a new gap that arrives during a load that then fails gets its own pass, as the method's doc says; a failed load alone does not repeat the loop. Correct any comment these changes make false.
- [ ] **Step 4: Run** the shell and core tests and `cargo test -p shadowcat snapshot`. Commit `fix: keep the order of edits made around a reconnect`.

### Task 29: Round in dice rolls, and say when a success roll ignores arithmetic

The user's answers 9 and 10. Skills: `shadowcat-codebase:shadowcat-codebase-dice`, `shadowcat-codebase:shadowcat-codebase-chat`.

Today `/` drops the remainder before `ceil`, `floor` or `round` sees the value, so these three do nothing. Rolls that count successes ignore arithmetic and functions without a word.

- [ ] **Step 1: Re-check** every place that evaluates a roll or a recalculation and every client copy of the same arithmetic. All must agree after the change. Roll results already stored in messages do not change; if a later recalculation of an old message would now give another total, report it.
- [ ] **Step 2: Write the failing tests.** `ceil(7/2)` is 4, `floor(7/2)` is 3, `round(7/2)` is 4, `floor(-7/2)` is -4, `ceil(1d1/2)+1` is 2, and `7/2` alone stays 3. `5d10cs>=7+3` gives the sender the roll and one private notice that names the ignored part; `5d10cs>=7` gives none.
- [ ] **Step 3: Implement.** Inside `floor`, `ceil` and `round` division keeps its fraction, held exactly and not as a floating-point number; the function then rounds it. `round` takes halves away from zero. Division outside them still drops the remainder. The notice of `ignored_in_total` is extended to success rolls with its own sentence: "This roll counts successes, so these parts were ignored: {names}."
- [ ] **Step 4: Docs.** Correct `docs/site/guides/dice-notation.md` and its test. The `tr` row also says that low wins turns the margin round.
- [ ] **Step 5: Run** `cargo test -p shadowcat dice`, `cargo test -p shadowcat notation`, `cargo test --test chat_rolls`. Commit `feat: round inside ceil, floor and round, and name what a success roll ignores`.

### Task 30: Apply a session pause to the HTTP document routes

The user's answer 11. Skill: `shadowcat-codebase:shadowcat-codebase-realtime-sync`. Security-sensitive: the review uses the `-opus` twins.

- [ ] **Step 1: Write the failing test.** While a session is paused, a player's HTTP write that moves a token or touches a combat document is refused with a 409 and a text that says the session is paused; the GM's goes through; a player's write that a pause allows over the socket also goes through here.
- [ ] **Step 2: Implement** in `write_ops`, with the same rule as the socket. Split `session_pause::intent_refusal` so both callers read one decision; do not copy it.
- [ ] **Step 3: Docs.** `docs/site/protocol.md` says the pause applies to these routes too, with the status code.
- [ ] **Step 4: Run** the session pause and HTTP tests. Commit `fix: apply a session pause to the HTTP document routes`.

### Task 31: Leftovers found in review

- [ ] `engine.test.ts`: a test that the lighting the backend receives follows the viewed level; it fails if the engine passes `null` for the level.
- [ ] `resync_hot_then_cold_tiers` asserts `resyncs_hot` and `resyncs_cold`, so it tells the two tiers apart again.
- [ ] `search_and_worlds.rs` and `ws-client.ts`: comments that still mention paging, a cursor, or `search` as a one-shot request.
- [ ] `time_pong` in `ws-client.ts`: a sample with a round trip of 20 ms or less is always accepted. The rule "ignore more than twice the best" otherwise ignores nearly every sample once the best is 0 or 1 ms, as on a local network. One test: best 0 ms, then a 5 ms sample changes the offset.
- [ ] `docs/design/ARCHITECTURE.md`: the clock offset now has a consumer and is refreshed; ingress uses `normalize_engine_opt` and `validate_engine_tree`, not `validate_engine`.
- [ ] `tls/listener.rs`: a comment cites `http::serve`; it is `http::serve_with`. `hosting.md`: one over-long line in the certificate paragraph.
- [ ] Run the tests of the packages touched. Commit `test: restore two checks and correct stale comments`.

### Task 26: Move the config document builders to test code

List item 32 (B6). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`. Runs after Tasks 9 to 25, because it edits test files that they also edit.

The server makes each of these documents itself and allows one per world, so a module has no use for the builders.

**Files:**
- Create: `src/client/core/src/__fixtures__/index.ts`, `src/client/core/src/__fixtures__/config-docs.ts`
- Modify: `src/client/core/package.json`, `src/client/core/src/index.ts`, `src/client/core/src/scene-docs.ts`, `src/client/core/src/chat-docs.ts`, `src/client/shell/e2e-support/ux-walk/seed-world.ts`, and the tests that import a builder (about 55, found by search in `src/client` and `src/modules`)

**Interfaces (produced):** entry `@shadowcat/core/test` exporting these eleven with the same signatures: `buildWorldSettingsDoc`, `buildFactionRegistryDoc`, `buildConditionRegistryDoc`, `buildLightGradationDoc`, `buildVisionModesDoc`, `buildResourceRegistryDoc`, `buildCombatHistoryDoc`, `buildSystemDefaultsDoc`, `buildChannelRegistryDoc`, `buildDiceSettingsDoc`, `buildChatSettingsDoc`. `buildEffectDoc` stays exported for the later work on effects.

- [ ] **Step 1: Re-check** that no file outside tests, `__fixtures__` and `e2e-support` uses them, and that no import reaches into `@shadowcat/core/` by a deep path.
- [ ] **Step 2: Add the entry.** `package.json` keeps `main` and gains `"exports": { ".": "./src/index.ts", "./test": "./src/__fixtures__/index.ts" }`, the form `@shadowcat/ui-kit` has. Run `pnpm -r typecheck` and `pnpm build:all`. Expected: PASS.
- [ ] **Step 3: Move** the eleven functions. Their doc examples name the function directly without an import line, as `firstChannel`'s example does, because the example checker maps only a package's main entry.
- [ ] **Step 4: Change the imports.** Core's own tests import `./__fixtures__`; every other package imports `@shadowcat/core/test`. No assertion changes.
- [ ] **Step 5: Run** `pnpm -r test`, `pnpm -r typecheck`, `pnpm lint`, `pnpm lint:docs`, `pnpm docs:check-examples` and `pnpm build:all`. The number of tests is the same as before. Search the built client under `dist/` for `buildChatSettingsDoc`: no hit. Commit `refactor: move config document builders to test code`.

---

### Task 32: Run the timing tests apart, when the PC is idle

The user's request. After every fix has landed (26 included), before the one full run in Task 27. Server tests only.

- Bucket, named timed_: every server test whose result depends on real elapsed time. That is (a) tests that measure or compare real time and (b), by the user's decision, tests that give up after a real-clock deadline (a timeout of about 5 seconds and the like), also when the deadline sits in a shared helper. Tests on tokio's paused clock stay out. Seed lists: the Instant/elapsed and timeout( survey of src/server; confirm each by reading.
- A new test that uses a real-clock deadline without the mark must not slip through unnoticed: propose the simplest check, do not build a tool without saying so.
- Everything else runs first, doc examples included, with test threads from cpuBudget() and no cap of 4. Check what .cargo/config.toml sets, since it also caps hand runs.
- The bucket runs last and alone. It starts once the PC is at least 80% idle for 10 seconds. After 10 minutes without that it stops, says the tests did not run, and the push gate stays red. The bucket can be rerun by itself. CI: same split, no wait.
- The gates that already run named timing tests (asset_open_handle, the egress_stall line, h2_send_buf_gate) join the bucket's place in the order; no test runs twice.
- Every test is in exactly one of the two runs: prove it with --list counts against the whole.
- Run the wide group several times; a test that fails only when crowded is fixed or marked.
- gates.toml and ci.yml must agree (pnpm lint:gate-manifest). The project CLAUDE.md gate table names cargo test --all: update it.

### Task 33: Default and current volume, a player's own volume and mute, and a recently played menu

The user's design, users-words.md items 11, 12 and 13 (approved). Skills: `shadowcat-codebase:shadowcat-codebase-core`, the audio parts of `shadowcat-codebase:shadowcat-codebase-realtime-sync`. Builds on Task 19 (lane b, commit 95ebb3f6).

Wanted results:
1. **GM, per playing sound, two sliders.** "Default" saves the volume to the playlist track the sound came from (`PlaylistTrack.gain`, the same field the playlist sheet edits) and the playing sound follows at once. "Now" changes this playback only (`set_gain`, the slider Task 19 added). A sound with no playlist (a direct play) shows no Default slider.
2. **Every user, per sound: own volume and mute.** A user's own volume replaces the GM's volume for that user only; later GM changes do not move it. A reset puts the user back on the GM's volume. A mute silences the sound for that user without changing its volume; the speaker icon beside the slider toggles it, as the channel rows already do (`channel-mute-*`). Both are kept per sound (asset) on this device, with the other device audio settings, and apply whenever that sound plays again. Channel volume, channel mute and master still multiply on top. The GM's own volume and mute are local too and do not change what players hear.
3. **Recently played menu, every user.** The last sounds this device played, newest first, no duplicates: playlist tracks and short effects (`playOneShot` from a VFX or dice). Not listed: token and place sounds, and previews from the asset browser or the playlist sheet. Each entry has the own-volume slider with its mute and reset, and Replay, which plays it on this device only. Size is a user setting from 0 to 10, default 5, in the audio settings; at 0 the menu is not shown.
4. Short effects have no GM default; they play at full volume times the effects channel, as today, and a user's own volume and mute apply to them.

Constraints: the channel rows keep working as now. Plain HTTP LAN rule applies. New text goes in en.ts, short labels.

### Task 34: Even loudness, account-wide channel volumes, and a starting volume per channel

The user's design, users-words.md items 14, 15 and 16. Skills: `shadowcat-codebase:shadowcat-codebase-assets` (the audio pipeline), `shadowcat-codebase:shadowcat-codebase-realtime-sync` (account settings), `shadowcat-codebase:shadowcat-codebase-core`. Needs the server build.

Wanted results:
1. **Even loudness.** On import, each sound's loudness is measured once by EBU R128 (integrated loudness) and a correction is stored with the asset; the audio file is not changed. Every sound plays with its correction applied before any slider, so sounds of different source loudness play at the same loudness. Sounds already uploaded are measured by the existing background audio upgrade pass. A sound that cannot be measured (silence, too short) plays with no correction. The correction must not make a quiet sound clip: cap the boost so the sound's peak stays under full scale. Cite the standard in the code.
2. **Channel volumes follow the account.** A user's channel volumes and mutes (master, music, ambience, effects, interface) are stored with the user's account on the server and apply on any device they sign in from. A user who has never set them starts at 50% on each channel. A value already saved on the device is taken over into the account once.
3. **A starting volume per channel.** The GM sets, per channel, the volume a newly added playlist track starts at (percent, default 100%). After a track is added, its own default is what counts; changing the starting volume later does not change existing tracks.
4. All volumes are shown in percent.

Constraints: the owner's choices above are fixed. The target loudness, the boost cap and where the per-channel starting volumes live are the builder's choices; state each in the report with the reason. Plain HTTP LAN rule applies. No new dependency without asking: say what is needed for the measurement and stop if a crate is required.

### Task 27: Check the whole, then update the records

**Files:** `docs/PLAN.md`, `docs/HISTORY.md`, `docs/TODO.md`, `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md`, `docs/POST_WORK_FINDINGS.md`; the skill checkout `~/.claude/skills/shadowcat-codebase/` (a separate repository).

- [ ] **Step 1: Run** `pnpm gate:push` and the e2e specs named in Tasks 9, 16, 20 and 23, plus `stage.spec.ts`, `combat-tracker.spec.ts`, `dice-3d.spec.ts` and `settings-layout.spec.ts`. Expected: PASS. Port 31999 must be free first; an old server there answers with old code.
- [ ] **Step 2: Update the skills** that name anything changed: realtime-sync (intent id on events, search, clock), scene-rendering (level picture, layers), combat (groups), chat and dice (notice), client-shell (manifest, members, fog notice), templates, tables-notes, dice-3d, server-ops (transfer), tls, portmap, formula. Run `node scripts/check-skill-symbol-refs-cli.mjs`. Expected: 0 broken. `shadowcat-codebase:shadowcat-spec-reviewer` checks the skill diff. Commit and push in that repository.
- [ ] **Step 3: Update the tracking files.** Each item still waiting for the user is one line in `docs/TODO.md`.
- [ ] **Step 4: Run** `graphify update .` and commit `docs: record the audit fixes`. Do not push this repository; the dispatcher decides when.

---

## Answered by the user: keep all four

The user answered yes to keeping each of these (option A). Nothing here is built.

1. **Server code that only tests use, but that cannot be hidden from the product.** Some tests run the server from the outside, the way a real program would, so the code they call must be in the product. It does no harm there: no player or module can reach it. The pieces: an "off" version of HTTPS and one of port forwarding, a way to read a certificate, a setting for a very small message buffer (two functions), and a counter of open connections.
   - A. Keep them, with your sign-off.
   - B. Add a special build switch that includes them only for tests. This adds a second way to build the server.
   - **Recommended: A.**
   - Names: `TlsRuntime::disabled`, `PortMapRuntime::disabled`, `LoadedCert::certified_key`, `RoomRegistry::with_capacity`, `WsState::with_broadcast_capacity`, `SniffListener::in_flight`.
2. **Client code that only tests use, but that cannot move out without a cost.** A pretend drawing surface that about ten documentation examples also use; three read-only windows into the panel layout; and one "save now" function that needs private data of its file.
   - A. Keep them, with your sign-off.
   - B. Rewrite the tests and examples to do without them. This is a large change to about 100 test lines and makes the panel tests weaker, because they could no longer see the layout inside.
   - **Recommended: A.**
   - Names: `MockBackend`, `DockviewEngine.debugApi`, `debugPoppedOutGroupPanels`, `debugPoppedOutOriginGroups`, `flushSessionState`.
3. **Asking for the version of a service.** A module that offers a service to other modules must state its version. A function to read that version exists, and no module uses it yet.
   - A. Keep it, so the stated version has a use for module authors.
   - B. Remove it, and the version with it. Every module that offers a service would have to change.
   - **Recommended: A.** Name: `ServiceRegistry.versionOf`.
4. **The list of permissions that modules ask for.** A function collects these on the client, and only tests call it. Item 19, the permissions screens, gets its own design and may need it.
   - A. Leave it until that design.
   - B. Remove it now and write it again if needed.
   - **Recommended: A.** Name: `ModuleRegistry.collectRequirements`.

## Lanes

The plan runs one task at a time, so this table is only needed if the method changes. Shared resources: **gen** = `ws/protocol.rs` and `src/types/generated`; **en** = `src/client/ui-kit/src/locales/en.ts`; **idx** = `src/client/core/src/index.ts`; **cargo** = the server build; **e2e** = port 31999. Every commit runs the full commit gate, so two lanes need two worktrees.

- **Lane A:** 1, 2, 3, 4, then 5, 6, 7, 8. Server files.
- **Lane C:** 9, 10, 11, 12. Starts after Task 4.
- **Lane D:** 13 to 25 in order. Starts after Task 4.
- **Close:** 26, then 27, after every lane has landed.

Tasks 1, 2 and 3 touch `ws/protocol.rs` or the generated types and run alone, with no other lane open. Task 6 regenerates one comment in a generated type.

| Task | Writes | Shared resources | Waits on | Review group | Review timing | Risky |
|---|---|---|---|---|---|---|
| 1 | snapshot, sqlite, repository, room, conn, protocol; optimistic, ws-client, worldSession, App | gen, en, cargo | none | G1 | on landing | yes |
| 2 | protocol, room, conn, wire, types | gen, cargo | 1 | G2 | on landing | no |
| 3 | protocol, conn, repository, sqlite, search, ws-client, wire | gen, idx, cargo, e2e | 2 | G2 | on landing | no |
| 4 | ws-client, ws/time | cargo | 3 | G2 | on landing | no |
| 5 | membership, repository, sqlite, dice/outcome | cargo | 4 | G3 | phase end | no |
| 6 | scene, chat/mod, data/engine, formula, http/mod, tls/mod | gen (comment), cargo | 5 | G3 | phase end | no |
| 7 | audio_monitor, tls/mod, hosting.md | cargo | 6 | G3 | phase end | no |
| 8 | dice/notation, chat, docs guide and sidebar | cargo | 7 | G3 | on landing | no |
| 9 | render scene-scope, reconciler, engine; Stage | e2e | 4 | G4 | phase end | no |
| 10 | render layers, engine, lighting-payload | none | 9 | G4 | phase end | no |
| 11 | topology, example module | none | 10 | G4 | phase end | no |
| 12 | protocol.md | none | 11 | G4 | phase end | no |
| 13 | manifest, index, assets, modules, sheets | idx | 4, 11 | G5 | phase end | no |
| 14 | shell, ui-kit, asset-browser, chat channels | en | 13 | G5 | phase end | no |
| 15 | game-settings | en | 14 | G6 | phase end | no |
| 16 | notes | en, e2e | 15 | G6 | phase end | no |
| 17 | core combat, combat-tracker, conn combat tests | en, cargo | 16, 8 | G6 | on landing | no |
| 18 | dice-3d | en | 17 | G6 | phase end | no |
| 19 | audio, ducking | en | 18 | G6 | phase end | no |
| 20 | sheet-table | en, e2e | 19 | G6 | phase end | no |
| 21 | TemplateControls | en | 20 | G6 | phase end | no |
| 22 | settings (shortcuts, port) | en | 21 | G7 | phase end | no |
| 23 | world-bundle-rest, settings, hosting.md | en, idx, e2e | 22, 7 | G7 | on landing | yes |
| 24 | user-rest, settings, hosting.md | en, idx | 23 | G7 | on landing | yes |
| 25 | worldSession, App, protocol.md | en | 24, 12 | G7 | phase end | no |
| 26 | core builders, about 55 tests, seed-world | idx | 10, 25 | G8 | on landing | no |
| 27 | tracking files, skills | cargo, e2e | all | G8 | on landing | no |

| Stop | Where | Kind |
|---|---|---|
| A "nobody uses this" claim is false | Tasks 2, 3, 5, 6, 10, 13, 14, 26 | stops this lane |
| The server refuses the group deletion intent | Task 17, Step 1 | stops this lane |
| The generated types change in a task not marked gen | any | stops everything |
| Task 1's reviews disagree on lost or repeated edits | Task 1 | stops everything |

## Buddy-check directives

Proposed by the planner; the owner has not approved a buddy check for this run. These tasks get the `-opus` twins of the project's spec and code reviewers instead, each with the focus below. A buddy check of them can still be asked for before merge.

- **Task 1 (intent ids): data loss.** A wrong match can drop a user's edit or show one that was never saved. Look at: two tabs, a reject after a reconnect, offline changes, replayed events, a change sent before the welcome, and that the id reaches no other user.
- **Task 23 (world export and import): security.** The file is not filtered for anyone. Look at: only a server admin sees the screen or gets an answer, nothing of the file is logged or kept, and a failed import leaves no half-made world.
- **Task 24 (members and passwords): permissions and sessions.** Look at: the last GM, a GM who is not an admin, whether the screen reveals account names to a GM, the sign-out after a reset, and that a password never appears in a log, a notice or an address.

## Decisions made while planning

- **Nothing was dropped.** Every item in scope was checked in the code and is real.
- Task 1 also undoes changes that were lost with a connection. The old matching hid that case by accident; matching by id would leave such a change on screen for ever.
- Task 8 gives the notice for chat rolls only. Table draws and initiative have no typed message to answer.
- Task 9 leaves the camera where it is on a floor change, and level pictures use the scene's position and scale.
- Task 18 applies a new look from the next roll, not to dice already on the table.
- Task 20 keeps quick draws and chat links public.
- Task 21 offers "New copy" on actor and item sheets only.
- Task 24 lets a server admin add an account directly. A GM who is not an admin keeps using invites, because the server hides which names exist.
- Task 7 logs a failed poll. It does not change how Windows handles one failing session, because the accepted item asks for a message.
