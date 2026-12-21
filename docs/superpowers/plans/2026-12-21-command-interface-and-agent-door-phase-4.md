# Phase 4: entries for the web-route operations

Shared types are in the index file's "Interfaces used by more than one task".

A tool for a route calls the same handler function the route calls, with a `Caller` built from the session. So the permission checks, limits and notices stay in one place. `AppError` maps to a tool error: `Forbidden` → `forbidden`, `NotFound` → `not_found`, `Conflict` → `conflict`, `BadRequest`, `Unprocessable`, `UnprocessableField` and `PayloadTooLarge` → `invalid`, `TooManyRequests` → `rate_limited`, `Unavailable` → `unavailable`, `Internal` → `internal`. The text goes into `detail`.

A document, asset, folder or upload id can belong to any world. The door works in one world, so a tool that takes an id first finds the item's world and answers `not_found` when it is another one. This holds for a server admin too, whose key opens every world, but one at a time.

### Task 14: The key check on every in-scope route, and the read entries

**Files:**
- Create: `src/server/src/agent/route_tools.rs`, `src/server/src/agent/world_of.rs`
- Modify: `src/server/src/http/mod.rs`, `src/server/src/http/routes.rs`, `src/server/src/http/assets.rs`, `src/server/src/http/assets/{mutate,query,uploads}.rs`, `src/server/src/http/module_routes.rs` (`user: AuthUser` becomes `Caller` in in-scope handlers), `src/server/src/commands/list.rs`
- Test: `src/server/tests/agent_keys.rs`, `src/client/core/src/e2e/tools/{world,assets}.e2e.test.ts`

**Interfaces:**
- Consumes: `accept_agent_key`, `Caller`, `WorldFrom`.
- Produces: `pub(crate) async fn world_of_item(state: &AppState, item: ItemRef) -> Result<Uuid, AppError>` with `ItemRef { Document(Uuid), Asset(Uuid), AssetFolder(Uuid), Upload(Uuid) }`.
- Produces: `pub(crate) async fn call_route_tool(state: &AppState, session: &Arc<AgentSession>, name: &str, input: Value) -> Result<Value, ToolError>`.

Routes that take a key from now on, all under a world or an item of one: members, invites, capability defaults, capability requirements, contracts, schemas, enabled modules, documents (read and write), snapshot, assets, asset upload sessions, asset folders. All others keep `AuthUser` or `AdminUser`: login, logout, setup, account, `/api/me` and its children, users, admin, world list, create, delete, export and import, invite accept, member avatar, installed modules.

| Tool | Handler it calls |
|---|---|
| `document_get`, `document_list`, `world_snapshot` | `get_document`, `list_documents`, `world_snapshot` |
| `asset_list`, `asset_get`, `asset_read`, `asset_read_original` | `query::list`, `meta`, `serve`, `mutate::original` |
| `member_list`, `invite_list` | `list_members`, `list_invites` |
| `capability_defaults_get`, `capability_requirements_get` | the two `get_world_capability_*` |
| `contracts_get`, `schemas_get` | `get_world_contract_declarations`, `get_world_schema_declarations` |
| `module_list`, `world_modules_get` | `list_installed_modules`, `get_world_enabled_modules` |

`asset_read` returns the file as base64 with its content type, up to 2 MiB. Above that it is refused as `invalid` and the text names the asset's address, which takes the key. There is no tool for the three document-writing routes, because document writes are the one entry `intent`.

- [ ] **Step 1:** Change the handlers and add the check to each route. Update the doc examples that call a changed handler.
- [ ] **Step 2:** Add the read entries with their descriptions, each with its route in `routes`. `document_list` takes `type`, `offset`, `limit` (default 50, at most 200), applied to the handler's list, since a world can hold thousands of documents.
- [ ] **Step 3: Write the tests.** In `agent_keys.rs`: `a_key_reads_a_document_of_its_world` (200); `a_key_of_one_world_cannot_read_another_worlds_document` (403, and the same body for an id that does not exist); the same pair for an asset. Tool tests: a `does` and a `refuses` per entry. For each entry that takes an id, the refusal is an id of a second world the same GM runs: `reason == "not_found"`.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests`, `pnpm docs:check-rust-examples` pass.
- [ ] **Step 5: Commit** with subject `feat: programs read a world's documents, assets, members and settings`.

### Task 15: The write entries, assets included

**Files:**
- Modify: `src/server/src/agent/route_tools.rs`, `src/server/src/commands/list.rs`, `src/server/src/http/assets.rs` (split `upload` and `replace`)
- Create: `src/server/src/commands/tests/routes.rs` (declared in `commands/tests.rs`)
- Test: `src/client/core/src/e2e/tools/{world,assets}.e2e.test.ts`, `src/server/tests/agent_door.rs`

**Interfaces:**
- Produces: `pub(crate) async fn store_upload(state: &AppState, user: &AuthUser, world: Uuid, file: IncomingFile) -> Result<Asset, AppError>` and `replace_file(state, user, asset: Uuid, file: IncomingFile) -> Result<Asset, AppError>`, with `IncomingFile { name: String, content_type: String, bytes: Bytes, folder_id: Option<Uuid>, tags: Vec<String> }`. The multipart handlers parse and call these, so checks on broken or unknown files hold for both callers.

| Tool | Handler or function |
|---|---|
| `asset_upload`, `asset_replace` | `store_upload`, `replace_file` |
| `asset_upload_start`, `asset_upload_finish`, `asset_upload_cancel` | `create_session`, `complete_session`, `abort_session` |
| `asset_update`, `asset_bulk`, `asset_reconvert`, `asset_delete`, `asset_folder_delete` | `mutate::patch`, `bulk`, `reconvert`, `delete`, `delete_folder` |
| `member_add`, `member_remove`, `invite_create`, `invite_revoke` | the four route handlers |
| `capability_defaults_set`, `capability_requirements_set`, `contracts_set`, `schemas_set`, `world_modules_set` | the five `set_world_*` handlers |

`asset_upload` and `asset_replace` take the file as base64, at most 2 MiB once decoded. A larger one goes through an upload session: the program calls `asset_upload_start`, sends the chunks with plain `PUT` requests and its key to the address the answer names, and calls `asset_upload_finish`. Chunks do not go through a tool, because each is 8 MiB.

Every entry here has `DryRun::NotApplicable` except `asset_folder_delete`, which deletes a document. Their descriptions say so, and also that a backup does not hold assets, members or invites.

**Every route is accounted for.** An entry of kind `Route` names its method and path in `routes`. The test file holds `LEFT_OUT: &[(&str, &str, &str)]`: method, path and the reason, one row for each route with no entry on purpose. These are the pages, the socket, the door, health, config, debug, login, logout, setup, account, `/api/me` and its children, users, admin, world list, create, delete, export and import, invite accept, member avatar, installed module files, the agent keys, and the three routes that write documents (`intent` does that). The chunk upload of an upload session is there too, with the reason that a program sends it with plain requests. The routes that exist are read from the source text of `http/mod.rs` (`include_str!`): each `.route(` call gives its path, and the method names inside the call give the methods.

- [ ] **Step 1:** Split the two upload handlers. `cargo test -p shadowcat assets` passes with no test edited.
- [ ] **Step 2:** Add the entries, each with its route in `routes`. Run one small and one 10 MiB upload once, by hand, with a key.
- [ ] **Step 3: Write the tests.** Tool tests: a `does` and a `refuses` per entry (`asset_upload` refuses a file whose bytes do not match its type; `member_remove` refuses the last GM if the route does; `world_modules_set` refuses a module that is not installed). In `agent_door.rs`: `a_large_file_goes_through_an_upload_session_with_a_key`. In `commands/tests/routes.rs`: `every_route_has_an_entry_or_a_reason`: the routes read from the source equal the routes of all entries and `LEFT_OUT` together, none is in both, and none is named that does not exist; and `the_reader_sees_every_kind_of_declaration`: on a short text with one method, two chained methods, a call over several lines and a layer, it gives the five pairs. Add a route to `http/mod.rs` for a moment, see the first test name it, and take it out.
- [ ] **Step 4: Verify** as in Task 14, Step 4. `cargo test -p shadowcat commands` passes too.
- [ ] **Step 5: Commit** with subject `feat: programs manage a world's assets, members and settings`.

### Task 16: Describe the shape of a document

**Files:**
- Create: `src/server/src/data/engine/shapes.rs`
- Modify: the engine types under `src/server/src/data/engine/` (derive `JsonSchema`), `src/server/src/commands/list.rs`, `src/server/src/agent/tools.rs`
- Test: `src/server/src/data/engine/tests.rs`, `src/client/core/src/e2e/tools/agent.e2e.test.ts`

**Interfaces:**
- Produces: `pub fn engine_shape(doc_type: &str) -> Option<schemars::Schema>`, a match beside `normalize_engine` with the same arms.
- Produces the `Agent` entry `describe_shapes { doc_type?: string, command?: string }`. With neither, it returns the names of all engine document types and commands. With `doc_type`: `{ document, engine, system }`, where `document` is the shape of `Document`, `engine` comes from `engine_shape`, and `system` lists what the world's enabled modules declared for that type (`world_schema_declarations`). With `command`: that entry's input and result shapes.

- [ ] **Step 1:** Derive the shapes and write the match. A type with its own check in `normalize_engine` (`validate()`) states the rule in the field's doc comment, which becomes the description in the shape.
- [ ] **Step 2: Write the tests.** `every_engine_type_has_a_shape`: for each of `ENGINE_DOC_TYPES`, `assert!(engine_shape(t).is_some(), "{t}")`. `a_described_token_is_accepted` in the tool suite: `describe_shapes` for `token` returns the required fields; a token built from only those is accepted by `intent`. `refuses: an unknown type` → `reason == "invalid"`. A world with a module that declares a schema shows it under `system`; one without shows an empty list.
- [ ] **Step 3: Verify.** `cargo test -p shadowcat engine`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests` pass.
- [ ] **Step 4: Commit** with subject `feat: a program can ask what a document or a command looks like`.
