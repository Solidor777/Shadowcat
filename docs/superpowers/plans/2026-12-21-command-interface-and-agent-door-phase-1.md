# Phase 1: checks before building

Read the index file `2026-12-21-command-interface-and-agent-door.md` first: it holds the constraints, the shared types and the results table this phase fills in.

### Task 1: Run the trials and record the results

**Files:**
- Modify: `docs/superpowers/plans/2026-12-21-command-interface-and-agent-door.md`, section "Trial results" only
- Trial code (not committed): `src/server/tests/mcp_trial.rs`, temporary edits to `src/server/Cargo.toml` and `src/server/src/ws/protocol.rs`

**Interfaces:**
- Consumes: `crate::http::router(state: AppState) -> Router`; the test harness `Harness::spawn()` in `src/server/test-support/src/lib.rs`.
- Produces: one filled row per trial in "Trial results". Later tasks name the row they depend on.

Trials A, C and D share one set of temporary edits. Nothing from them is kept: the code that ships is written in Tasks 2, 3 and 11, with its docs and tests.

- [ ] **Step 1: Trial A, the MCP library mounts and builds.**
  Add `rmcp = { version = "3.16.0", default-features = false, features = ["server", "transport-streamable-http-server"] }` and `schemars = { version = "1.2.3", features = ["uuid1"] }` to `src/server/Cargo.toml`. In `src/server/tests/mcp_trial.rs` build an `axum::Router` with `route_service("/api/worlds/{world}/mcp", StreamableHttpService::new(...))`, nested under the prefix `/vtt`, behind a middleware that inserts one marker struct into the request extensions. The `ServerHandler` lists one tool by hand (no macros) and its `call_tool` returns the marker it reads from `http::request::Parts` in `ctx.extensions`. Use `StreamableHttpServerConfig::default().disable_allowed_hosts()`, because the default answers loopback host names only.
  Run: `cargo test -p shadowcat --test mcp_trial`, then `cargo clippy --all-targets -- -D warnings`, then `pnpm lint:crypto-backend`.
  Pass: the tool list and the tool call both answer 200 and the call returns the marker; clippy is clean; no second TLS backend appears.
  If it fails: Task 11 writes the four JSON-RPC methods it needs (`initialize`, `ping`, `tools/list`, `tools/call`) as one axum POST handler instead. Nothing before Task 11 changes.

- [ ] **Step 2: Trial B, a terminal agent and the TypeScript client connect with a key in a header.**
  Run the trial server on a loopback port with a middleware that answers 401 unless `Authorization: Bearer trial-key` is present, and that logs method, protocol version header, session header and whether the key was there. Connect the owner's terminal agent with its own command for adding an HTTP server with a header, in its narrowest scope, list its servers, call the one tool, then remove the entry again. Then connect `@modelcontextprotocol/client` 2.6.0 from a scratch script. If its `zod` requirement clashes with `^3.23.8` in `src/client/core`, try `@modelcontextprotocol/sdk` 1.32.3.
  Record: whether the key is on every request; whether a session header is sent; the protocol version each asks for; what the terminal agent does on a 401; which TypeScript package works and its licence as its `package.json` states it (both were read as Apache-2.0 and MIT).
  Pass: both programs call the tool and the key is on every request, including the first one after a 401.
  If the terminal agent drops the header: stop and ask the user. The other ways to pass a key (in the path, or a sign-in flow) go against the approved design.

- [ ] **Step 3: Trial C, shapes generate for the message types.**
  Give three kinds a named input type (`CombatAdvance`, `RulerUpdate`, `Intent`) and derive `schemars::JsonSchema` on them and on what they reach (`Operation`, `FieldChange`, `Document`). Mark the field of each changed variant `#[ts(inline)]`. Print `schemars::schema_for!` for each.
  Run: `cargo test -p shadowcat protocol`, `pnpm --filter @shadowcat/core test wire`, `pnpm docs:api:ts`.
  Pass: ids come out as strings with format `uuid`; `Operation` comes out as a list of alternatives, each with its fixed tag value; the `deserialize_with` field on `RulerUpdate` comes out as a list of number pairs; the client's drift test still passes; the TypeScript docs build asks for no new exemption.
  If `#[ts(inline)]` does not keep the generated `ClientMsg.ts` equivalent: export each input type to `src/types/generated` as its own file. If the docs build then asks for an entry in `intentionallyNotDocumented` (`src/types/typedoc.json`), stop and ask the user, because each entry needs their sign-off.

- [ ] **Step 4: Trial D, the size of the release binary.**
  With the trial mount reachable from `router`, run `pnpm build`, `cargo build --release`, `pnpm lint:binary-size`.
  Pass: under 60 MiB. Record the number beside today's 26.2 MiB. If it fails: stop and report the growth per library to the user.

- [ ] **Step 5: Trial E, how long the no-browser suite takes.**
  Run `cargo build -p shadowcat --bin test_server`, then time `pnpm --filter @shadowcat/core test:e2e` three times.
  Record all three times. The move into the push gate is already decided, so no result stops it. If one run passes 5 minutes, tell the user the number before Task 12.

- [ ] **Step 6: Remove the trial code.** Trash `src/server/tests/mcp_trial.rs` and the scratch script. Undo the temporary edits with `git restore -- src/server/Cargo.toml Cargo.lock src/server/src/ws/protocol.rs src/types/generated` plus any other file `git status --short` lists. The tree must then show only the plan file.

- [ ] **Step 7: Fill in the results table and commit.** `git commit -- docs/superpowers/plans/2026-12-21-command-interface-and-agent-door.md` with subject `docs: record the trial results for the agent door`.

Settled by reading, no trial needed: `world_events` rows are never deleted on their own. Only deleting the world removes them. Undo reaches back to the first command of any session.
