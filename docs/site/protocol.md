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
2. **WebSocket** — the client opens `/ws` (cookie carries auth) and sends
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
command's author only. Everyone else, and any event no intent caused (a chat
send, a token move), gets null. Match your own events to your own pending
changes by that id. **Broadcasts are filtered per recipient before transmission**: fields a
user may not see are stripped server-side and never cross the wire. Stripping is
the default for game state, not an absolute: where fidelity needs it, game-state
data is sent and hidden by the client's rendering (fog, redaction). Personal user
information (IP addresses, account details, credentials) is never sent to a
recipient who may not see it, whatever the cost to the experience.

## Frame catalog — server → client

Every `ServerMsg` variant:

| Frame | Purpose |
|---|---|
| `welcome` | Session bootstrap: world, `current_seq`, versions, grants, role, `role_capabilities`, contract/schema declarations, and `online_users` (the members with a live connection in the world, your own included) |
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
| `asset_changed` | Out-of-band notice: an asset was `created`, `replaced` (cache-bust signal), `moved` (name/folder/tags; version unchanged), `measured` (a sound's loudness correction was stored; clients only forget their cached correction) or `deleted` |
| `scene_ping` | A user's transient location ping on a scene (includes your own echo) |
| `emote` | A user's transient emote glyph over a token (includes your own echo) |
| `ruler` | A member's shared live ruler: the route they are measuring, relayed unclipped to every connection in the room, the sender's own included. Recipients always see the canonical form: a stop (`active: false`) carries no points and an active frame carries at least one. `from` is stamped by the server; `origin` is the sending connection's token, relayed as given and not verified, and the originating client drops its own frame by it |
| `vfx` | A relayed VFX one-shot at scene coords (includes your own echo) |
| `path_result` | Pathfinder answer: waypointed `path`, `cost`, `arrested` flag, and `budget_cells` — the mover's remaining movement budget in cells under an enforced combat, `null` when no enforced combat applies ([`PathResult`](/api/ts/interfaces/_shadowcat_core.PathResult.html)) |
| `path_error` | Pathfind request failed: player-presentable `message` plus a typed `reason` (`unreachable`, `invalid` or `exceeded`); `unreachable` is also what the server reports for refusals it does not distinguish |
| `move_error` | Move request failed |
| `chat_error` | Chat send/edit/delete failed |
| `move_stream` | Broadcast move animation: timed position samples (empty for a glow-only recipient), per-recipient-clipped mover vision, per-recipient-admitted carried-light timeline, nullable cost ([`MoveStream`](/api/ts/interfaces/_shadowcat_core.MoveStream.html)) |
| `combat_result` | A `combat_*` intent from you was accepted; carries the committed `seq` your correlated wait resolves on |
| `combat_error` | A `combat_*` intent from you was refused; carries the player-presentable reason |
| `merge_result` | Outcome of a `merge_pull`/`merge_push`/`merge_revert` with this `request_id`: applied, or the conflict set to resolve |
| `merge_error` | A merge intent was rejected (not found, not an instance, forbidden, or stale/unknown/unresolvable resolutions carrying the fresh outcome) |
| `audio_error` | An `audio_transport` op was refused (not GM, unknown id, over cap, invalid gain) — connection-local, never broadcast |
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
| `move_request` | Request server-executed movement of a token along a path |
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
| `combat_advance_round` | Skip to the first turn of the next round, committed as one command with a history record per turn crossed; GM only |
| `combat_rewind_round` | Step back to the first turn of the current round, or of the previous round when already on a first turn; GM only, refused when retained history does not reach |
| `combat_sort` | Rebuild the turn order from current initiatives |
| `combat_roll` | Roll initiative for named combatants, posting the result to a chat channel |
| `combat_resource` | Adjust one combatant's tracked resource (delta or set) |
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
session; with none, every one answers 401. They are for tools and scripts: a screen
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
omitted from the reply entirely, matching redaction's own existence-hiding. A push commits its
instances one by one, each under its own `event`, and is not atomic across them: every submitted
resolution is validated before the first commit, so a resolutions rejection precedes any write,
but a rejection raised by a commit itself (`stale_resolutions` from an OCC pre-image that no
longer holds, `forbidden`, `internal`) leaves the instances committed before it in place with
their `event`s already broadcast. The fresh outcome a `stale_resolutions` carries is recomputed
from live documents, so an already-committed instance reads as `applied` there and the remainder
carry their current conflicts; re-sending the intent commits what remains. Every conflict set is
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
