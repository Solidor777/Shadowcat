# Phase 2: the command list over the existing messages

Shared types are in the index file's "Interfaces used by more than one task".

### Task 2: Give every message kind a named input type

A shape can only be generated from a named type, so each `ClientMsg` kind's fields move into one. The bytes on the wire stay the same.

**Files:**
- Create: `src/server/src/ws/protocol/input.rs` (the input types), `src/server/src/ws/protocol/reply.rs` (five reply types)
- Modify: `src/server/src/ws/protocol.rs` (1915 lines), `src/server/src/ws/conn.rs` (match arms), `src/server/src/ws/session_pause.rs`, `src/server/src/combat/mod.rs`, `src/server/src/ws/conn/merge_intents.rs`, `src/server/Cargo.toml` (add `schemars` as in Trial A), every Rust test that builds a `ClientMsg`
- Regenerate: `src/types/generated`
- Test: `src/server/src/ws/protocol/protocol_tests.rs`

**Interfaces:**
- Produces: `ClientMsg::<Kind>(<Kind>Input)` for every kind with fields; `Pong` stays without fields. The eight combat kinds that carry only `request_id` and `combat_id` share `CombatInput { request_id: Uuid, combat_id: Uuid }`. Field names, types, serde attributes and doc comments move unchanged.
- Produces: `ServerMsg::{CombatResult, PathResult, SearchResult, MergeResult, MoveStream}` in the same newtype form, with `CombatResultReply`, `PathResultReply`, `SearchResultReply`, `MergeResultReply`, `MoveStreamReply`.
- Each new type derives `JsonSchema` beside the derives its enum has now, and is exported to its own file with `#[ts(export, export_to = "../../types/generated/")]`; `src/types/index.ts` exports it. So does every type it reaches.

- [ ] **Step 1: Pin the wire form before changing it.** In `protocol_tests.rs` add `every_client_message_kind_keeps_its_wire_form`. It holds one JSON sample per kind (42) as text and asserts, for each: `let msg: ClientMsg = serde_json::from_str(sample)?; assert_eq!(serde_json::to_value(&msg)?, serde_json::from_str::<Value>(sample)?)`. Add the same for the five replies. Run `cargo test -p shadowcat protocol`: it passes on the old code. This test guards the move, so it passes before and after.
- [ ] **Step 2: Move the fields.** Do the plain requests first, then chat, combat, merge, scene and audio. Compile after each group. Keep the `deserialize_with` on the ruler points and add `#[schemars(with = "Vec<[f64; 2]>")]` to it.
- [ ] **Step 3: Update the match sites.** In each arm bind the input whole (`ClientMsg::ToggleDoor(input)`) and read its fields. No arm changes what it does.
- [ ] **Step 4: Regenerate and check.** Run `cargo test -p shadowcat`, `pnpm --filter @shadowcat/core test wire`, `pnpm -r typecheck`, `pnpm docs:api:ts`. All pass, and `src/client/core/src/wire.ts` needs no edit, since the hand-written mirror describes the same frames.
- [ ] **Step 5: Commit** with subject `refactor: every client message kind carries a named input type`.

### Task 3: Declare the command list

**Files:**
- Create: `src/server/src/commands/mod.rs`, `src/server/src/commands/list.rs`, `src/server/src/commands/shape.rs`, `src/server/src/commands/tests.rs`
- Modify: `src/server/src/lib.rs` (add `pub mod commands;` with an inner module doc)
- Generated: `src/types/generated/commands.json`

**Interfaces:**
- Consumes: the input and reply types of Task 2.
- Produces, in `commands`:

```rust
pub enum RunsOn { Server, Tab }
pub enum DryRun { Supported, NotApplicable }
pub enum EntryKind { Message, Plumbing, Route, Agent }
pub struct CommandEntry {
    pub name: &'static str,
    pub about: &'static str,
    pub input: fn() -> schemars::Schema,
    pub result: Option<fn() -> schemars::Schema>, // None: the call answers only with the commands it caused
    pub changes: bool,
    pub runs_on: RunsOn,
    pub dry_run: DryRun,
    pub kind: EntryKind,
    pub routes: &'static [(&'static str, &'static str)], // method and path, for kind Route; empty for the others
}
pub fn entries() -> &'static [CommandEntry];
pub fn entry(name: &str) -> Option<&'static CommandEntry>;
pub fn message_name(msg: &ClientMsg) -> &'static str;
pub fn tool_input_schema(entry: &CommandEntry) -> serde_json::Value; // shape.rs
```

One macro, `command_list!`, holds the only declaration. For message kinds it also writes `message_name` as a `match` on `ClientMsg` with one arm per entry and no catch-all, so a kind with no entry does not compile. Later tasks add `Route` and `Agent` entries to the same call of the macro.

`tool_input_schema` takes `request_id` and `intent_id` out of the shape, because the server fills both with the call's id. It adds an optional `dry_run` boolean when `changes` is true. It cuts every description at its `# Examples` heading, since the Rust examples help no caller.

- [ ] **Step 1: Write the macro and the 42 entries.** Each name is the message's serde tag. Seven are `Plumbing`: `hello`, `resync_request`, `time_ping`, `pong`, `unsubscribe`, `scene_subscribe`, `scene_unsubscribe`. `audio_listen_as` has `RunsOn::Tab`, because it sets which token one tab's own sound follows and an agent connection plays no sound. `search` and `pathfind` have `changes: false`; all other offered kinds have `true`. `DryRun::NotApplicable` goes to `search`, `pathfind`, `scene_ping`, `emote`, `ruler_update`, `play_vfx`, `present_note`, `reset_explored_fog` and `audio_listen_as`. All others are `Supported`.
- [ ] **Step 2: Write the descriptions.** One paragraph each, for a reader who knows game tables but not this code: what the command does, who may call it, what comes back, and the most likely refusal. Take the facts from the kind's doc comment and its handler, not from memory.
- [ ] **Step 3: See the build error once.** Remove one entry, run `cargo check -p shadowcat`, and see `non-exhaustive patterns` name that kind. Put the entry back.
- [ ] **Step 4: Write the tests** in `commands/tests.rs`:
  - `entry_names_are_the_wire_tags`: for the sample of each kind from Task 2, `assert_eq!(message_name(&msg), sample["type"])`, and `entry(message_name(&msg)).is_some()`.
  - `tool_shapes_hide_the_correlation_ids`: for `toggle_door`, `assert!(schema["properties"].get("request_id").is_none())`, `assert_eq!(schema["properties"]["wall_id"]["format"], "uuid")`, `assert_eq!(schema["properties"]["dry_run"]["type"], "boolean")`.
  - `export_command_list`: writes `commands.json` (name, about, input shape, result shape, changes, runs_on, dry_run, kind; sorted by name) to `src/types/generated`, the way the generated TypeScript types are written by `cargo test`. The existing gate `git diff --exit-code src/types/generated` then catches a stale copy.
- [ ] **Step 5: Verify.** `cargo test -p shadowcat commands` passes. `git status --short` shows `src/types/generated/commands.json` as new.
- [ ] **Step 6: Commit** with subject `feat: one command list declares every message with its description and shapes`.
