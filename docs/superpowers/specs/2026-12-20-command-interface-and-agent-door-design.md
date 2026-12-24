# Command interface and agent door: design

Status: written from the owner's answers in the 2026-12-20 design conversation. The owner approved it on 2026-12-21. Nothing is built yet.

## What and why

Every operation a user or a GM can do can also be done through tools: by an agent, by a script in any language, by a module, and by the tests. The owner's words (2026-12-14): "every operation a user or gm can do can also be done through tools / interfaces to allow for scripting, modding, and mcp tools for agents. I imagine this can be re used for the tests."

The owner's example of use: "if I was running a world on my local computer, then opened [an agent in a terminal], and asked it to port some effects from a book I had purchased to my local world". No browser tab is open in that example.

The agent door speaks MCP (the Model Context Protocol, an open standard for giving agents tools). It is part of the Rust server, not an add-on.

## Three projects, one interface

The conversation grew into three projects. The owner accepted this order. Each later project gets its own design. This document designs project 1 in full and fixes the parts of the interface that projects 2 and 3 depend on, so the interface is designed once.

1. **This document: the command list and the agent door in the Rust server.**
2. **A server home for module JavaScript:** hooks and module commands, in a separate isolated JavaScript server that the Rust program starts and watches.
3. **Open-ups and moves:** combat opened with hooks, effects split between Rust and module code, seeded conditions and factions moved to a default module, hard-coded rule words turned into settings.

## Decided by the owner

Each line is the owner's pick or the owner's words from 2026-12-20.

- The Rust core is system-agnostic. "It assumes nothing about how a game is played. It just manages data, and responds to commands that modify that data or request new data." Things tied to a game system, and every UI surface, are modules.
- "Everything should run on the server by default. But not everything on the server needs to be in the rust backend."
- Rust serves the JavaScript server and the clients. "It does not reach into the javascript and call javascript commands." Hooks are allowed: Rust says it is about to process something, JavaScript hands data back, Rust processes it.
- Tools come in two groups: server tools that need no browser tab, and tab tools for things that only exist in a tab.
- There is one core command interface. UI modules and agents call the same commands. Modules can supply extra tools.
- Only the GM runs agents for now. The agent acts as the GM who created its key. A key belongs to a user and works only in a world where that user is the GM.
- People can connect and change a world from a terminal, with no browser tab open.
- "The hooks and tools should be exposed for other things, like python scripts as well, so people can make tools and tests with them."
- An outside program with a GM key may answer a "before" hook, under a time limit. A program that keeps missing the limit is switched off.
- Safety for an agent is a dry run and a backup. There are no approval prompts.
- Undo is a transaction stack in the browser session. "When we are about to modify something, we start the transaction, mark the object in the transaction, make the change, then mark the object as done transaction. Updating a document should transact automatically." One document changed is one transaction; a bulk call is also one. Undo and redo use the same stack, with a history of the 100 most recent items to jump through. A new change after an undo clears the redos.
- The stack is each person's own, for players as well as GMs, under their normal permissions. It "doesn't need to persist if you refresh the page".
- "When an agent is working outside a browser session, and it wants to do something risky, it can use backups instead."
- Backups are "a core functionality handled by the server. The user (or agent) requests backups and gives the server the scope. The server then saves them." The scope is a world, a document or a group of documents. They can be "browsed, named, and tagged, just like assets." A backup is one document; a checkpoint is a list of backups. They are files on the machine the server runs on.
- Three kinds of backup are apart. A world backup holds the world's documents and no settings. A server backup holds "documents in the server, nothing more": those of every world. "Settings back up should be separate": a world's settings, its enabled modules and its permission settings, and for an admin the server's own settings.
- "Keys should not be restored with a restore, or a backup." Working keys keep working. Accounts, passwords, members, invites and uploaded files are left alone by every restore.
- The program makes no full copy of the server, in the browser or from the command line. To be safe against a dead disk, a person stops the server and copies its folder.
- Several documents can be picked in the browser for one backup.
- A password change revokes the user's agent keys. The key screen's paste line and the setup guide may name Claude Code.
- The first project includes a new kind of test with no browser. Every tool gets a test as it is built.
- The interface is built as one list that everything comes from (approach A below).
- Passing a call along is inside the rule that Rust does not call JavaScript commands: an agent's call to a tab tool, and later a browser's call to a module command. A client made the call and Rust only carries it. Rust never starts such a call itself.
- The no-browser tests move into the push gate.
- A new gate script fails when a command in the list has no test.
- The plan runs native: one session builds it phase by phase, with one full review at the end.
- Combat stays in Rust as the shipped default and is opened up. Rolled initiative is the default. "We would still need to expose direct setting of turns."
- Effects: Rust keeps the plain timer; module TypeScript on the server owns what an effect does; two hooks join them, one before the countdown and one after.
- The JavaScript server is a separate process that Rust starts. One click starts everything. It is isolated in two layers so it reaches the computer only through Rust.

## Goals, non-goals, anti-goals

Goals:
- One list of commands. The browser's messages, the agent's tools, the generated TypeScript types and the reference docs all come from it.
- Adding an operation without its tool is a build error.
- An agent or script can do GM work in a world with no tab open.
- A bad agent run is cheap to fix, with a backup.
- Anyone can undo and redo their own changes in the browser.
- A tool behaves exactly as the same operation does from the browser, because both run the same code.
- Test-only code leaves shipped builds.

Non-goals for project 1:
- Agents for players. The door is built so that this is one rule change later.
- Server admin work through the agent door (creating worlds and accounts, server backups, the server's own settings, certificates).
- Module code on the server, hooks, and the JavaScript server. Those are project 2.
- Moving any feature out of Rust. That is project 3.

Anti-goals:
- A second list of tools kept in step with the first by hand.
- A tool that can do what its user could not do in the browser.
- A key that can change its own account's password or make more keys.
- A save that waits on a browser tab.

## Approaches considered

- **A. One list, and everything comes from it. Picked by the owner.** The existing message list grows into the command list. Modules add entries at run time.
- **B. A hand-written tool layer on top of the existing messages and routes,** with a check for gaps. Quickest. Turned down: two lists to keep in step, and module tools would need a second mechanism.
- **C. A few general tools** (read, write, search, send a raw message). Turned down: an agent must know the internals, nothing describes what an operation needs, and modules have nowhere to add tools.

For who the agent is, three choices were offered: the agent acts as an existing user (picked), the agent is its own seated member, or any local program is trusted as GM. For safety, three were offered: nothing extra, dry run and undo (picked), or approval prompts in the browser. The owner later moved undo into the browser session and gave agents backups in its place.

## How things work today (read in the code)

- `ClientMsg` in `src/server/src/ws/protocol.rs` is one Rust enum with 42 kinds. It is tagged on `type`, and its TypeScript types are generated by `ts-rs` into `src/types/generated`. It has doc comments but no machine-readable input shapes.
- Some requests get a reply matched by `request_id` (`CombatResult`, `PathResult`, the error kinds). Many get none on success: for `Intent`, `SendMessage`, `EditMessage`, `DeleteMessage`, `RecalcRoll`, `DrawTable`, `ToggleDoor`, `PlaceEffect` and `PresentNote`, success is only the broadcast `Event`.
- The handlers are arms of one loop in `handle_socket` (`src/server/src/ws/conn.rs`). They answer through a per-connection channel, and the per-recipient filter runs in the egress task.
- Document writes exist twice: the `Intent` message, and web routes that create, patch and delete a document and return the stored command.
- Document changes go in as an `Intent` carrying operations. Each applied change is stored as a `StoredCommand` in `world_events.command_json`, with the author and the old value beside the new one.
- `Operation::invert` builds the reverse of an operation. Nothing calls it. A set that created a new key inverts to a set of `null`, not to a removal. `Repository::apply_command` is documented as the trusted path for undo and replay; it skips the capability, schema and size checks and still runs the engine-body check. Nothing in production calls it either.
- Other operations live on web routes in `src/server/src/http/mod.rs`: reading documents, assets, members, invites, enabled modules, and the admin and account routes. World export is an admin route.
- A person logs in with `POST /api/login` and gets a session cookie. `AuthUser` reads it, and `AdminUser` wraps `AuthUser`. There is no key or token for programs. A server admin is treated as GM in every world (`permission_context`).
- A suite with no browser already exists: 13 test files in `src/client/core/src/e2e` start `test_server` and speak the WebSocket protocol. It runs in CI only.
- `AppContext` in `src/client/ui-kit/src/appContext.ts` (about 75 members) is what UI modules call in the browser.
- Ten combat messages exist. None sets the turn to a chosen combatant. A GM can already write a combat document's fields directly, but a direct write runs none of the turn steps.
- Backups cover the whole server and are admin-only. There is no dry run.

## Project 1 design

### The command list

Each command is declared once in Rust. An entry holds:

- a name, in lower case with underscores (`combat_advance`);
- a one-paragraph description written for an agent;
- the input shape and the result shape, generated from the Rust types;
- whether it changes things;
- where it runs: on the server or in a tab;
- whether it supports a dry run.

The existing `ClientMsg` kinds are the starting entries. Each kind's fields become a named type so a shape can be generated from it. A build error results when a kind has no entry. The mechanism (a macro, or a function with one arm per kind) is the builder's choice.

Seven kinds are connection plumbing and are marked as such, not offered as tools: `Hello`, `ResyncRequest`, `TimePing`, `Pong`, `Unsubscribe`, `SceneSubscribe`, `SceneUnsubscribe`.

The permission checks do not move. Each entry owns its handler as a function, and both the socket loop and the agent door call that function. The handlers are pulled out of the loop in `handle_socket` to make this possible. An agent sees results filtered exactly as that GM's own connection would.

Document writes are one entry. The agent's write tool runs the `Intent` path and takes the real operations, old values included, so the server's check against overwriting someone else's change stays real. The web routes that write documents stay for the callers they have. Project 1 adds no simplified "set fields" tool.

Operations that live on web routes today get entries too, and keep their routes. In scope are the routes a GM uses inside a world: reading and querying documents, the world snapshot, assets and asset folders, members, invites, capability defaults, enabled modules and schemas. Out of scope are the admin routes (world export among them), account routes (password, profile, avatar), login, logout and setup. Some of these routes carry no world in their path; the server finds the world from the document or asset before it checks the key.

The list is also open at run time. An entry can be added while the server runs, with the same fields. Project 1 uses this for tab tools. Project 2 uses it for module commands. The browser reaches a run-time entry through one new message, "call a command", that names the entry and carries its input.

### Results and errors

Every tool call has an id. While it runs, the server collects each command it causes. A call that changes documents returns the commands it caused: their sequence numbers and operations. A call that has a matching reply today returns that reply too. A read returns its data. A refusal comes back as a tool error that carries the typed reason the server already uses (`forbidden`, `conflict`, `invalid`, `paused` and the per-feature error kinds). Large results are cut to a stated size with a way to ask for the rest; the builder sets the size.

### The agent door

- The server answers MCP at one path on its normal address and port, using the standard's HTTP transport. The path follows the route-prefix rule.
- The path names the world. One connection works in one world.
- The program sends its key in the `Authorization` request header. The server does not offer the standard's optional sign-in flow, only the key.
- A connection joins the world's room as the key's user, so the session pause, eviction and every permission check apply as they do to a tab.
- An agent connection has its own rate budgets, the same size as a tab's, so a long import does not use up the GM's own.
- An agent connection alone does not show the GM as online. The roster shows an agent mark.
- The connection lists the server tools, and the tab tools when a tab of that user is open in that world.
- It works with no tab open.

### Keys

- A user creates a key on their own settings screen. It is shown once, with one line to paste into a terminal.
- The server stores only a hash. Keys can be listed (with the last time each was used) and revoked.
- A key works only in a world where its user is the GM. Everywhere else the server refuses it. A GM who is demoted or removed loses the connection through the existing eviction count.
- A key cannot call the account, admin, login or key routes. Keys get their own check, separate from `AuthUser`, and only the routes in the command list accept one.
- A server admin is GM in every world, so an admin's key works in every world.
- Failed keys are rate-limited as failed logins are.
- Over plain HTTP a key is accepted from any address, as logins are (owner ruling, 2026-09-29). The hosting docs say a key sent over plain HTTP can be read on the network.

### Server tools and tab tools

Server tools are the server entries of the list.

Tab tools are entries that a browser tab registers when it joins: the core client registers its own, and a UI module registers more through `ModuleContext` with the same fields (name, description, input shape, a handler). When an agent calls a tab tool, the server passes the call to one tab of the key's user and passes the answer back. Rust starts none of these calls itself: it relays a call the agent made, as it relays a ping. The owner confirmed this reading of the rule.

- With several tabs open, the call goes to the tab that was focused most recently. A call can name a tab from a "list tabs" tool.
- With no tab open, the call fails with an error that says a tab must be open.
- A tab gets an id when it joins and tells the server when it gains focus. Both are new messages.
- A tab tool has a time limit. A tab that does not answer in time produces an error, and nothing on the server waits on it.
- Tab tools never save through a side path. A tab tool that changes the world does it by sending ordinary commands.

Which tab tools ship first: every `AppContext` operation that does more than send a server message (open or close a panel, open a document's sheet, change the viewed scene, read or set the selection), plus "what badges does this token show", which replaces a test-only attribute. The builder lists every `AppContext` member and sorts each into: already a server command, a tab tool, or not an operation. A member that fits none of these comes to the owner.

### Dry run

Any command that changes documents can be called in a check-only mode. The server runs every check the real call runs and reports what would change, or the refusal. It saves nothing, sends nothing to other clients, and starts no follow-on work (no link fetch, no sound, no trigger). Commands that change no documents (a ping, a ruler update) report that a dry run does not apply.

- Every command that changes documents supports it. None is left out.
- Where the result depends on a roll (a dice roll, a table draw), the report says so, because the real call will roll again.
- A dry run of a move returns the route and where it would stop.
- Follow-on work is named in the report, not started.

### Undo and redo

The stack lives in the browser tab and is gone after a reload. It remembers which changes were the person's own, in order. The server does the putting back, because it already keeps the old values of every change and a full copy of everything deleted.

- Every change to documents that a person makes in the tab is one item once the server confirms it: ordinary changes (`dispatchIntent` on the world session), moves (`moveRequest`), opening a door, placing a module's effect, and accepting a portal. Callers do nothing. A refused change leaves no item.
- One call is one item, however many documents it changes. A token move is one item, with the movement it spent in combat.
- **Undo restores.** It names the item's change; the server checks that this person made it, and puts back what that change touched, as it was when the change began. Other parts of the same document that someone has changed since stay as they are.
- **It is not refused because of someone else's work.** When another person has since changed the very same field, it is put back all the same, with a warning. When a document that was changed is gone, that part is skipped, with a warning.
- **One exception: a player's token that someone else has moved since.** As soon as someone else, such as the GM, moves the token, the player's earlier moves of it leave the player's undo list, redos included. If the player presses undo before their tab knows, the token stays, a message says why, and the item leaves the list. A GM's undo still puts the token back.
- **In a list, only the entries the change added, removed or altered go back.** Entries that others or the server added since stay.
- **Undoing a creation** removes the document when the person may delete it, or still owns it and nobody else has changed it or put anything in it. Otherwise it stays, with a warning.
- **A document that is no longer valid as it was is left out,** with a warning, and the rest goes back. A deleted scene comes back with its explored areas.
- **Then it checks that the data is valid.** A link in a restored document that points to something gone gives a warning, and the undo stands. Warnings name nothing the person may not see.
- **Redo** takes back the undo in the same way, so it too brings back exactly what was there.
- Undo and redo spring no trap and fire no other region trigger. Undoing a move gives back the movement it spent; redoing it spends that again. This holds for players and GMs alike. A player's token can only go back to where that player's own move began, so undo is no way through a wall. It waits for the player's turn wherever moving does, and it follows the lock on turning. Movement is given back only while the turn it was spent in lasts.
- What the server did because of a change, such as trap damage, is not the person's change and stays.
- The person's rights are those of the moment. Undo is refused when they may no longer make such a change, or while the session is paused, and the item stays. A passing fault leaves the item too. The server lets a person name only their latest 100 changes.
- Neither undo nor redo adds an item. A new change after an undo clears the redos.
- The history holds the 100 most recent items; the oldest drops off. It lists them with a short name ("Moved Goblin", "Added 50 effects") and marks the current point. Choosing an item undoes or redoes, one at a time, up to it, and stops at the first refusal.
- Editors that save on every key press (level names and heights, lights, sounds) save once, when the person leaves the field, so an edit is one item.
- Changes the page makes on its own, such as creating a first scene, do not enter the stack.
- Chat, dice, the combat clock, sounds and template merges stay off the stack, and so does work on files in the asset browser. Combat keeps its rewind and merges keep their revert.
- Undo and redo have the usual shortcuts (Ctrl or Cmd with Z, Shift with Z, and Y), buttons that work by touch, and the history list. Text fields keep their own undo.
- Three tab tools, `undo`, `redo` and `history`, let an agent use an open tab's stack. What an agent does through the door is on no stack; it uses backups.
- A restore is on no stack; the backup made before it takes it back. Older items stay, and an undo of one warns where something else is there by now.

### Backups

Backups are a core job of the server. A person or an agent asks for one and names its scope; the server saves it.

**The two things**
- **A backup** is one document as it was at one moment, with the items embedded in it.
- **A checkpoint** is a list of backups made together. Backing up more than one document makes a checkpoint. So does backing up a document that has child documents, such as a scene with its tokens and walls.

**Where they are**
- They are files on the machine the server runs on, in the server's backup folder, with one folder per world. The backup browser shows what is in that folder.
- The files hold everything about a backup or checkpoint: the data, name, tags, scope, who made it, when, and whether the server made it by itself. Nothing about them is kept in the database.
- A checkpoint is packed into one file, because thousands of small files take minutes to write. File names are legal on Windows, macOS and Linux whatever name a person types.
- A checkpoint is complete or it is not there: its documents are written first and the file that makes it count last.

**Scope**
- One document, a group of documents, all documents of one type (scenes, actors, items and so on, with the types modules add), the whole world, or the world's settings. An admin can also back up the documents of every world.
- A checkpoint records what it covered.
- Settings are what the Game settings and Modules screens change, and the permission settings. They are in a settings backup and in no other. Factions, conditions, chat channels, the music that plays and a scene's own overrides are documents.
- A settings backup that an admin makes in the browser also holds whether port forwarding is on, the one server setting that can be changed in the program.
- A server backup is one world checkpoint in each world, joined by one id. So the same code saves, lists and restores it.
- All documents of a checkpoint are read at one moment.
- Backing up one document that has not changed since its last single backup saves nothing new.

**In the page**
- **Settings** has a "Backups" section with three parts: "World", where the GM backs up the whole world or all documents of a chosen type; "Settings"; and for an admin "Server". Each has "Back up" and "Restore".
- **A document's right-click menu** has "Back up", wherever that document is listed, and "Restore", which opens the browser filtered to that document's saved versions, whichever checkpoint they came from.
- **The backup browser** is a panel like the ones for assets and scenes. It shows checkpoints first, as folders that open on demand, and single backups beside them. It searches and filters by name, tag, type and scope, shows a saved document read-only, and renames, tags, restores and deletes. Restore asks first and says what will be put back. Settings backups show only under their own filter. "New" lets the GM pick several documents for one backup.

**Who:** the GM of the world, or the GM's agent. A server backup, and the server's own setting, are for an admin signed in with a password, and no agent key reaches them. A GM can open and restore their world's part of a server backup, and not delete it. Nothing inside a backup is filtered out, whispers included. The owner accepted this; a module may add a view that filters.

**Restoring**
- One backup, some of the backups in a checkpoint, or a whole checkpoint can be restored.
- Restoring documents puts each one back as it was saved: a changed one is set back, and a deleted one is made again. Everything else is left alone, documents made since included. It reaches open tabs as ordinary changes.
- Restoring a whole world checkpoint makes the world's documents, chat included, what they were, so documents made since are removed. Settings stay. It too reaches open tabs as ordinary changes, in several steps when it is large; nobody reloads and the server does not restart. Chat that comes back rolls no dice and shows no bubbles.
- Restoring settings puts back the settings, the enabled modules and the permission settings, and open tabs load or unload modules. The active scene and the pause stay as they are. A module that is not installed any more is left out and named.
- Restoring a server backup restores each world in turn. A world made since is left alone. A world deleted since does not come back, because its backups went to the trash with it.
- Every restore first makes a backup or checkpoint of what it is about to change, so it can itself be taken back.
- Asset files are not copied. Accounts, passwords, members, invites and agent keys are in no backup, and no restore touches them.

**Automatic checkpoints:** before any single call that changes or deletes more than 100 documents, the server makes a checkpoint of those documents. Restoring it puts back what that call did and leaves everyone else's work alone.

**Deleting**
- A single backup and a checkpoint are deleted on their own; neither takes anything from the other.
- Checkpoints, settings backups and single backups the server made by itself are each kept up to a set number per world, oldest dropped first. One a person or an agent asked for stays until it is deleted.
- What is deleted or dropped goes to the server trash.

The agent door's instructions tell an agent to make a checkpoint before risky work made of many calls. The full copy of the server that admins could make is removed, with its command-line options, its settings and its restore at start. The hosting guide says how to copy the server's folder instead.

### Agent sessions

A session is one key at work in one world. It ends when the key is revoked, the user loses the GM role, or after 10 minutes without a call. It exists in memory only. It holds the agent's own rate budgets and the agent mark on the roster. The roster shows when an agent is connected for a GM.

### Events for outside programs

A script or a test needs to see what happened. Two ways:
- a tool that returns the events after a given sequence number, waiting up to a time limit when there are none; when the number is older than the server still holds, the tool says there is a gap;
- the existing WebSocket accepts a key in place of the cookie, so a script can follow the live stream with the documented protocol.

"Before" hooks for outside programs belong to project 2, with the rest of the hook protocol.

### New combat commands

- `combat_set_turn`: makes a chosen combatant the current one. It runs the same turn-end and turn-start steps as a normal advance (effect countdown, the history record, region triggers, the movement budget), so nothing is skipped. It does not change the order or the round. Combatants between the old and the new are not given a turn, so their turn steps do not run. It writes a history record as any turn entry does, so a rewind can return to it, and it drops any redo records as an advance after a rewind does. The GM may pick any combatant in the combat, a hidden or defeated one included: the skip rule does not apply to a direct choice.
- `combat_set_order`: sets the order directly, with no roll.
- A round still ends through the existing advance-round command.

Both are GM commands in project 1. Project 3 adds the hooks that let a game system decide who may call them and who goes next.

### Describing data shapes

An agent must know what a document looks like before it writes one. A "describe shapes" tool returns, for a document type, the shape of the part the Rust server checks strictly (generated from the Rust types) and whatever the world's enabled modules have declared for the game-system part. Until a system module declares its shapes, an agent learns that part by reading existing documents.

### Tests

- **Tool tests with no browser.** The existing no-browser suite in `src/client/core/src/e2e` gains them, using its server start-up (`server-process.ts`, `test_server`). A test sets up a world through the existing routes, makes a key, connects with a standard MCP client library, calls tools and checks the world. Each command has at least one test of a successful call and one of a refusal. That suite runs in CI only today. The owner decided it moves into the push gate, whole. Its entry in `scripts/gates.toml`, the workflow and the gate table in the project instructions change together.
- **A check that every entry in the list has a test in that suite.** This is a new gate script. The owner said yes.
- **One example in Python,** run beside that suite against the same server, to prove the door is not tied to one language.
- **Browser tests** build their world and read its state through the tools where a tool exists, in place of hand-written route calls. Admin setup stays on the routes.
- **Layout measuring stays as page code.** It measures the page and is not an operation.
- Rust tests of the handlers stay as they are.

### Test-only code leaves shipped builds

- Server (`TlsRuntime::disabled`, `PortMapRuntime::disabled`, `RoomRegistry::with_capacity`, `WsState::with_broadcast_capacity`, `SniffListener::in_flight`, `LoadedCert`'s `certified_key`): they move behind a build switch that the tests and the test server turn on. The released program is built without it. These are public functions with doc examples, and `TlsRuntime::disabled` appears in 29 files; the gate commands run with no switch today. So the examples, the gate commands in `scripts/gates.toml` and the workflow change together.
- Dock debug items (`debugApi`, `debugPoppedOutGroupPanels`, `debugPoppedOutOriginGroups`): one unit-test file uses them and no browser test does. They leave the shipped bundle and stay reachable from that test.
- `badgesForTest` and the `data-token-badges` attribute: replaced by the token-badges tab tool. The one browser test that reads the attribute calls the tool.
- `MockBackend` stays, documented as the kit module authors use for their own tests. It is already absent from the bundle, as is `flushSessionState`.

### Documents to change

- `docs/design/ARCHITECTURE.md`: the command list becomes an invariant; the new libraries join the technology table.
- `docs/site/protocol.md`: the agent door, keys, tab tools, dry run and backups.
- A tool reference generated from the list.
- `docs/TODO.md`: the "MCP commands" section is replaced by what remains.
- The codebase skills for realtime sync, combat, the client shell and server operations.

### Phases

Execution method: native.

1. Checks before building (below).
2. The command list over the existing messages: entries, descriptions, shapes, the build error for a missing entry.
3. Handlers pulled out of the socket loop; keys and the agent door with the server tools; the first tool tests.
4. Entries for the web-route operations.
5. Dry run.
6. Undo and redo in the browser, backups by scope, the backup browser, and the screens for keys and history.
7. Tab tools, module registration, and the token-badges tool.
8. The two combat commands.
9. Browser tests move to the tools; test-only code leaves shipped builds; docs and skills.

### Checks before building

Each is a short trial whose result can change the plan.

- The Rust MCP library mounts inside the existing `axum` 0.8 server and builds on the project's Rust version. Its manifest asks for Rust 1.88.
- A terminal agent connects with a key in a header. Some users report a client dropping a configured header; that report concerned servers that also offer the optional sign-in flow, which this server does not.
- Shapes generate for the existing message types, including ids and the tagged enum.
- The release binary stays under the 60 MiB gate with the new libraries. It is 26.2 MiB today.
- How long the existing no-browser suite takes on a developer machine, before it joins the push gate.

### Libraries

- `rmcp`, the Rust MCP library. Licence: Apache-2.0 in its manifest; its licence file says the project is moving from MIT to Apache-2.0. Both are on the allowed list.
- `schemars`, for generating shapes. Licence: MIT.
- An MCP client library for the TypeScript tests. Its licence is to be confirmed before it is added.

## What projects 2 and 3 take from this design

Project 2, a server home for module JavaScript:
- Module commands are run-time entries in the same list. The agent sees them as tools; the browser calls them through "call a command".
- Hooks are one protocol. The JavaScript server is its first user. An outside program with a GM key can register too. Each answer has a time limit.
- Hooks run during a dry run and are told it is one.
- Rules that run for every step or every cell are data, not hook calls.
- The JavaScript server is a separate process, started and watched by Rust, isolated in two layers: the runtime grants no file, network, environment or program access, and the operating system fences the process (AppContainer on Windows, Landlock on Linux, Seatbelt on macOS). This points to Deno (MIT) over Node.
- `ARCHITECTURE.md` section 5 rejects "Bun / Node as a server runtime — pure-Rust server; no JS on the server". Project 2 revises it.
- The 2026-12-14 document-hooks design placed a JavaScript engine inside the Rust process. Project 2 replaces that part and keeps the hook names and behaviour.
- Today's validators are WebAssembly built from Rust, which conflicts with "authors write only JavaScript or TypeScript". Project 2 settles it.

Project 3, open-ups and moves:
- Combat gets hooks for who is next, the skip rule, round end and who may end a turn.
- Effects: the countdown, the save alongside the turn change, the rewind record and notice secrecy stay in Rust. What an effect does moves to module code. This replaces decision D17 of the 2026-08-28 combat design.
- The nine seeded conditions and three factions move to a default module.
- Hard-coded rule words, such as the terrain-exempt movement tags, become settings.

## Calls made for the owner to check

1. Server admin work and account routes stay out of the agent door.
2. The world is named in the door's path; a key belongs to the user, not to one world.
3. A key works over plain HTTP from any address, as logins do.
4. (Confirmed by the owner.) A tab tool call is a relay of the agent's call, and so is the browser's "call a command" for a module command in project 2. Neither is Rust calling JavaScript on its own.
5. With several tabs open, a tab tool goes to the most recently focused one.
6. When someone else has since changed the same field, undo puts the old value back and warns.
7. Outside programs follow events through a tool and through the WebSocket with a key.
8. (Approved by the owner.) A new gate script checks that every command has a test.
9. One Python example runs beside the no-browser suite.
10. Small asset files travel inside a tool call; large ones go through the existing upload routes, which accept the key. The builder sets the size limit.
11. The tool tests join the existing TypeScript no-browser suite.
12. "Before" hooks for outside programs wait for project 2.
13. The agent's write tool takes the real operations with old values. There is no simplified write tool in project 1.
14. A tool call that changes documents returns the commands it caused.
15. A world checkpoint is made by itself before a single call that changes more than 100 documents. A restore first backs up what it is about to change. Backups leave out asset files, accounts, members, invites and agent keys, and settings have a backup of their own. Only the ones the server made by itself are dropped with age.
16. An admin's key works in every world, because the server treats an admin as GM everywhere.
17. An agent connection has its own rate budgets and does not show the GM as online.
18. `combat_set_turn` gives no turn to the combatants it passes over, and may pick a hidden or defeated combatant.
19. Every command that changes documents supports a dry run.

## Left to the builder

- How an entry is declared in Rust and how the build error is produced.
- Names of the tools, kept in step with the message names.
- How the dry run is carried out inside the save path.
- The size limits for results and inline assets, and the tab tool time limit.
- The layout of the two screens, within the existing settings surfaces.
- The build switch for test-only server code.

## Found along the way

An effect marked unreadable is still sent to every reader of its host. It is logged in `docs/OPEN_BUGS.md`. Agents make it easier to reach, because no screen creates an effect today.
