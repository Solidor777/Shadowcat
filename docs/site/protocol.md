# Wire protocol

The Shadowcat client↔server protocol: one HTTP login, one WebSocket per world
session, JSON frames both ways. This page is the frame-level map; every payload
type links into the generated reference, where the ts-rs types carry the Rust
source's own documentation.

Authoritative source: the discriminated unions in `src/client/core/src/wire.ts`
([`ServerMsg`](/api/ts/types/_shadowcat_core.ServerMsg.html),
[`ClientMsg`](/api/ts/types/_shadowcat_core.ClientMsg.html)) — the client
validates every inbound frame against these Zod schemas.

## Connection lifecycle

1. **Login over HTTP** — `POST /api/login` sets a signed session cookie
   (rate-limited per identity and per IP).
2. **WebSocket** — the client opens `/ws` (cookie carries auth; a program sends
   [an agent key](#a-key-on-the-live-stream) instead) and sends
   `hello` naming the world and its last-applied sequence number (or `null` for
   a cold start).
3. **`welcome`** — the server answers with the world id, `current_seq`, server
   time and version, the world's default capability grants, the caller's world
   role, capability requirements, UI contract declarations, and system schema
   declarations.
4. **Event stream** — from then on the socket carries sequenced events,
   request/response frames, and pushes until close or `evicted`.

## Sequencing and resync

Every mutation is a sequenced `event` (monotonic `seq` per world). The client
tracks its applied watermark (`appliedSeq`); on reconnect it sends the watermark
in `hello`, and the server replays what was missed — either as individual
events or bracketed by `resync_begin` / `resync_end` when a snapshot is cheaper.
The optimistic client keeps rendering its predicted view throughout; the
watermark is what makes rollback sound.

## Intents and events

Clients never mutate state — they send an `intent` carrying operations
([`WireOperation`](/api/ts/types/_shadowcat_core.WireOperation.html)):

- `create` / `delete` — a whole document,
- `update` — field-level changes
  ([`WireFieldChange`](/api/ts/types/_shadowcat_core.WireFieldChange.html)):
  JSON-pointer `path`, the OCC pre-image `old`, the value `new`, and an optional
  `remove: true` meaning *delete the key* (genuine absence, distinct from
  `null`),
- `move` — re-parent a top-level document: `doc_id`, the new `parent_id`
  (`null` = top level), and `old_parent_id` as the OCC pre-image. GM-only, and
  legal exactly where a `create` with that parent would be (the server enforces
  placement and folder-cycle rules); the one write path for the envelope's
  otherwise-immutable `parent_id`.

The server validates (permissions, OCC, schema), applies, and broadcasts a
[`WireCommand`](/api/ts/types/_shadowcat_core.WireCommand.html) inside an
`event` frame, or answers `reject` with your `intent_id` and a reason. The
`event` frame carries the `intent_id` of the intent that caused it, to the
command's author only. The events of a token move (`move_request`), a door
toggle, a module placement, a portal choice, a template merge and an undo carry
that request's `request_id` there. Everyone else, and any event no such request caused (a chat
send, for one), gets null. Match your own events to your own pending changes by
that id. **Broadcasts are filtered per recipient before transmission**: fields a
user may not see are stripped server-side and never cross the wire. Stripping is
the default for game state, not an absolute: where fidelity needs it, game-state
data is sent and hidden by the client's rendering (fog, redaction). Personal user
information (IP addresses, account details, credentials) is never sent to a
recipient who may not see it, whatever the cost to the experience.

## Frame catalog — server → client

Every `ServerMsg` variant:

| Frame | Purpose |
|---|---|
| `welcome` | Session bootstrap: world, `current_seq`, versions, grants, role, `role_capabilities`, contract/schema declarations, `keeps_deleted_files` (whether a deleted file goes to the server trash), `online_users` (the members with a live connection in the world, your own included) and `agent_users` (the members who have a program at work) |
| `event` | One sequenced, per-recipient-filtered command (ops batch). `author` says whose command it is. Its `intent_id` is the causing intent's id for the author and null for everyone else |
| `reject` | Your intent was refused; carries `intent_id` + reason — roll back the prediction |
| `resync_begin` | Replay window opens; `from_seq` is the first seq replayed |
| `resync_end` | Replay window closed; `current_seq` is authoritative again |
| `time_pong` | Answer to `time_ping`: echoes `client_t0` with `server_t` for clock offset |
| `ping` | Server liveness probe; answer with `pong` |
| `error` | Protocol-level error with a machine code + message |
| `search_result` | First answer to a `search` request (`hits`) |
| `search_update` | Later answers of a live search: refreshed hits whenever the result changes |
| `search_error` | Search request failed |
| `scene_derived` | One update on a subscribed scene channel (`channel`, `computed_at_seq`, opaque payload) |
| `scene_error` | Scene subscription failed |
| `asset_changed` | Out-of-band notice: an asset was `created` (new, or brought back by an undo), `replaced` (cache-bust signal), `moved` (name/folder/tags; version unchanged), `measured` (a sound's loudness correction was stored; clients only forget their cached correction) or `deleted` |
| `scene_ping` | A user's transient location ping on a scene (includes your own echo) |
| `emote` | A user's transient emote glyph over a token (includes your own echo) |
| `ruler` | A member's shared live ruler: the route they are measuring, relayed unclipped to every connection in the room, the sender's own included. Recipients always see the canonical form: a stop (`active: false`) carries no points and an active frame carries at least one. `from` is stamped by the server; `origin` is the sending connection's token, relayed as given and not verified, and the originating client drops its own frame by it |
| `vfx` | A relayed VFX one-shot at scene coords (includes your own echo) |
| `path_result` | Pathfinder answer: waypointed `path`, `cost`, `arrested` flag, and `budget_cells` — the mover's remaining movement budget in cells under an enforced combat, `null` when no enforced combat applies ([`PathResult`](/api/ts/interfaces/_shadowcat_core.PathResult.html)) |
| `path_error` | Pathfind request failed: player-presentable `message` plus a typed `reason` (`unreachable`, `invalid` or `exceeded`); `unreachable` is also what the server reports for refusals it does not distinguish |
| `move_error` | Some or all tokens of a move request were refused: `tokens` names them, `message` says why |
| `chat_error` | Chat send/edit/delete failed |
| `move_stream` | Broadcast move animation: timed position samples (empty for a glow-only recipient), per-recipient-clipped mover vision, per-recipient-admitted carried-light timeline, nullable cost ([`MoveStream`](/api/ts/interfaces/_shadowcat_core.MoveStream.html)) |
| `combat_result` | A `combat_*` intent from you was accepted; carries the committed `seq` your correlated wait resolves on |
| `combat_error` | A `combat_*` intent from you was refused; carries the player-presentable reason |
| `merge_result` | Outcome of a `merge_pull`/`merge_push`/`merge_revert` with this `request_id`: applied, or the conflict set to resolve |
| `merge_error` | A merge intent was rejected (not found, not an instance, forbidden, or stale/unknown/unresolvable resolutions carrying the fresh outcome) |
| `audio_error` | An `audio_transport` op was refused (not GM, unknown id, over cap, invalid gain) — connection-local, never broadcast |
| `undo_result` | Answer to your `undo_change`, `change_undo` or `change_redo`: `now` (the change that puts it back in its turn, or `null` when there was nothing to write) and `warnings`. See [Undo and redo](#undo-and-redo) |
| `undo_error` | Your `undo_change`, `change_undo` or `change_redo` was refused and nothing was written: `reason` and `detail` |
| `tab_registered` | Answer to `tab_register`: this connection's `tab_id` |
| `tab_call` | A program calls a tool of this tab (`call_id`, `tool`, `input`); answer with `tab_result` |
| `call_command_result` | Outcome of your `call_command` (`request_id`, `result`) |
| `agent_presence` | Out-of-band: a member's first program came (`connected: true`) or their last one left (`user`) |
| `presence` | Out-of-band: a member's live-connection count crossed zero (`user`, `online`); transitions only, the starting snapshot is `welcome.online_users` |
| `member_profile` | Out-of-band: a member's roster row (`user`, `username`, `colour`, `pronouns`, `has_avatar`), sent when they change their colour, pronouns or avatar (to every world they are seated in) and when they are seated in a world (to that world's live connections). A client adds a member it has not listed and updates one it has; avatar bytes come from the avatar route |
| `modules_changed` | Out-of-band, no payload: a GM changed the world's enabled-module set; every connection re-fetches the set and reconciles its loaded modules |
| `explored_fog_reset` | Out-of-band: a GM reset explored fog (`scene`, optional `user`, optional `level`); the receiving connection re-evaluates its `"vision"` channel; a player whose own memory was cleared (no `user`, or their own) and who can read the scene is also shown a notice |
| `scrolling_text` | Out-of-band: a region-triggered floating text over a token (`scene`, `token`, `text`, `gm_only`); a `gm_only` frame reaches GM connections only |
| `door_toggle_error` | A `toggle_door` request was refused; carries `request_id` and a `message` that is one uniform wording for a non-GM caller |
| `place_effect_error` | A `place_effect` request was refused; carries `request_id` and a `message` that is one uniform wording for a non-GM caller |
| `portal_offer` | Out-of-band: a portal region fired for a token (`offer_id`, `scene`, `token`, optional `prompt`, `options`, `gm_only`, `owner`); delivered to GM connections and, unless `gm_only`, to the token's effective owner |
| `portal_choice_error` | A `choose_portal` or `open_portal` request was refused; carries `request_id`, a `message` that is one uniform wording for a non-GM caller, and `reason` (`paused` when the session pause refused it) |
| `present_note` | Out-of-band: the GM presented a note (`note_id`, `presented_by`); carries no note content, so a recipient who cannot read the note cannot open it |
| `evicted` | Terminal: your seat or the world is gone, or your role changed; the server closes the socket. `reason` is present only for a membership change in this world: `role_changed` (reconnect to get the new role) or `removed` (do not reconnect). With no `reason`, do not reconnect |

## Frame catalog — client → server

Every `ClientMsg` variant:

| Frame | Purpose |
|---|---|
| `hello` | Join a world with `last_seq` watermark (`null` = full sync) |
| `intent` | Optimistic ops batch under an `intent_id` |
| `resync_request` | Ask for replay from a sequence number |
| `undo_change` | Put one of your own changes back, or do it again (`request_id`, `seq`, `change`) — see [Undo and redo](#undo-and-redo) |
| `change_undo`, `change_redo` | Take back, or do again, your newest change without naming it (`request_id`); for a program, the changes of its key — see [Undo and redo](#undo-and-redo) |
| `tab_register` | Offer this tab's tools (`tools`, `focused_ms_ago`); the list replaces the one sent before |
| `tab_focus` | This tab has focus now |
| `tab_result` | Answer a `tab_call` (`call_id`, `result`) |
| `call_command` | Call a command that was added while the server runs (`request_id`, `name`, `input`) — see [Calling a command](#calling-a-command) |
| `time_ping` | Clock-offset probe, sent after each resync and each server `ping`; the client takes half the round trip off the offset and keeps the best round trip of the connection |
| `pong` | Liveness answer |
| `search` | Opens a live full-text search (`limit`); `doc_types` narrows to the listed types (≤16, refused above the cap) |
| `unsubscribe` | End a live search |
| `scene_subscribe` | Open a scene-derived channel (`request_id`, `channel`); `as_user` (GM only) views the channel as that user, and `level` scopes explored-fog accumulation for the `vision` channel |
| `scene_unsubscribe` | Close it |
| `reset_explored_fog` | GM only: purge explored-fog memory for a `scene`, optionally limited to one `user` and/or one `level`; answered by the `explored_fog_reset` broadcast |
| `scene_ping` | Broadcast a location ping at scene coords |
| `emote` | Broadcast a transient emote glyph over a token you effectively own |
| `ruler_update` | Broadcast your live measured route on a scene you can read, including as a read-only spectator. At most 256 vertices, every coordinate finite and within 1e9 in magnitude. A longer list, or a non-finite coordinate (JSON carries `NaN` and `Infinity` as `null`, which the server rejects as malformed), is answered with a generic `error` to you alone. A frame with a finite coordinate beyond the bound, an `origin` token over 64 bytes, a scene you cannot read, or past your per-user rate budget (720 frames a minute) is dropped silently. The `origin` token is chosen by the client and relayed unchanged so the sending connection can recognize its own frame; `active: false` or an empty route ends the ruler |
| `play_vfx` | Fire a one-shot VFX at scene coords; rate-limited per user, spectators refused |
| `pathfind` | Request a route (`start`, `waypoints`, footprint or `token`) |
| `move_request` | Request server-executed movement of tokens (`moves`, each a `token_id` and its `path`), written as one change |
| `send_message` | Chat: post to a channel (optional actor attribution + audience). The channel must be a key of the world's channel registry; dice notation in the body may carry stat references, resolved server-side against the actor binding; a `[[asset:<uuid>\|alt]]` span renders as an image segment |
| `edit_message` | Chat: edit own message |
| `delete_message` | Chat: delete own message |
| `recalc_roll` | GM only: apply `ops` to the roll named by `message_id` and `roll_id`, re-deriving it and appending a `recalc_history` entry |
| `revise_audience` | GM only: replace a stored message's `audience` (`message_id`, `audience`) to reveal or conceal it |
| `present_note` | GM only: tell every connected member's client to open a shared note (`request_id`, `note_id`); authors no document and is relayed as `present_note` |
| `draw_table` | Draw one or more rows from a rollable `table` document, posted as one `MessageKind::Roll` message — see [Rollable tables](#rollable-tables) |
| `combat_start` | Activate a combat |
| `combat_pause` | Deactivate a combat, preserving its clock position |
| `combat_end` | End a combat (deletes it; children cascade) |
| `combat_advance` | End the current turn |
| `combat_rewind` | Step the clock back to the previous turn record |
| `combat_advance_round` | Skip to the first turn of the next round, committed as one command with a history record per turn crossed (after turns given by hand, only combatants with no turn yet in the round are crossed); GM only |
| `combat_rewind_round` | Step back to the first turn of the current round, or of the previous round when already on a first turn; GM only, refused when retained history does not reach |
| `combat_sort` | Rebuild the turn order from current initiatives |
| `combat_roll` | Roll initiative for named combatants, posting the result to a chat channel |
| `combat_resource` | Adjust one combatant's tracked resource (delta or set) |
| `combat_set_turn` | GM only: give the turn to a named combatant of a running combat (`combat_id`, `combatant_id`), hidden and defeated ones too; the current turn ends, the round and the order stay |
| `combat_set_order` | GM only: set the turn order (`combat_id`, `order`: every combatant of the present order once); the current turn does not move |
| `merge_pull` | Merge an instance's template into it — the server computes the 3-way merge and, when conflict-free, commits it |
| `merge_push` | Merge a template into every same-world instance visible to the sender |
| `merge_revert` | Reset an instance's mergeable bands to its template's current state (never conflicts) |
| `toggle_door` | Flip a wall's door between closed and open (`request_id`, `scene_id`, `wall_id`, `to`); a non-GM must control a token near the door, and only a GM may set or clear `locked`. A refusal is `door_toggle_error` |
| `place_effect` | Place the effect set a module declared over an area (`request_id`, `module`, `placement`, `scene_id`, `shape`, and `caster` when the declaration needs one); behavior and cost come from the manifest. A refusal is `place_effect_error` |
| `choose_portal` | Answer a `portal_offer` (`request_id`, `offer_id`, `choice` = the option index, or `null` to decline); the token's owner or a GM only. A refusal is `portal_choice_error` |
| `open_portal` | Re-issue the portal offer for a token standing in a portal region (`request_id`, `token`); the token's owner or a GM only. The offer arrives as `portal_offer` |
| `audio_transport` | GM-only playlist/playback transport op (play/pause/seek/skip/gain) |
| `audio_listen_as` | Set (or clear) this connection's spatial-audio listening token |

Dice reference resolution: a roll's notation is a **raw template** — `1d20 +
attributes.str` — never a client-substituted string. The server rewrites each
reference at ingest (labeled constants in the roll breakdown carry the value
read) against the send's `actor_owner` host (a token instance's embedded actor
copy, else the linked actor), or, for combat rolls, against each named
combatant's formula host. A referencing roll with no binding fails with an
`unknown-ref` system notice. The same raw-template rule applies to the
`notation` of every combat-roll entry, and a combat roll's `channel` is
validated against the channel registry the same way a message's is.

Images are asset-served, never hotlinked: a `[[asset:<uuid>|alt]]` span
references an existing in-world asset directly, and a Markdown/HTML image URL
in a `markdown`/`html`-enabled message is fetched by the server (the same
SSRF-guarded pipeline link previews use) and asset-ified in the background
before the resulting `image` segment is appended to the stored message — the
client never fetches an external image URL itself. A YouTube/Vimeo link
similarly becomes an oEmbed card (thumbnail + link, structured fields only,
never the provider's own embed HTML) rather than a raw hotlink.

## Document routes over HTTP

Five REST routes read and write documents without a socket. They need a logged-in
session or an [agent key](#agent-keys); with neither, every one answers 401. They are for tools and scripts: a screen
should send an `intent` instead, because the client predicts the change at once and
rolls it back on a reject, and a plain HTTP request does neither. The handlers answer
errors as JSON, `{ "error": "..." }`; a request the web framework refuses before a
handler runs (a bad path id, query or body) gets the framework's plain-text refusal.

| Route | Who may call | Request | Answer |
|---|---|---|---|
| `GET /api/worlds/{id}/documents` | A member of the world; each document is returned only if the caller may read it | Query `type` (required): one `doc_type` | `200`, an array of documents |
| `POST /api/worlds/{id}/documents` | A member of the world, within the caller's permissions for the new document | A whole document as the JSON body. Required fields: `id`, `scope` (`{ "kind": "world", "world_id": <the path id> }`), `doc_type`, `schema_version`, `system`, `created_at`, `updated_at`. The rest (`name`, `source`, `base`, `owner`, `permissions`, `embedded`, `parent_id`) may be left out; `engine` may be left out only for a type the engine does not define, since an actor, token, scene and the like need one. A field the document does not define is refused | `200`, the `Command` the write made |
| `GET /api/documents/{id}` | A member who may read the document | none | `200`, one document |
| `PATCH /api/documents/{id}` | A member who may write the touched fields | `{ "changes": [...] }`, each change a `WireFieldChange` (`path`, `old`, `new`, optional `remove`) | `200`, the `Command` |
| `DELETE /api/documents/{id}` | A member who may delete the document | none | `200`, the `Command` |

A server admin is treated as the world's GM. The `by id` routes find the world from the
document, so the caller never names it.

A write goes through the same write path as an `intent`. It makes the same `event`, passes the
same permission, OCC (pre-image) and schema checks, and is broadcast to the room like
any other write. The session pause applies here too: while the session is paused, a write from a non-GM
member that moves a token or touches a combat document is refused with `409` and the text
"the game is paused", the same writes the socket refuses. A GM's write, and any write the
pause allows over the socket, goes through. The `event` that reaches the caller's socket has a null
`intent_id`, because no intent caused it. Reads omit what the caller may not see. A list
leaves out a document the caller may not read, and a single document has the fields the
caller may not see stripped. A write's `Command` comes back with the same per-recipient
filtering an `event` gets. Chat `message` documents cannot be written here (403); they
are made only by the chat send path.

Status codes:

| Code | Returned when |
|---|---|
| `200` | The read or write succeeded. |
| `400` | A path id is not a UUID, the query has no `type`, or the body is not valid JSON (all refused by the framework before the handler runs). A write also gets `400` when an operation cannot be applied (for example a `POST` whose `scope` does not name the world in the path: "document scope does not match the command's world") or a document validator faulted. |
| `401` | There is no valid session. |
| `403` | `GET` or `POST` on a world route by a user who is not a member of that world. A write the caller's role or capabilities do not allow, including `PATCH` or `DELETE` by a member who may read the document but not write it. A message document. |
| `404` | On a by-id route: the document does not exist, is a compendium document, or the caller is not a member of its world; `GET` also answers it when a member may not read the document. In those cases a missing and a forbidden document look the same, so existence stays hidden. A member who may read but not write gets `403` on `PATCH` and `DELETE`, not `404`. `POST` answers `404` only for a server admin naming a world that does not exist or is being deleted; a non-member gets `403`. The admin's list `GET` for a world that does not exist answers `200` with an empty list. |
| `409` | A `PATCH` whose `old` no longer matches the stored value. A `POST` whose `id` already exists. A write that breaks a uniqueness rule, such as a second singleton document in the world or a second active combat on a scene. A write that names a document or descendant that is missing. A write the session pause refuses a non-GM member: "the game is paused". |
| `413` | A request body over the server's default body limit. |
| `415` | A body that is not sent as `application/json`. |
| `422` | The body is JSON but does not fit a document or a `changes` list, or the write is semantically refused: a bad field path, an oversize payload, an invalid `engine` body, or a `system` body that breaks the world's declared schema. |
| `500` | A server fault, or (`GET` by id only) a stored document redaction cannot classify; the list omits such a document instead. The detail is logged, never returned. |

## Search

A `search` frame opens a live search keyed by its `request_id`: `search_result` is
the first answer, `search_update` carries each later answer (a full replacement of
the top `limit` hits), and `unsubscribe` ends it. The server keeps reading ranked
candidates until it has `limit` hits the recipient may read, within a bounded scan.

Every document type shares one FTS5 backend (`data::search::index_content`):
the envelope `name`, the engine-aware reader-facing projection of `engine`
(`data::engine::search_text` — a note's rendered body, a table's labels and
row text, a message's rendered content, an actor's display name; never
discriminants, ids, markup, or dice-notation internals), and every string/
number leaf of the content-agnostic `system` body. `doc_type` itself is not
an index term; `search`'s `doc_types` field narrows the ranked SQL to the
listed types instead (≤16, refused above the cap). The public/GM visibility
partition and the per-hit `cap::READ` gate are unaffected by any of this.

Assets are not documents and carry no live subscription: `GET
/api/worlds/{world}/assets` takes a `q` parameter, matched against a
trigger-maintained `assets_fts` table (name + every explicit/derived tag) via
the same sanitizer `search` uses. The asset browser already re-lists on every
`asset_changed` notice, so `q` is a plain filter under the caller's keyset
sort — never a ranked, live-updating page.

The same route takes `ids`, a comma-separated list of at most 100 asset ids, so a
client that knows the assets it wants (the asset browser's favourites) fetches only
those instead of the whole library. The ids are ANDed with the other filters and
with the world scope: an id from another world, or one naming no asset, matches
nothing; `ids=` with no id matches nothing; more than 100 ids, or one that is not
a UUID, is a 400. A caller with more than 100 ids sends one request per 100.

## Rollable tables

A `table` document (`TableEngine`: `draw` rule, `rows`, plain-text
`description`) is drawn from with `draw_table` (`table_id`, `channel`,
`count`, optional actor attribution/audience). `DrawRule::Weighted` rolls a
`1d<sum-of-weights>` and matches the row whose cumulative weight reaches the
total; `DrawRule::Formula` rolls its own notation and matches the row whose
inclusive range contains the total (no match leaves the draw's `row` `null`).
A matched row's `results` resolve into `content` (`text`/`doc`/`image`
entries, same segment shapes chat itself uses) and `nested` — one
`table_draw` segment per `TableEntry::Draw` entry, recursing up to a fixed
depth and per-request draw budget with cycle detection (a table naming
itself, directly or through a chain of nested draws, is refused). Every
resolved draw becomes one `table_draw` chat segment, redacted exactly like a
`roll_embed`: `spec`/`raw` are GM-only at every depth, never sent to a
player. `draw_table` follows the same channel/audience/actor-attribution
validation as `send_message`, and the same asymmetric confirm-by-broadcast
protocol — a refusal (unknown table, no READ, cycle, too many/deep draws) is
a correlated `chat_error`, never a hard `reject`.

## Notes

A `note` document (`NoteEngine`: author `source` markdown, a server-derived
`body`, sibling `sort`, and a page `kind` of `text`, `image`, `pdf` or `video`
whose media kinds carry an `asset_id` shown above the caption, which is the
`source`) is authored/edited like any other document — plain
`Create`/`Update` through the generic engine-ingress gate, no dedicated wire
frame. `body` is unconditionally overwritten on every Create/Update
post-image: the server renders `source` through the same span grammar and
sanitizer boundary chat messages use, under a policy fixed to the note
subsystem rather than the world's own chat settings, so notes stay rich even
in a plain-text-chat world. `[[roll:...]]`/bare `[[...]]` spans become
`roll_button` segments (never executed — a note save must never roll dice as
a side effect), `[[doc:...]]`/`[[token:...]]` spans become `doc_link`
segments, and `[[asset:...]]` spans become `image` segments; there is no
outbound fetch on this write path, so a Markdown image URL in a note's
source renders only as its alt text. Notes form a `parent_id` tree of notes
(a note's parent must be another note in the same world; a note is never
embedded); private to its author by default (`permissions.default: "none"`,
the author granted `Owner`) until shared.

## Template merge intents

The server computes every template 3-way merge (pull/push/revert) — the client only sends the
intent and renders whatever conflict set comes back. Each intent is a stateless two-call flow:

1. **Compute-only call** (no `resolutions`): the server merges from live documents. Conflict-free
   applies immediately and commits under the same `event` broadcast every other write uses;
   conflicted answers `merge_result` with the conflict set (per instance for `merge_push`) and
   writes nothing.
2. **Resolution call** (`resolutions`: the conflict paths whose template side to take — per
   instance for `merge_push`, keyed by instance id): the server RECOMPUTES the merge from live
   documents and rejects with `merge_error` (`stale_resolutions`/`unknown_resolution`/
   `unresolvable`, each carrying the freshly recomputed outcome) unless every submitted path is
   a current conflict whose template side the current merged shape can take — `unresolvable`
   is the ancestor/descendant case, where the instance replaced a container the template
   edited inside, so the template's leaf has nowhere to land and the user picks the instance's
   side instead — there is no server-side session between the two calls.

`merge_push` reports each same-world instance individually: `applied`, `conflicts`, or `excluded`
(visible to the pusher but not writable by them). An instance the pusher cannot see at all is
omitted from the reply entirely, matching redaction's own existence-hiding. A push writes all its
instances as one change, under one `event`, and one undo takes all of them back. A first call that
finds a conflict writes nothing at all: an instance that reads `applied` there waits for the
resolution call, and a caller that sends none leaves every instance as it was. A push that is
refused writes nothing. Every conflict set is
filtered to the paths the requester can see in both documents before it reaches the wire; a
hidden conflict resolves to the instance's own (child) value automatically.

**Visibility.** The merge runs over the requester's view of the template and of the stored
`base` snapshot (both reduced by the same per-recipient classifier that redacts documents), so a
value the requester cannot see never moves into an instance's content in either direction. The
stored `base` itself is one canonical value — the full template snapshot with its
`property_overrides` recorded (`propertyOverrides` on each embedded record), written by the server
alone — and every merge write carries the template's overrides onto the instance additively
(an `owner_or_gm` tier of a template with a different owner lands as `gm_only`), so a value a GM
pushes into a player's instance arrives hidden from that player. Each recipient receives `base`
cut by the policy it records, on top of the whole-band owner-or-GM floor: the instance owner sees
the snapshot minus what the template hid, a GM sees it whole, and nobody else receives it. A
client's "template changed" badge therefore compares its own view of the snapshot with its own
view of the template, and reads in sync for every seat after any seat's merge.

## Scene channels

Scene-derived data (vision, fog, lighting masks) does not travel as documents —
a client subscribes to a channel with `scene_subscribe` and receives
[`SceneFrame`](/api/ts/interfaces/_shadowcat_core.SceneFrame.html) payloads via
`scene_derived`, recomputed server-side as world state changes
(`computed_at_seq` orders them against the event stream). Subscriptions are
re-established by the session layer across reconnects.

On a scene with declared floors (`SceneEngine.levels`), `scene_subscribe`'s
optional `level` field selects which floor the `"vision"` channel computes
explored-fog and visibility for — level-less scenes and an absent `level` are
unaffected (the pre-levels behavior). A viewed-level change re-subscribes
`"vision"` (never `"footprints"` or any other channel) because the SERVER, not
just the client's own rendering, computes per-level explored-fog. The
`"footprints"` channel is not itself level-scoped by subscription (it always
covers the whole scene); each entry instead carries its own resolved `level`
(the level `scene::elevation::level_of` resolves for that token at its stored
elevation, or `null` for a level-less scene), so a client scopes it
client-side the same way it scopes any other point-elevation document type.

One `move_request` carries one or more tokens, each once. The server judges each on its own: a
refused token stays and the others move, all written as one change. Each token that moved has its
own `move_stream` with the request's id; the refused ones are named by one `move_error` to the
sender, which may arrive before or after the streams.

Movement is server-authoritative end to end: `move_request` → the server
validates and *executes* the move → every viewer receives `move_stream`, whose
position samples and mover-vision polygons are **clipped per recipient** before
sending — an observer who cannot see a stretch of the path simply never
receives it (the nullable `cost` exists for the same reason: the true cost can
leak secret terrain). "See" means line of sight **and** illumination: on a
lighting-enabled scene a normal-vision observer is sent only the samples that
fall in a lit cell (a carried torch counts, composed per instant from the
in-flight `mover_light` timelines), while darkvision within its range and a GM
see in the dark. The carried-light timeline is admitted per sample wherever its
glow lights a cell in the recipient's sight; a recipient the glow reaches but
the token never does gets a **glow-only** frame — `samples` empty,
`mover_light` present, `stop`/`duration_ms` at the last admitted light sample —
and a recipient reached by neither gets no frame at all. At least one of
`samples`/`mover_light` is non-empty in every delivered frame. Each
[`MoveLightSample`](/api/ts/interfaces/_shadowcat_core.MoveLightSample.html)
carries the emission's `intensity` and `falloff` alongside its reach, so the
frame describes its own light.

The `"combat"` channel carries every combat's resolved per-combatant resource numbers
(`current`/`max`/`error` for each registry-key binding) and movement-in-cells conversion
(`movement_cells` — present only when the combat's movement resource is a `tracked` binding
that resolves, through the same resolution the movement-budget gate reads, so a `mirror`
binding is `null` here exactly as the gate refuses it), recomputed on every combat/combatant
mutation. There is no client-side formula evaluation for
combat resources: a hidden combatant is absent from the payload entirely, and a visible
combatant's `resources` is `null` for a recipient the `/engine/resources` property tier does not
admit (a non-owner, non-GM reader) — the same two-gate discipline the `"footprints"` channel
follows.

The `"audibility"` channel carries the recipient's resolved spatial-audio listener (if any)
and every carried `SoundEmission` emitter in the world's active scene, already resolved to a
final `gain`/`pan` — falloff, wall occlusion, and the world's spatial/occlusion overlay are
computed once, server-side (`scene::audibility`), never re-derived client-side. A carried
emitter on a token the recipient cannot whole-document read is OMITTED from the payload
entirely (the same identity-disclosure gate `RecipientSight::sensed` applies to creature-sense
perception) — unlike a standalone light, which discloses no emitting-token identity and is
never gated this way.

## Undo and redo

The server keeps what each change replaced, so a person can put their own change back.
`undo_change` names the change twice: `seq`, its number in the world's event stream, and
`change`, the `intent_id` of the request that made it. Both must match, and the change must be
the sender's own.

The answer goes to the sender alone. What the undo wrote reaches everyone, the sender included,
as an ordinary `event` whose `intent_id` is the `request_id`; the two can arrive in either
order. Redo is the same message, naming the change that `undo_result` returned as `now`.

- An undo is an ordinary write: it sets off no region trigger and rolls nothing at random.
- Deleting assets (`DELETE /api/assets/{id}`, `POST /api/worlds/{world}/assets/delete`) or an asset
  folder (`DELETE /api/asset-folders/{id}`) with `change` set to an id of the sender's choice is one
  change: its `event` carries that id as `intent_id`, and undoing it takes the files back from the
  server trash. The Welcome frame's `keeps_deleted_files` is `false` when the trash is off.
- A change someone else has made to the same thing since does not stop it. The old value goes
  back and a warning says so. A player's token move is the exception: each token goes back only to
  where that player's own move began. A token someone else has moved since stays where it is
  (`moved_since`), and the undo is refused once that holds for every token of the move.
- A warning is `{ kind, document, doc_type, field }`. The kinds are `changed_since`, `gone`,
  `already_there`, `no_parent`, `moved_to_top`, `removed_inside`, `kept`, `not_valid`,
  `link_gone` (what went back points at something that is not there), `file_gone` (a deleted
  file is no longer in the trash), `moved_since` and `passed_over`. A player is warned only about
  what they may see.
- A refusal's `reason` is `invalid` (this change can never be put back), `forbidden`,
  `conflict` (blocked for now) or `paused` (a paused session refuses a player's undo, not a
  GM's).

Which changes can be undone is the tab's own list: the last 100 the person made there. A new
change discards what could be redone. The list survives a reconnect and is empty after a reload,
leaving the world or a change of role.

A program's changes are not in that list. The server keeps one for each agent key, worked out from
the event log, so it also outlasts a restart. `change_undo` and `change_redo` take only a
`request_id`: the first takes back the key's newest change that is in force, the second does again
the one taken back last. The rules above hold, with up to 100 changes a key, and a new change of
the key leaves nothing to redo. A change that can never go back, or has nothing left to write, is
passed over: the one before it is taken, and the answer warns `passed_over`. They answer as
`undo_change` does. Sent by a browser, they act on the sender's own changes. A key's changes and
the person's never take each other's place in either list.

## Calling a command

The server has one list of operations. The browser's frames, the HTTP routes and the
[agent door](#the-agent-door) reach each through the same function; [Tools](/tools) lists them.
Commands can also be added while the server runs, today by browser tabs alone. `call_command`
calls one of the sender's own, and `call_command_result` answers with
`{ "ok": true, "value": ... }` or `{ "ok": false, "reason": "...", "detail": "..." }`. The input
may name one of the sender's tabs in `tab`.

## The agent door

`POST /api/worlds/{id}/mcp` speaks the Model Context Protocol over streamable HTTP, answering
JSON. It keeps no protocol session, so each request stands alone. Every request needs
`Authorization: Bearer <agent key>`; a login cookie does not count. The tool list holds the
server's commands, the [tab tools](#tab-tools) while a tab is open, and four of the door's own:
`describe_shapes` (what a document or a command looks like), `events_wait`, `read_rest` and
`tab_list`.

### Agent keys

A GM makes a key under **Settings > Agents**. It reads `sck_<id>_<secret>`, is shown once, and
the server stores only a hash of the secret. A key acts as the person who made it and works in
every world where they are GM.

| Route | Purpose |
|---|---|
| `GET /api/me/agent-keys` | Your keys, with when each was last used |
| `POST /api/me/agent-keys` | Make one, with a name of up to 64 characters |
| `DELETE /api/me/agent-keys/{id}` | Revoke one; its connections end at once |

These three routes, like every account and admin route, take a login cookie only. A key is
accepted by the door, `/ws`, the document, snapshot, asset, member, invite, backup,
capability, contract, schema and enabled-module routes. A wrong, revoked or unknown key gets one
answer, `401`; a key for a world where its owner is not GM gets `403`. Failed attempts are
rate-limited like logins (`429`).

### Results and errors

A call that was carried out answers with:

| Field | Holds |
|---|---|
| `call_id` | The call's own id |
| `commands` | Every change the call saved, its own first and then what followed from it, as its GM may see it |
| `reply` | The frame that answers the request, when the command has one |
| `data` | What one of the door's own tools read |
| `dry_run` | What the call would do, for a dry run |

An answer longer than 60,000 bytes is cut. Its last line names `read_rest` with the `call_id`
and the `offset` to read on from; the last four cut answers are kept.

A refused call is a tool error holding `{ "reason": "...", "detail": "..." }`. Reasons include
`not_found`, `forbidden`, `conflict`, `invalid`, `paused`, `rate_limited`, `unavailable`,
`unknown_tool` and `internal`, and from a tab tool `impossible` and `failed`. A refusal never
says whether a key, a document or a world exists elsewhere.

### Dry run

A command that supports it takes `dry_run: true`. It makes every check, saves nothing and
answers `dry_run`: `applies` (false means nothing was checked), `would_change` (the operations
of each change), `would_send` (kinds of message that are not saved changes), `follow_on` (what
the server would do next) and `notes` (how the real call can differ). For a tab tool or a
module's tool only its existence is checked, and `applies` is false.

### Agent sessions

The first call of a key in a world starts a session, kept in memory. It ends when the key is
revoked, when its owner loses the GM role or is removed, or after 10 minutes without a call. A
connection on the live stream keeps it alive. The calls of one key run one after another, and
the world stays loaded while a session is in it. Members see a mark beside the owner while a
program is at work. A program does not count as the owner being online.

## Events

`events_wait` follows a world without a socket. It takes `after_seq` (the number of the last
change you know), `wait_ms` (up to 30,000) and `limit` (up to 200), and answers
`{ events, current_seq, gap }`. `gap` true means the changes do not follow on from your number:
read the documents again. Only saved changes are listed, with what the caller may see at the
time of the call.

## A key on the live stream

A program opens `/ws?world=<world id>` with `Authorization: Bearer <agent key>` and then speaks
the same frames as a browser, from `hello` on. The connection closes when its session ends.
Browsers cannot set this header.

## Tab tools

A browser tab offers tools for what only exists there. It sends `tab_register`, reports
`tab_focus`, receives `tab_call` and answers `tab_result` with
`{ "ok": true, "value": ... }` or `{ "ok": false, "reason": "...", "detail": "..." }`. A
successful answer may carry a picture beside its value, `"image": { "mime_type": "image/png",
"data": "<base64>" }`; a program receives it as an image block after the text.

A program sees these tools only for the tabs of its key's owner. A call goes to the tab focused last, or to the one named in `tab`. The call fails when no
tab is open, when the tab closes, or when it stays silent for 10 seconds. A tab offers at most
200 tools and 64 KiB of declarations; a name is up to 64 lower-case letters, digits, `_` and
`-`. A module's tool is named `<module id>__<name>` and goes when the module is switched off.

## Backups

A backup holds the data of one document. A checkpoint is a named, tagged list of backups. The
server also makes one by itself before a single call that changes more than 100 existing
documents (the call is refused when that fails), and before a restore that writes over
documents. It keeps the newest 20 of each kind it made; renaming or tagging one keeps it.

| Kind | Holds | Who |
|---|---|---|
| World, one type, or named documents | Those documents and what sits under them. No settings | A GM |
| Settings | The world's settings documents, its enabled modules, its permission settings and, for an admin signed in with a password, the port forwarding setting | A GM |
| Server | One checkpoint of every world's documents | An admin signed in with a password |

No backup holds accounts, passwords, members, invites, agent keys or uploaded files.

| Route | Purpose |
|---|---|
| `GET`, `POST /api/worlds/{id}/backups` | List, or make one |
| `GET /api/worlds/{id}/backup-types` | The document types there are backups of |
| `PATCH`, `DELETE /api/worlds/{id}/backups/{item}` | Rename or tag; move to the server's trash |
| `GET /api/worlds/{id}/backups/{item}/documents` | What a checkpoint holds |
| `GET /api/worlds/{id}/backups/{item}/documents/{document}` | One saved document |
| `POST /api/worlds/{id}/backups/{item}/restore` | Put it back |
| `GET`, `POST /api/admin/backups` | List or make server backups |
| `DELETE /api/admin/backups/{id}`, `POST /api/admin/backups/{id}/restore` | Delete or restore one |

### Restore

A restore writes through the open world, so no one reloads: it reaches every client as ordinary
`event` frames, in several commands when it is large. A large one is checked as a whole before
the first part is written; if a fault stops it between parts, what was written stays and
restoring again finishes it. A refusal names the document and changes nothing. A restore sets
off no region trigger and rolls no dice. Restoring settings leaves the active scene and the
session pause as they are, and leaves out, by name, a module that is missing or does not fit.

## Local audio-monitor protocol

`shadowcat audio-monitor` is a SEPARATE localhost WebSocket, unrelated to the `/ws` protocol
above — no login, no world, no `ClientMsg`/`ServerMsg`. The ducking module's `OsMonitorSource`
connects to `ws://127.0.0.1:<port>/levels`; the connection's `Origin` header must be in the
monitor's allowlist or it is refused before any frame is sent.

| Frame | Direction | Shape |
|---|---|---|
| `hello` | monitor → client | `{ "type": "hello", "os": string, "supported": boolean, "reason"?: string }`, sent once on connect |
| `levels` | monitor → client | `{ "type": "levels", "sessions": [{ "process": string, "peak": number }] }`, at 10 Hz, already filtered to the watch list |
| `watch` | client → monitor | `{ "type": "watch", "names": string[] }`, replaces the live watch list without a restart |
