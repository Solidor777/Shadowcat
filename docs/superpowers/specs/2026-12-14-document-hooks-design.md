# Document hooks: design

Status: draft, waiting for the owner's approval. Nothing is built.

## What and why

Modules and systems can hook into every document change: before and after a create, an update and a delete, for every document type. A "before" hook can change the data, or stop the change. The owner's example: a module automatically changes system data while it is being updated.

Decided by the owner:
- "I will want pre create, post create, pre update, post update, pre delete, and post delete, for every document type."
- "Before" hooks run on the server and see every change, including the ones the server makes itself (traps, combat turns, token moves).
- Authors write only JavaScript or TypeScript, never Rust. Rust is for the core server: it saves documents and calls the hooks.
- Hooks can also be invoked from JavaScript.
- The combat events, the chat-send hook and the crashed-listener hook stay, for any not covered by these hooks. None is covered today; chat-send runs before a document exists.
- The unused `intent-submit` and `inbound-event` pipelines go away.

## Goals, non-goals, anti-goals

Goals: one set of names and calls on the server and in the browser; a save with ordinary hooks feels instant; one broken module never stops the table.

Non-goals: file, network or clock access for server code; a hook that edits other documents while a save is in progress; hooks on things that are not documents, such as pings, cursors and sounds.

Anti-goals: authors needing a compiler other than their normal JavaScript build; a hook becoming a way around walls, permissions or the chat sanitizer.

## Approaches considered

1. Compiled WebAssembly modules, as validators work today. Fastest. Turned down by the owner: authors must not need Rust.
2. **JavaScript, run by a small engine (QuickJS) inside the existing sandbox. Picked by the owner.**
3. Rules in the manifest, no code. Too limited.

Browser-only "before" hooks were also offered and turned down: they miss changes the server makes.

## What an author writes

`module.json` gains one field, `"server": "server.js"`: a single bundled file with no imports at run time, loaded once per world.

```ts
export function register(ctx: ServerModuleContext) {
  ctx.hooks.on("document:before-update", (e) => {
    for (const change of e.changes) {
      if (change.path === "/engine/resources/hp/current" && e.cause === "trigger" && change.new < change.old) {
        change.new = change.old - Math.floor((change.old - change.new) / 2);
      }
    }
    return e;
  }, { docType: "combatant" });
}
```

The example halves trap damage. A trap changes a tracked combat resource on the combatant document; it cannot change HP that lives only on an actor's sheet. A hook for sheet edits would watch `/system/hp` on `actor`.

| Hook | Runs | Can do |
|---|---|---|
| `document:before-create` | server | change the new document, or stop it |
| `document:before-update` | server | change, add or drop field changes, or stop it |
| `document:before-delete` | server | stop it |
| `document:after-create`, `-update`, `-delete` | server, once per change | ask for follow-up changes |
| the same three "after" names | every browser that may see the document | display only |

- The event carries the document's id, type and name, the author's user id and world role, the cause, the changes (or the new document), and `e.document()`, which fetches the stored document only when asked.
- `cause` says what made the change: `edit`, `move`, `combat`, `trigger`, `chat`, `template`, `audio`, `door`, `placement` or `hook`. The server does not record this today (a sheet edit, a token move and a chat send look the same), so each place that saves must pass it along.
- `e.stop("reason")` refuses the whole save. For an edit, move, chat message or combat step, the person who asked sees the reason. For a change nobody asked for directly, such as a trap, the GM gets a chat notice.
- The "before" hooks are `mutate` hooks whose payload carries the stop, the same shape as `chat:composer-send`.
- Moving a document to another folder or scene is a separate operation in the server. Hooks see it as an update event with a read-only `move` part (from, to). A hook can stop it but not redirect it.
- Deleting a document that contains others, such as a scene, fires the delete hooks for each document that goes with it, all before anything is removed. Any one can stop the whole delete.
- Embedded documents, such as an item inside an actor, are part of their parent's change. The event lists which embedded documents it touches, with their types, and `docType` matches those too.
- `on` gains a `docType` option, on both sides.
- `defineHook`, `on`, `emitInfo`, `emitMutate` and `emitCancel` work on the server exactly as in the browser, so a damage system can offer its own "before damage" hook to an armour module.

## How it works

1. A change reaches the step in `apply_intent` where validators run today, before the database transaction opens. That step covers only creates and system-data updates now; it grows to cover every kind of change.
2. The server checks that the person may make the **original** change. Deletes and folder moves are checked only inside the transaction today, so the same check functions are called here too. A refused change never reaches a hook.
3. Hooks run in priority order, then module id order. The server calls each listener on its own, so a fault belongs to one module and the rest still run. Each sees the result of the one before.
4. The server checks the **result**: size, structure, declared schemas, containment, and the protected fields below.
5. It saves and broadcasts as now. The browser that made the edit may briefly show its own value until the server's answer arrives.
6. "After" hooks wait in a queue per world and run when the whole action is finished. A combat step or a move can save several times under one lock, and the queue runs after the last. Their follow-up changes are saved as a new change with the cause `hook`, which runs hooks again, at most four levels deep. Deeper is dropped and logged.
7. A follow-up carries the id of the person whose action started it, plus a new server-only origin. If the document changed in the meantime, the follow-up is dropped and logged with the module's name.

**Must be built first:** audit item 1 (the browser matching server replies to edits by id). Today it matches by author, in order, so a follow-up would be mistaken for the answer to that person's next edit.

Hooks run under the world's own save lock, as validators do. A slow hook delays that world, not others.

A hook's own changes to the document do not need the person's permission: the GM allowed the module, and the module acts for the table. Today the permission check can only be skipped for a whole save, which would also waive it for the person's own part. So each change is marked as the person's or a hook's, and only a hook's is exempt. This is the most security-sensitive part of the build. Hook changes can never touch the fields in the next table.

| A hook may never change | Why |
|---|---|
| owner, permissions, scope, id, type, template link and snapshot | who may see or edit stays with people and the server |
| a token's position, level or scene | walls and movement limits were checked already; it can stop a move |
| chat text, rolls and audience | the sanitizer and dice are the server's; it can stop a message, or change its module data |
| combat clock and turn history | the clock is worked out as a whole; it can stop a step |

World creation, world import and the server's own settings setup do not run hooks.

### The engine

- One JavaScript engine per open world, shared by that world's modules, the same trust as modules sharing one browser page. This is what lets one module's hook call another's directly. It uses about 1.3 MB and is kept between saves.
- The server ships one QuickJS file (639 KB, MIT licence) and runs it in the existing `wasmi` sandbox. Inside it, modules get `HookBus` from `@shadowcat/core` for their own hooks and for calling each other. For the document hooks, the server asks the engine once which listeners exist, then calls them one by one. It can therefore skip document types nobody listens to.
- The sandbox builds a fresh instance for every call today. Keeping an engine alive between saves is new work.
- `server.js` is not served to browsers. Today any signed-in user can fetch any file in a module's folder.
- No clock, randomness, files, network or timers. Promises work, but only over work already in hand.
- Module variables may be lost at any time, because an engine can be thrown away. Anything worth keeping belongs in a document.

### Limits and faults

The speed test shows today's work limit does not fit JavaScript: it would stop a harmless 1,000-step loop. Two limits replace it:
- the engine's own check-ins (one per about 5,000 loop steps), which a hook's try/catch cannot swallow
- a higher limit on raw work, for long built-in calls

Starting values: 20 check-ins for one save across all hooks, and 16 MB of engine memory. Twenty check-ins is about 100,000 simple loop steps. It measured between 7 ms (an empty loop) and 102 ms (a loop doing arithmetic) at the fast build setting, about double at the product's.

When a hook throws or runs over a limit, its changes are dropped, the fault is logged with the module's name and the crashed-listener hook fires, as in the browser. The save goes on with the remaining hooks. After five faults in a row, that module's server code is turned off for the world and the GM is told in chat. Validators do this now, but only when a fault refuses the save, so that part is rebuilt. If the sandbox itself breaks, the engine is thrown away and rebuilt.

### Speed (measured on this PC, reused engine, hook returns only its changes)

| Document size | Product build setting | Sandbox built for speed |
|---|---|---|
| 1 KB | 0.6 ms | 0.4 ms |
| 20 KB | 10 ms | 6 ms |
| 200 KB | 97 ms | 55 ms |

So the event carries only the change, the document is fetched on request, and only the sandbox's own crates are built for speed, which costs about 0.2 MB of program size. A world whose modules declare no hooks for a document type skips all of this.

## What this replaces

- **Validators.** A "before" hook can refuse a change, sees more and needs no Rust. Recommended: remove the validator manifest field, the guide, the Rust example and the compiled-code path, and keep the sandbox's limits, opt-in, fault counter and refusal message, which hooks reuse.
- **The `ctx.use` pipelines** in the browser and their documentation.

## Tests that prove it

- A trap lowers a combatant's tracked HP and a hook halves the loss before it is saved: no browser ever receives the full loss.
- A hook adds a change the person may not make themselves: it is saved. The person's own forbidden change in the same save is still refused.
- A follow-up change arrives while the same person has an unanswered edit: that edit is not lost.
- Each of the six hooks fires once on the server for a sheet edit, a trap, a combat step, a chat message and a template update.
- A hook cannot change any protected field, for every row of the table above.
- An endless loop, endless recursion and a memory hog each end within the limits, and the save still goes through.
- A module's hook calls another module's hook and gets the changed value back.
- With two browsers open, an "after" hook's follow-up change happens once.
- One TypeScript example module, built with the normal module build.

## Questions for the owner

1. **Should validators go, replaced by "before" hooks?** Recommended: yes. It removes the only thing that makes authors write Rust.
2. **When a hook crashes or takes too long, should the save go through without it, or be refused?** Recommended: go through, so a broken module cannot freeze the game. The cost: a rule that module enforces is skipped for that save.
3. **Does a GM turn on a module's server code separately, as validators work now?** Recommended: keep the separate switch, off at first, labelled in plain words.

## Left to the builder

Exact type names, how the engine file is updated, how the document fetch is passed across the sandbox, and how a save that races another change re-runs its hooks (re-run once, then report a conflict).
