# Phase 9: browser tests, test-only code, docs and skills

Shared types are in the index file's "Interfaces used by more than one task".

### Task 36: Browser tests build and read their world through the tools

Eight files call a web route by hand for something a tool does now. The other browser tests set up through the screen or an admin route and stay as they are.

**Files:**
- Modify: `src/client/shell/e2e/fixtures.ts`, `asset-browser.spec.ts`, `long-audio-support.ts`, `media-range.spec.ts`, `module-placement.spec.ts`, `note-media.spec.ts`, `template-region.spec.ts`, `webm-decode.spec.ts` (all in `src/client/shell/e2e`), `src/client/shell/package.json` (the client library, dev only)

**Interfaces:**
- Consumes: `connectAgent` from `src/client/core/src/e2e/tools/support.ts`.
- Produces, in `fixtures.ts`: `agentFor(page: Page, worldName: string): Promise<Agent>`. It makes a key with the page's login, finds the world by name and connects. Each worker makes one key per world.

What stays on routes: login, account, `/api/me/ui-state`, listing and creating worlds, server backups, the config route, and requests whose subject is the route itself (byte ranges and playback in `media-range.spec.ts`, the deleted file's status in `note-media.spec.ts`, `route-prefix.spec.ts`, the HTTPS files).

- [ ] **Step 1:** Replace document reads with `document_list`, snapshot reads with `world_snapshot`, asset lists with `asset_list`, document creates with `intent`, and small uploads with `asset_upload`. Uploads over 2 MiB use the upload session.
- [ ] **Step 2: Verify.** `pnpm --filter @shadowcat/shell e2e asset-browser media-range module-placement note-media template-region webm-decode` passes, and the two long-audio files pass with the command their workflow job uses. The Grep tool finds no `/documents?type=` and no `/snapshot` in `src/client/shell/e2e`.
- [ ] **Step 3: Commit** with subject `test: browser tests set up and read their world through the tools`.

### Task 37: Test-only server code leaves the released program

**Files:**
- Modify: `src/server/Cargo.toml`, `src/server/test-support/Cargo.toml`, `src/server/src/tls/mod.rs`, `src/server/src/tls/listener.rs`, `src/server/src/tls/resolver.rs`, `src/server/src/portmap/runtime.rs`, `src/server/src/ws/room/registry.rs`, `src/server/src/ws/mod.rs`, `scripts/gates.toml`, `.github/workflows/ci.yml`, `scripts/cargo-doc-strict.mjs` and its test, `src/client/core/src/e2e/server-process.ts`, `.claude/CLAUDE.md` (gate table)

**Interfaces:**
- Produces: the Cargo feature `test-support` on the crate `shadowcat`, off by default. It gates `TlsRuntime::disabled`, `PortMapRuntime::disabled`, `RoomRegistry::with_capacity`, `WsState::with_broadcast_capacity`, `SniffListener::in_flight` and `LoadedCert`'s `certified_key`, each with `#[cfg(feature = "test-support")]`. The binary `test_server` gets `required-features = ["test-support"]`. The crate `shadowcat-test-support` asks for the feature in its dependency on `shadowcat`.

One trap decides the commands. `shadowcat-test-support` is a workspace member. `cargo build --release` with no package named builds all members together, and Cargo then turns the feature on for the shared `shadowcat` library, so the released program would still hold the code. The release command becomes `cargo build --release -p shadowcat`. The reverse helps: a test build of `shadowcat` already pulls in `shadowcat-test-support`, so the test commands may need no change.

- [ ] **Step 1:** Add the feature and gate the six items. A struct field that only `in_flight` reads is gated with it. If something outside tests uses one of the six, stop and report it.
- [ ] **Step 2:** Run every Cargo command in `scripts/gates.toml`. Add `--features test-support` only to those that fail without it; expected: `cargo build -p shadowcat --bin test_server`, the clippy command of the docs job, and the doc builds in `cargoDocInvocation`. Change each in the manifest, the workflow, the gate table and `server-process.ts` together. Doc examples that build an `AppState` with `disabled()` stay as they are if `pnpm docs:check-rust-examples` passes with the feature.
- [ ] **Step 3: Verify the release.** `cargo tree -p shadowcat -e normal,features` shows no `test-support`. `cargo build --release -p shadowcat` passes. Then make `main` call `TlsRuntime::disabled()` for a moment: the same command fails with "no function". Restore it. `pnpm lint:gate-manifest`, `pnpm lint:binary-size` and `pnpm run test:scripts` pass.
- [ ] **Step 4: Commit** with subject `build: test-only server code is left out of the released program`.

### Task 38: Dock debug items leave the bundle

`debugApi`, `debugPoppedOutGroupPanels` and `debugPoppedOutOriginGroups` in `src/modules/panels/src/engine/dockview.ts` read three private fields. Only `dockview.test.ts` uses them.

**Files:**
- Create: `src/modules/panels/src/engine/dockview.probe.ts` (imported by the test only)
- Modify: `src/modules/panels/src/engine/dockview.ts`, `src/modules/panels/src/engine/dockview.test.ts`

**Interfaces:**
- Produces: `DockviewEngine` takes its three pieces of state from one object, `DockviewState { api, poppedOutGroupPanels, poppedOutOriginGroups }`, made by `createDockviewState()` and passed as an optional constructor argument. `dockview.probe.ts` has `probedEngine(...args): { engine: DockviewEngine; state: DockviewState }`, which makes the state, passes it in and keeps hold of it.

- [ ] **Step 1:** Make the change and move the tests to `probedEngine`. No assertion changes.
- [ ] **Step 2: Verify.** `pnpm --filter @shadowcat/module-panels test` passes. After `pnpm build`, the Grep tool finds none of the three names in `dist`.
- [ ] **Step 3: Commit** with subject `refactor: the dock's test probes are outside the shipped bundle`.

### Task 39: Docs, skills and the last full check

**Files:**
- Create: `docs/site/tools.md`, `docs/site/tools.data.ts`, `docs/site/guides/agents.md`
- Modify: `docs/design/ARCHITECTURE.md`, `docs/site/protocol.md`, `docs/site/guides/hosting.md`, `docs/site/.vitepress/config.mts` (the page list), `docs/TODO.md`, `docs/HISTORY.md`, `docs/PLAN.md`; in the separate skills repository `~/.claude/skills/shadowcat-codebase`: the skills for realtime sync, documents and permissions (undo records and links), combat, client shell, sheets (when a field saves), server operations and module toolchain, and a new skill `shadowcat-codebase-backups` with its folders in the `SUBSYSTEMS` map of `hooks/codebase-skill-reminder.py`

- [ ] **Step 1: The tool reference.** `tools.data.ts` is a data file of the docs builder that loads `src/types/generated/commands.json`. `tools.md` renders it: one section per tool with its description, input, result, whether it changes things and whether a dry run applies. So it cannot differ from the list. A short table names the tab tools of Task 34, which the client declares.
- [ ] **Step 2: ARCHITECTURE.md.** Add the invariant: every operation is declared once in the command list, and the browser, agents and scripts reach it through the same function. Change invariant 8, which says no undo screen ships: a tab's stack remembers which changes were the person's own, and the server puts one back from what the event log recorded, with a warning and not a refusal when someone has changed the same thing since. State what follows from it: an undo is a command like any other, it fires no trigger and draws nothing at random, and a player's token can only go back to where that player's own move began, and stays when someone else has moved it since. Remove the "Undo/redo UI" row of the later-features table. Add backups and checkpoints: files in the backup folder are the truth, no table holds them, and a restore goes through the room. Settings have their own backup, a server backup is one world checkpoint per world, and no backup holds accounts, members, keys or files. Add `rmcp` and `schemars` to the technology table with their licences.
- [ ] **Step 3: protocol.md** gets sections on undo and redo (the message, its answer, the warnings), the agent door, keys, results and errors, dry run, agent sessions, backups (documents, settings, all worlds) and that a restore reaches a client as ordinary events, in several commands when it is large, events, tab tools, "call a command", and a key on the live stream. Add the new frames to the catalog.
- [ ] **Step 4: Guides.** `agents.md`: make a key, connect a terminal agent, try a dry run, make a checkpoint and restore from it, the Python example. `hosting.md`: that the program's backups hold documents or settings, and which of the three kinds holds what; where they lie, and that they are not enough when the disk fails, so copy the server's folder as Task 26c describes; how to get one back from the trash; a key sent over plain HTTP can be read by others on the network; use HTTPS for a server reached over a network you do not trust.
- [ ] **Step 5: Tracking files.** In `TODO.md` replace the "MCP commands" section with what remains (the next two projects in one line each). Move the work into `HISTORY.md` and out of `PLAN.md`.
- [ ] **Step 6: Skills.** Update the skills, run `node scripts/check-skill-symbol-refs-cli.mjs` (0 broken), have `shadowcat-codebase:shadowcat-spec-reviewer` check the skill changes, and commit and push in that repository.
- [ ] **Step 7: Full check.** `pnpm gate:commit`, then `pnpm gate:push`. Both pass. Record how long the no-browser suite and the phase tests took.
- [ ] **Step 8: Commit** with subject `docs: the command list, the agent door, keys, dry run, undo and backups`.
- [ ] **Step 9: One review of the whole branch**, with `shadowcat-codebase:shadowcat-spec-reviewer` and `shadowcat-codebase:shadowcat-code-reviewer` as a pair, given the design, this plan and the five points under "Review Focus". Fix what they find, run Step 7 again, then push the branch, wait for a green pipeline and fast-forward `main`. No pull request.
