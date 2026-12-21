# Phase 3: handlers, keys, the agent door and the first tool tests

Shared types are in the index file's "Interfaces used by more than one task". The two screens of the design (keys, agent sessions) come in Phase 6 as the design says. Until then a key is made with the route from Task 8.

### Task 4: Split room.rs

`src/server/src/ws/room.rs` has 4875 lines and the gate fails past 5000. Later tasks add to it, so it is split first. This is a move only.

**Files:**
- Modify: `src/server/src/ws/room.rs`
- Create: `src/server/src/ws/room/movement.rs` (`execute_move`, `toggle_door` and the helpers only they use), `src/server/src/ws/room/triggers.rs` (`fire_region_triggers`, `apply_region_trigger_effects`, `fire_placement_triggers`, `fire_attached_region_triggers`, `fire_turn_round_triggers`), `src/server/src/ws/room/registry.rs` (`RoomRegistry`)

**Interfaces:**
- Produces: the same names at the same paths, through `pub use registry::RoomRegistry;` and `impl Room` blocks in the new files.

- [ ] **Step 1:** Move the three groups with their doc comments. A private field or helper that a new file needs becomes `pub(super)` at most.
- [ ] **Step 2: Verify.** `cargo test -p shadowcat ws::room` and `cargo test -p shadowcat --test ws_convergence --test session_pause_ws` pass with no test edited. `pnpm lint:file-size` passes and `room.rs` is under 3500 lines.
- [ ] **Step 3: Commit** with subject `refactor: the room's movement, trigger and registry code live in their own files`.

### Task 5: Pin the messages no test sends through the socket

Five kinds have tests of their handler function but none that sends the message over a real connection: `play_vfx`, `edit_message`, `delete_message`, `present_note`, `pathfind`. Tasks 6 and 7 move the code between the socket and those handlers, so each gets a test first.

**Files:**
- Create: `src/server/tests/ws_message_pins.rs` (uses `Harness` from `src/server/test-support/src/lib.rs`)

- [ ] **Step 1: Write one test per kind.** Each connects the GM and one player, sends the raw JSON frame as the GM, and asserts what the player's connection receives:
  - `play_vfx_reaches_the_other_connection`: the frame `{"type":"vfx"}` has the sent `scene`, `asset`, `x`, `y`.
  - `edit_message_replaces_the_text`: the `event` updates the message document, and its stored source equals the new text.
  - `delete_message_marks_it_deleted`: the stored message has its deleted marker set and no content.
  - `present_note_reaches_a_reader`: `{"type":"present_note"}` with the note's id; and for a note nobody may read, the GM gets the error frame and the player gets nothing.
  - `pathfind_answers_the_asker_only`: the GM gets `path_result` with the sent `request_id`; the player gets no frame before the next ping it is sent.
- [ ] **Step 2: Verify.** `cargo test -p shadowcat --test ws_message_pins` passes on the current code. Comment out one arm of `handle_socket` at a time and see its test fail, then restore it.
- [ ] **Step 3: Commit** with subject `test: five message kinds are pinned over a real connection`.

### Task 6: Pull out the relay and read handlers

**Files:**
- Create: `src/server/src/ws/handlers/mod.rs`, `relay.rs` (ping, emote, ruler, vfx, present note, fog reset, audio transport), `query.rs` (search, pathfind)
- Modify: `src/server/src/ws/conn.rs`, `src/server/src/ws/mod.rs`, `src/server/src/commands/list.rs` (name the handler in each entry)

**Interfaces:**
- Produces: in `commands`: `CallCtx<'a>`, `Outcome`, `Refusal` (index file); each handler is `pub(crate) async fn <kind>(call: &CallCtx<'_>, input: <Kind>Input) -> Outcome`.
- Produces: `pub(crate) async fn run_search(call: &CallCtx<'_>, input: &SearchInput) -> Outcome`, called by the `search` handler and by the egress task when it starts a live search. The live subscription stays in the egress task.

The handler gets everything the loop arm used: `call.state.ws` has the rate budgets, `call.state.repo` the store. Five arms drop a bad request in silence today (`scene_ping`, `emote`, `ruler_update`, `play_vfx`, `audio_transport` where it does). They now return `Outcome::Refused { frame: None, .. }` with a reason (`rate_limited`, `forbidden` or `invalid`). The socket loop sends only `frame`, so a browser still hears nothing, and an agent gets the reason.

Tests that cover each: ping, emote and ruler: `src/server/tests/ws_convergence.rs`, `src/server/src/ws/conn/tests/ruler.rs`. Audio: `src/server/tests/audio_world_empty.rs`, `src/server/src/ws/room/tests/audio_transport.rs`. Fog: `src/server/src/ws/conn/tests/reset_explored_fog.rs`. Search: `src/server/tests/ws_live_search.rs`. Vfx, note, pathfind: Task 5.

- [ ] **Step 1:** Move one arm at a time into its function, compile, and run that arm's tests.
- [ ] **Step 2:** Add `relay_refusals_name_a_reason` in `src/server/src/ws/handlers/tests.rs`: a ping on a scene id of another world gives `Outcome::Refused` with `refusal.reason == "forbidden"` and `frame.is_none()`; the ping past the per-minute budget gives `"rate_limited"`.
- [ ] **Step 3: Verify.** The tests named above pass unedited. `cargo test -p shadowcat ws::` passes.
- [ ] **Step 4: Commit** with subject `refactor: relay and query messages are handled by functions outside the socket loop`.

### Task 7: Pull out the writing handlers and dispatch from one place

**Files:**
- Create: `src/server/src/ws/handlers/documents.rs` (intent, three merges), `chat.rs` (send, edit, delete, recalc, revise audience, draw table), `scene.rs` (move, door, place effect, choose portal, open portal), `combat.rs` (the ten combat kinds)
- Modify: `src/server/src/ws/conn.rs`, `src/server/src/commands/list.rs`

**Interfaces:**
- Produces: `pub async fn dispatch(call: &CallCtx<'_>, msg: ClientMsg) -> Outcome` in `commands`, written by `command_list!`. It first runs `session_pause::msg_refusal`, so the pause check covers both callers.
- Produces: `pub(crate) fn spawn_enrichment(call: &CallCtx<'_>, message_id: Uuid, pending: Vec<PendingEnrichment>)` in `handlers/chat.rs`. It replaces the block that starts `chat::run_pending_enrichments` in three arms.

After this task the loop in `handle_socket` handles itself only the seven plumbing kinds, `search` (it must start a live subscription) and `audio_listen_as` (it sets state of that connection). All else goes through `dispatch`. The caps the loop puts on an intent (`MAX_INTENT_DOCS`, the message-document guard) move into the intent handler, since an agent's write must meet them too.

Tests that cover each group: Intent: `src/server/tests/{intent_ops_cap,chat_ingress,document_id_and_name_ingress,session_pause_ws,ws_convergence}.rs`. Merge: `src/server/src/ws/conn/tests/merge_intents.rs`. Chat: `src/server/tests/{chat_audience,chat_blind,chat_delivery,client_frame_bounds}.rs` and Task 5; recalc, revise audience and table draw over the socket: `src/client/core/src/e2e/{recalc-roll,revise-audience,table-draw}.e2e.test.ts`. Move: `session_pause_ws.rs`, `src/server/src/ws/room/tests/movement_budget.rs`. Door, effect: `src/server/src/ws/conn/tests/{door_toggle,place_effect}.rs`. Portals: `src/server/tests/portal_choice_ws.rs`. Combat: `src/server/src/ws/conn/tests/combat_intents.rs`, `src/client/core/src/e2e/combat-seams.e2e.test.ts`.

- [ ] **Step 1:** Move the groups in the order documents, chat, scene, combat. Run each group's tests before the next.
- [ ] **Step 2:** Replace the remaining arms with one `dispatch` call that sends `frame` or the reply frame to the connection.
- [ ] **Step 3: Verify.** `cargo test -p shadowcat` and `pnpm --filter @shadowcat/core test:e2e` pass with no test edited. `conn.rs` has shrunk.
- [ ] **Step 4: Commit** with subject `refactor: the socket loop hands every operation to the command list`.

### Task 8: Agent keys and the check that accepts them

**Files:**
- Create: `src/server/src/agent/mod.rs`, `src/server/src/agent/keys.rs`, `src/server/src/agent/auth.rs`, `src/server/src/http/agent_keys.rs`, `src/server/src/data/sqlite/agents.rs`
- Modify: `src/server/src/data/sqlite.rs` (`connect` calls the table step), `src/server/src/http/mod.rs` (routes), `src/server/src/http/throttle.rs`, `src/server/src/lib.rs`
- Test: `src/server/src/agent/tests.rs`, `src/server/tests/agent_keys.rs`, `src/server/src/data/sqlite/tests/agents.rs`

**Interfaces:**
- Produces: `Caller { user: AuthUser, agent: Option<AgentIdentity> }`, `AgentIdentity { key_id: Uuid, label: String }`, `WorldFrom`, `accept_agent_key` (index file).
- Produces, on `SqliteRepository`: `ensure_agent_tables(&self)`, `create_agent_key(&self, user: Uuid, label: &str, now: i64) -> Result<MintedAgentKey, DataError>`, `agent_key_by_id(&self, id: Uuid) -> Result<Option<AgentKeyRow>, DataError>`, `list_agent_keys(&self, user: Uuid) -> Result<Vec<AgentKeyView>, DataError>`, `revoke_agent_key(&self, user: Uuid, id: Uuid) -> Result<bool, DataError>`, `touch_agent_key(&self, id: Uuid, now: i64) -> Result<(), DataError>`.
- Produces: `AuthThrottle::exhausted(&self, key: &str, now_ms: i64, per_min: usize) -> bool`, which reads the count and adds nothing.

Tables, made at every start with `CREATE TABLE IF NOT EXISTS` after `sqlx::migrate!()`:

```sql
CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL, secret_hash TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY, key_id TEXT NOT NULL, key_label TEXT NOT NULL,
  user_id TEXT NOT NULL, world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL, last_call_at INTEGER NOT NULL, ended_at INTEGER,
  start_seq INTEGER NOT NULL, outside_changes TEXT NOT NULL DEFAULT '{}');
```

This is how the login session table `tower_sessions` is made today. It leaves `0001_init.sql` alone, whose checksum the server compares at start, so an existing database still opens. A session row keeps the key's label because the key may be revoked later.

A key reads `sck_<id as 32 hex>_<64 hex>`. The secret is 32 random bytes from `ring`'s system random source. The row holds the SHA-256 of the secret, compared in constant time with `subtle`. A slow password hash is not needed for 32 random bytes, and it would run on every request.

The check, in this order: read `Authorization: Bearer`; refuse with 429 when the address or the key id has used up its failures; find the row; compare; find the world; require that the user is GM there through `permission_context`. A missing, malformed, wrong or revoked key gives the same 401 body. A good key in a world where the user is not GM gives 403, and so does an id that belongs to no world. Failures count under `agent-key:ip:<address>` and `agent-key:id:<id>` with the login limits (`LOGIN_PER_MIN_PER_IP`, `LOGIN_PER_MIN_PER_IDENTITY` and their config overrides). A request with an `Authorization` header never falls back to the cookie.

`Caller` reads the identity that `accept_agent_key` put in the request, else the login cookie. `AuthUser` and `AdminUser` are not changed and never look at a key, so every route that still takes them refuses one.

- [ ] **Step 1:** Write the tables, the store functions and the key format.
- [ ] **Step 2:** Write the routes, all on the login cookie (`AuthUser`): `GET /api/me/agent-keys` → `[{ id, label, created_at, last_used_at }]`; `POST /api/me/agent-keys` with `{ label }` (1 to 64 characters) → `{ id, label, key }`, the only time the key is shown; `DELETE /api/me/agent-keys/{id}` → 204, or 404 for a key of someone else. Both routes that set a password (`/api/account/password` and `/api/users/{id}/password`) also delete all of that user's keys, in the same transaction as the new password.
- [ ] **Step 3:** Write `accept_agent_key` and put it on `GET /api/worlds/{id}/snapshot`, whose handler takes `Caller` from now on. That gives the check a real route before the door exists. Task 14 puts it on the rest.
- [ ] **Step 4: Run it once.** Start the server, log in, make a key with a request, read the snapshot with it, revoke it, read again and get 401.
- [ ] **Step 5: Write the tests.** In `src/server/tests/agent_keys.rs`, one per refusal, each on the snapshot route unless stated:
  - `a_wrong_key_is_refused`: right id, wrong secret → 401; the body equals the body for an unknown id.
  - `a_revoked_key_is_refused`: 200 before the revoke, 401 after.
  - `a_password_change_revokes_every_key`: 200, then the user changes the password, then 401; the same when an admin resets it; another user's key still gives 200.
  - `a_key_of_a_player_is_refused`: a player's key → 403.
  - `a_key_stops_working_when_its_gm_is_demoted`: 200, then `upsert_member` to player, then 403.
  - `an_admin_key_works_in_a_world_the_admin_never_joined`: 200.
  - `a_key_opens_no_account_admin_login_or_key_route`: for `GET /api/me`, `POST /api/account/password`, `PUT /api/account/profile`, `GET /api/users`, `GET /api/admin/backups`, `POST /api/worlds/{id}/export`, `GET /api/me/agent-keys`, `POST /api/me/agent-keys`: 401 with a good admin key and no cookie. For `POST /api/login` with a wrong password and a good key: 401.
  - `failed_keys_are_rate_limited_per_address`: with the limit set to 3 by config, three wrong keys give 401, the fourth 429, and a good key from the same address 429.
  - `good_calls_do_not_use_up_the_failure_budget`: with the limit at 3, five good calls all give 200.
  - `a_bad_key_does_not_fall_back_to_the_cookie`: a good cookie and a wrong key → 401.
  In `data/sqlite/tests/agents.rs`: `a_database_without_the_agent_tables_gains_them_at_connect`: connect to a file, drop both tables, close, connect again, `create_agent_key` works and the earlier world still loads. `the_secret_is_never_stored`: no column of the row contains the secret. `deleting_a_user_deletes_their_keys`.
- [ ] **Step 6: Verify.** `cargo test -p shadowcat agent` and `cargo test -p shadowcat --test agent_keys` pass. `src/types/generated` gains `AgentKeyView.ts` and `MintedAgentKey.ts`.
- [ ] **Step 7: Commit** with subject `feat: a user can make keys for programs, accepted only in worlds they run`.

### Task 9: Agent sessions, and an id on every command a call causes

**Files:**
- Create: `src/server/src/commands/call.rs`, `src/server/src/agent/session.rs`, `src/server/src/ws/room/agents.rs`
- Modify: `src/server/src/data/snapshot.rs`, `src/server/src/data/repository.rs`, `src/server/src/data/sqlite.rs`, `src/server/src/ws/room.rs`, `src/server/src/ws/mod.rs`, `src/server/src/ws/protocol.rs`, `src/server/src/ws/conn.rs` (`Welcome`), `src/server/src/ws/handlers/chat.rs`, `src/server/src/http/assets.rs` (the upload budget), `src/client/core/src/wire.ts`, the fake repository in `src/server/src/ws/vfx/tests.rs`
- Test: `src/server/src/commands/call/tests.rs`, `src/server/src/agent/session/tests.rs`

**Interfaces:**
- Produces: `WriteTag`, `CallScope`, `CallReport`, `in_call`, `current_call`, `AgentSession`, `AgentSessions` (index file).
- Changes: `Repository::apply_correlated_intent(.., tag: WriteTag)` in place of `intent_id: Option<Uuid>`.
- Produces: `ServerMsg::AgentPresence(AgentPresenceMsg { user: Uuid, connected: bool })` and `agent_users: Vec<Uuid>` on `Welcome`.

How the ids reach a stored command. A call's writes pass through many functions, and all of them end in `Room::commit_ops_locked`. `in_call` runs the whole call with a `tokio::task_local!` value set; `commit_ops_locked` reads it and fills the `WriteTag`. So a turn change, a trigger or a sound pause that the call causes gets the ids with no change to the functions between. A task started with `tokio::spawn` does not inherit the value: `spawn_enrichment` takes the current scope and wraps its task in `in_call` itself. That is the only spawn on the path of a call that writes later.

What a session is. It is one key at work in one world. The first call starts it. It ends when the key is revoked, when the user loses the GM role or is evicted, when the server stops, or after 10 minutes with no call and no open socket. The newest MCP version has no connection to tie a session to: each request stands alone. At start, rows with no `ended_at` are closed with their `last_call_at`.

Rate budgets: `PingRateLimiter::check` and the upload budget use the session id as their key when `current_call()` has one, else the user id. So an agent has its own budgets of the same size, and no handler changes.

- [ ] **Step 1:** Add `session_id`, `call_id`, `undoes` to `StoredCommand`, each `Option` with `#[serde(default, skip_serializing_if = "Option::is_none")]`, as `intent_id` has. Add `created: Vec<CreatedKey>`, with `CreatedKey { op: u32, change: u32 }`: the store lists each field change whose path had no value before the write (an old value of `null` does not tell). Undo needs it for every command of a session, so it is recorded from the first one. Old rows load with none and an empty list.
- [ ] **Step 2:** Make `accept_agent_key` (`src/server/src/agent/auth.rs`) call `AgentSessions::touch` and run the request inside `in_call`, so a web route used with a key is part of the session too. Revoking a key calls `end_for_key`. Write the scope, the session registry (held in `WsState`, so `AppState` keeps its shape) and the presence frames. A session's start and end call `Room::agent_connect(user)` and `Room::agent_disconnect(user)`. Neither touches `presence_connect`, so the GM does not show as online.
- [ ] **Step 3: Write the tests.**
  - `every_command_a_call_causes_carries_its_ids`: inside `in_call`, advance a combat whose turn start fires a region trigger, on a world with both. Every row stored since has `session_id == Some(s)` and `call_id == Some(c)`, and there are at least two rows.
  - `a_link_preview_written_later_carries_the_session`: a message with a link, against a local server like the one in `src/server/src/chat/post_publish/tests.rs`; the later update row has the session id.
  - `a_browser_write_has_no_session`: a write outside `in_call` stores no such key in its JSON.
  - `a_command_row_without_the_new_fields_loads`: a stored JSON text from before.
  - `a_new_key_is_listed_as_created`: a set on a missing key lists `CreatedKey { op: 0, change: 0 }`; a set on a key that holds `null` lists nothing.
  - `an_agent_has_its_own_message_budget`: use up the user's budget outside a scope; the same check inside a scope still passes.
  - `a_session_ends_after_ten_idle_minutes` on a passed-in clock value, and `revoking_the_key_ends_the_session`: `session.ended()` resolves.
  - `an_agent_does_not_make_its_gm_online`: `presence_online()` lacks the user, `agents_online()` has them, and a second connection got `agent_presence` but no `presence`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat`, `pnpm -r typecheck`, `pnpm --filter @shadowcat/core test` pass.
- [ ] **Step 5: Commit** with subject `feat: a program's work in a world is a session, and each command it causes is marked with it`.

### Task 10: The live stream with a key

**Files:**
- Modify: `src/server/src/ws/conn.rs` (`ws_handler` takes `Caller`), `src/server/src/http/mod.rs` (`accept_agent_key` with `WorldFrom::Query` on `/ws`)
- Test: `src/server/tests/agent_socket.rs`

A socket opened with a key belongs to that key's session. Each message it sends runs inside `in_call` with a new call id. It calls `agent_connect` in place of `presence_connect`. It closes when the session ends, besides the eviction rules that apply to every socket.

- [ ] **Step 1:** Make the change. Opening a socket with a cookie does not change.
- [ ] **Step 2: Write the tests:** `a_key_opens_the_stream` (`welcome` arrives, then an `event` from the GM's own tab); `an_intent_over_a_key_socket_is_in_the_session` (the stored row has the session id); `a_wrong_key_does_not_open_the_stream` (401 before the upgrade); `revoking_the_key_closes_the_socket`; `demoting_the_gm_closes_the_socket`.
- [ ] **Step 3: Verify.** `cargo test -p shadowcat --test agent_socket --test ws_convergence` passes.
- [ ] **Step 4: Commit** with subject `feat: the live stream accepts a key in place of a login`.

### Task 11: The agent door

**Files:**
- Create: `src/server/src/agent/door.rs` (the `ServerHandler`), `src/server/src/agent/tools.rs` (list and call), `src/server/src/agent/result.rs` (results and cutting), `src/server/src/agent/events.rs`
- Modify: `src/server/Cargo.toml` (`rmcp` as in Trial A), `src/server/src/http/mod.rs`, `src/server/src/commands/list.rs` (`Agent` entries), `src/server/src/http/routes.rs` (`write_ops` uses the shared filter)
- Test: `src/server/src/agent/tests.rs`, `src/server/tests/agent_door.rs`

**Interfaces:**
- Consumes: `dispatch`, `tool_input_schema`, `accept_agent_key`, `AgentSessions::touch`, `in_call`.
- Produces: the route `/api/worlds/{id}/mcp`; `CallResult` and `ToolError` (index file); `pub async fn call_tool(state: &AppState, session: &Arc<AgentSession>, name: &str, input: serde_json::Value) -> Result<CallResult, ToolError>`.
- Produces: `pub(crate) async fn filter_for_caller(repo: &dyn Repository, room: &Room, ctx: &PermissionContext, cmd: &Command) -> Result<Option<Command>, DataError>` in `src/server/src/data/permission.rs`, taken from the end of `write_ops`.
- Produces entries `events_wait` and `read_rest` of kind `Agent`.

The path sits under `/api/`, so the route prefix, the client's `apiPath` and existing proxies treat it like every other route. The library's host check is off, because players reach a self-hosted server by any address and the key is what protects the door. Its body limit is `WS_MAX_MESSAGE_BYTES`, so any intent the socket takes fits.

One call, in order: touch the session; get the room; read the eviction count, then the role; refuse with `forbidden` when it is no longer GM; put the call id in as `request_id` or `intent_id`; parse with the same depth check as the socket (`client_frame::parse_client_msg`); run `dispatch` inside `in_call` on its own `tokio::spawn` task and await it. The task means a program that hangs up does not stop a change half way.

The answer is one JSON text: `call_id`, `commands` (filtered for this GM), `reply` when a reply frame or a broadcast frame carries the call's id (a move's `move_stream`), `data` for a read. `commit_ops_locked` adds each command to the `CallReport`, and `broadcast_aux` adds each frame. A refusal is a tool error (`isError`) with `{ reason, detail }`. An answer over 60,000 bytes is cut: the text holds the first 60,000 bytes and ends with a line that names `read_rest`, the call id, the next offset and the full size. The session keeps the last four cut answers for `read_rest { call_id, offset }`.

`events_wait { after_seq, wait_ms, limit }`: `wait_ms` up to 30,000 (default 0), `limit` up to 200. It returns `{ events, current_seq, gap }` from `Room::resync_range` through `filter_for_caller`. With none, it waits on `Room::subscribe` until one comes, time runs out or the session ends. `gap` is true when `after_seq` is below `Room::resync_floor` for this user or above `current_seq`.

- [ ] **Step 1:** Write the handler with `initialize`, `list_tools` and `call_tool`. The list has every offered entry with `RunsOn::Server`. `get_info` carries short instructions: read before writing, send old values, use `dry_run`.
- [ ] **Step 2: Run it once.** Connect the terminal agent used in Trial B to a real world with a real key and no tab open. Have it search, write one actor through `intent` and send one chat message. Watch both arrive in a second browser. Keep the output to show the user.
- [ ] **Step 3: Write the tests** in `src/server/tests/agent_door.rs`, with plain HTTP requests:
  - `the_door_refuses_a_request_with_no_key` → 401.
  - `plumbing_is_not_offered`: the list lacks the seven names and `audio_listen_as`, and has `intent`.
  - `an_intent_returns_the_command_it_caused`: `commands[0].seq` equals the room's current seq, and the document exists.
  - `an_old_value_that_is_wrong_is_a_conflict`: `isError`, `reason == "conflict"`, and the document is unchanged.
  - `a_demoted_gm_is_refused_on_the_next_call`, and `a_demoted_gm_loses_a_waiting_call`: a call waiting in `events_wait` returns `reason == "forbidden"` well before its limit. Name the second one `timed_...`.
  - `a_change_finishes_after_the_program_hangs_up`: drop the request while the store's write is held, let it go, and see the row.
  - `a_large_answer_is_cut_and_the_rest_can_be_read`: the joined parts equal the full JSON.
  - `events_wait_reports_a_gap`: `after_seq` above `current_seq` gives `gap == true`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat agent`, `cargo test -p shadowcat --test agent_door`, `pnpm lint:crypto-backend` pass.
- [ ] **Step 5: Commit** with subject `feat: programs work in a world through the agent door, with no browser tab open`.

### Task 12: Tool tests for every entry, and the gate that asks for them

**Files:**
- Create: `src/client/core/src/e2e/tools/support.ts`, `src/client/core/src/e2e/tools/{scene,documents,chat,combat,relay,agent}.e2e.test.ts`, `scripts/check-command-tests.mjs`, `scripts/check-command-tests.test.mjs`
- Modify: `src/client/core/package.json` (the client library Trial B picked, as a dev dependency), `package.json` (`lint:command-tests`), `.github/workflows/ci.yml`, `scripts/gates.toml`, `.claude/CLAUDE.md` (gate table), `src/client/core/src/e2e/README.md`

**Interfaces:**
- Produces, in `support.ts`: `connectAgent(server: TestServer): Promise<Agent>` with `Agent { call(name: string, input: object): Promise<CallResult>; refuse(name: string, input: object): Promise<ToolError>; tools(): Promise<string[]>; close(): Promise<void> }`, and `makeKey(server: TestServer, user: string, password: string): Promise<string>`.
- Consumes: `startTestServer` and `login` from `server-process.ts`; the fixture world (GM `gm`, player `pl`).

The rule the script checks: for each entry of `commands.json` whose kind is not `Plumbing` and whose `runs_on` is `Server`, some file in `src/client/core/src/e2e/tools` has `describe("tool <name>"` with at least one `it("does: ...` and one `it("refuses: ...` inside it.

- [ ] **Step 1: Write the support file and the tests.** 34 message entries plus `events_wait` and `read_rest`. The `does` test reads the world after the call and checks the change itself, not only that the call answered. For a relay, a second socket must receive the frame. The `refuses` test uses the refusal most likely in use: a wrong old value for `intent`, a combat that is not running for `combat_advance`, a wall that is not a door for `toggle_door`, an unknown table for `draw_table`. Each checks `reason`. Group commands on one server per file, since each server start costs seconds.
- [ ] **Step 2: Write the script** in the pattern of `scripts/check-scroll-fade.mjs` (an exported check function, `isDirectEntry`, a non-zero exit with one line per missing test). Its test file covers a listed entry with no block, a block with no `refuses`, and a plumbing entry that is left out.
- [ ] **Step 3: Move the suite into the push gate.** In `scripts/gates.toml` the entry `pnpm --filter @shadowcat/core test:e2e` gets `tier = "push"` and loses its `reason`. Add `pnpm lint:command-tests` to the workflow and the manifest in the commit tier. Update the gate table in `.claude/CLAUDE.md` with both. If Trial E passed 5 minutes for one run, show the user the number first.
- [ ] **Step 4: Verify.** `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm lint:gate-manifest`, `pnpm run test:scripts` pass. Delete one `refuses` test and see the gate name it; restore it.
- [ ] **Step 5: Commit** with subject `test: every command has a tool test with no browser, and a gate asks for it`.

### Task 13: One example in Python

**Files:**
- Create: `examples/agent-python/example.py`, `examples/agent-python/requirements.txt`, `examples/agent-python/README.md`, `src/client/core/src/e2e/tools/python.e2e.test.ts`
- Modify: `.github/workflows/ci.yml` (e2e job: install the requirements), `scripts/gates.toml` (that step, tier `setup`), `src/client/core/src/e2e/README.md`

`example.py` takes the world's door address and a key from `SHADOWCAT_URL` and `SHADOWCAT_KEY`, connects with the standard `mcp` package, lists the tools, creates one note with `intent`, reads it back through `search`, and prints the note's name. `requirements.txt` pins `mcp==2.3.0`. Check its licence in its package metadata before adding it; it must be on the allowed list.

- [ ] **Step 1:** Write the example and run it once by hand against `test_server`.
- [ ] **Step 2: Write the test** `the_python_example_creates_a_note`: start the server, make a key, run the example with `python` (`python3` where `python` is missing), expect exit code 0, the printed name, and a note with that name in the world. With no Python the test fails with a line that says what to install, as `lint:audio-fixtures` does.
- [ ] **Step 3: Verify.** `pnpm --filter @shadowcat/core test:e2e python` and `pnpm lint:gate-manifest` pass.
- [ ] **Step 4: Commit** with subject `docs: a Python example that works in a world through the agent door`.
