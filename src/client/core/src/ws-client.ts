// WebSocket client over the server's WS protocol: maintains an ordered application
// watermark (the client-side sequence guard), recovers gaps via ResyncRequest,
// reconnects with exponential backoff, and tracks the server time offset. It
// emits in-order commands and rejects to its handlers; wiring to the document
// store / optimistic engine is the caller's job.
import type {
  ChangeRef,
  DoorState,
  FalloffCurve,
  PortalOfferOption,
  RegionShape,
  RejectReason,
  UndoResultReply,
} from "@shadowcat/types";
import {
  parseServerMsg,
  type TabToolDecl,
  type TabToolResult,
  type ClientMsg,
  type WireWelcome,
  type WireCommand,
  type WireSearchHit,
  type WireActorOwnerRef,
  type WireAudience,
  type WireAudioOp,
  type WireRecalcOp,
  type WireMergeOutcome,
  type WireMergeErrorKind,
  type WirePathErrorReason,
  type WireEvictionReason,
} from "./wire";
import { TabToolImage } from "./tab-tools";
import type { AssetChangedNotice } from "./assets";
import type { VfxPlayRequest } from "./vfx";
import { randomUuid } from "./uuid";

// Re-exported so consumers importing `WireWelcome` from this module keep resolving — its
// canonical declaration lives alongside `ServerMsg`'s other hand-written wire shapes.
export type { WireWelcome };

/** A resolved pathfind result (WsClient.pathfind). `arrested` is true when the route was cut
 * short by a visible arrest region; `truncated` when the mover's movement budget cut it. */
export interface PathResult {
  /** Ordered `[x, y]` scene-coordinate waypoints of the computed route. */
  path: [number, number][];
  /** Total terrain-weighted route cost in cells (multiply by `grid.distance.perCell`). Cells on
   * every movement model — the continuous engine converts its Euclidean length back through the
   * shape's per-step world distance, so a consumer never needs to know which engine ran. */
  cost: number;
  /** True when the route was cut short by a visible arrest region rather than reaching the
   * requested goal. */
  arrested: boolean;
  /** True when the mover's movement budget truncated the route short of the goal. */
  truncated: boolean;
  /** The named token's remaining movement budget in cells, present iff the requester can read
   * the combat's combatant for that token — regardless of enforcement mode, so a GM or a
   * `warn`/`none` mover still sees the number. `null` when the token names no combatant, the
   * caller cannot read it, or no combat is running. */
  budgetCells: number | null;
}

/** A single position sample in a MoveStream, with elapsed-ms origin at startServerMs. */
export interface MoveSample {
  /** Elapsed ms since the move's `startServerMs`. */
  tMs: number;
  /** Scene-coordinate `[x, y]` position at this sample. */
  pos: [number, number];
}

/** A vision-polygon sample paired with a MoveSample by tMs (mover-only; null for observers). */
export interface MoveVisionSample {
  /** Elapsed ms since the move's `startServerMs`; pairs with a `MoveSample` at the same value. */
  tMs: number;
  /** Visible-area polygons at this sample, as rings of `[x, y]` scene coordinates. */
  polygons: [number, number][][];
}

/** A carried-light sample paired with a MoveSample by tMs: the mover's emission raycast at
 * that instant. `pos`/`bright`/`dim` are in scene units (`dim` is the server's per-recipient
 * admission disc); `color` is the packed `0xRRGGBB` tint; the polygons are NOT clipped to the
 * recipient's line of sight — the client intersects them with its own fog. */
export interface MoveLightSample {
  /** Elapsed ms since the move's `startServerMs`; pairs with a `MoveSample` at the same value. */
  tMs: number;
  /** The emitter's scene-coordinate `[x, y]` position at this sample. */
  pos: [number, number];
  /** Full-brightness reach from `pos`, scene units. */
  bright: number;
  /** Dim-light outer reach from `pos`, scene units. */
  dim: number;
  /** Packed `0xRRGGBB` light color. */
  color: number;
  /** The emission's intensity in `[0, 1]`; with `falloff`, what makes the sample
   * self-describing for the server's per-recipient clip. */
  intensity: number;
  /** The emission's falloff curve across the dim band (`FalloffCurve`). */
  falloff: FalloffCurve;
  /** Cone width in degrees; absent for a radial light. */
  angle?: number;
  /** Effective cone direction in degrees at this sample (`0` = +x, growing toward +y); present
   * exactly when `angle` is. A token-following cone already holds the bearer's facing. */
  rotation?: number;
  /** The light's illumination polygon(s) at this sample, as rings of `[x, y]` scene coords. */
  polygons: [number, number][][];
}

/** One token of a `moveRequest` and the way it is to go. */
export interface TokenPath {
  /** The token to move. */
  tokenId: string;
  /** Ordered `[x, y]` scene points, start to goal. */
  path: [number, number][];
}

/** What a `moveRequest` did, token by token. */
export interface MoveReply {
  /** One stream per token the server let go. */
  streams: MoveStream[];
  /** The refused tokens and why; `null` when none was refused. */
  refused: {
    /** The refused tokens. */
    tokens: string[];
    /** Why, as the server says it. */
    error: Error;
  } | null;
}

/** Broadcast animation frame delivered to every scene viewer (mover + observers).
 * Wire snake_case fields are mapped to camelCase. Mover receives the full trajectory +
 * moverVision; observers receive server-clipped position samples, moverVision=null. */
export interface MoveStream {
  /** Correlation id of the mover's original `move_request` (observers receive it too, but it
   * only resolves the MOVER's pending promise). */
  requestId: string;
  /** The token that moved. */
  tokenId: string;
  /** The user id of the requester who moved the token. */
  mover: string;
  /** The scene the move happened on — server-derived from the token, per the
   * derive-from-token invariant, never the client's requested value. */
  scene: string;
  /** Server clock time (ms) the move began, for elapsed-time playback. */
  startServerMs: number;
  /** Total duration of the move, ms. */
  durationMs: number;
  /** Final `[x, y]` scene-coordinate position of the move. */
  stop: [number, number];
  /** Time-tagged position samples driving playback (full trajectory for the mover; clipped
   * to the recipient's own vision for an observer). EMPTY for a glow-only frame — a recipient
   * the mover's carried light reached but the token never did, who gets `moverLight` alone
   * with `stop`/`durationMs` at the last admitted light sample; at least one of `samples`/
   * `moverLight` is non-empty in every delivered frame. */
  samples: MoveSample[];
  /** Time-tagged vision-polygon samples for the mover; always `null` for an observer. */
  moverVision: MoveVisionSample[] | null;
  /** Time-tagged carried-light samples: full for the mover and a plain GM, admitted per
   * sample for an observer (only where the glow reaches their vision), `null` when the mover
   * carries no enabled emission, the scene has no light field, or nothing reaches. */
  moverLight: MoveLightSample[] | null;
  /** Total terrain-weighted movement cost for this move. Informational.
   * Null for a clipped observer (mirrors moverVision) — the authoritative cost may reflect
   * secret-region terrain the observer's clipped samples don't reveal. */
  cost: number | null;
  /** Whether the move stopped before the requested goal — wall, mask, region-impassable, or
   * region-arrest. The authoritative signal, and not derivable from `stop`: a region arrest on
   * the FINAL step ends the move AT the goal coordinate, so geometry cannot distinguish it from
   * an untruncated move. Distinct from `WorldSession.onMoveOutcome`'s derived
   * `executed`/`truncated`, which answers "did it reach the goal position" instead.
   * Null for a clipped observer (mirrors `moverVision`/`cost`) — their samples and stop are
   * already clipped to what they witnessed, so a truthful flag would disclose whether something
   * stopped the token beyond their vision. */
  truncated: boolean | null;
}

/** The union of results a correlated request in `pending` can resolve to. */
export type PendingResult = WireSearchHit[] | PathResult;

/** Rejection of a request issued while no socket is open (never connected, closed, or awaiting a
 * reconnect) or that was in flight when the socket closed. A distinct type so a caller tells "the link is down" from a refusal by `instanceof`
 * rather than by matching the message text. */
export class NotConnectedError extends Error {
  /** Construct the rejection.
   * @param message The description; defaults to `"not connected"`.
   * @example new NotConnectedError();
   */
  constructor(message = "not connected") {
    super(message);
    this.name = "NotConnectedError";
  }
}

/** Rejection of a correlated request whose reply never arrived within its timeout. A distinct
 * type so a caller tells "the server did not answer in time" from a refusal by `instanceof`;
 * a timeout says nothing about whether the request would have succeeded. */
export class RequestTimeoutError extends Error {
  /** Construct the rejection.
   * @param message The description, naming the request that timed out.
   * @example new RequestTimeoutError("pathfind request timeout");
   */
  constructor(message: string) {
    super(message);
    this.name = "RequestTimeoutError";
  }
}

/** Rejection of a `move_request` or combat intent the whole-session pause refused (`reason:
 * "paused"` on the `move_error`/`combat_error` frame). A distinct type so a caller raises the
 * localized "the game is paused" notice by `instanceof` rather than showing the server text. */
export class SessionPausedError extends Error {
  /** Construct the rejection.
   * @param message The server's player-presentable text.
   * @example new SessionPausedError("the game is paused");
   */
  constructor(message: string) {
    super(message);
    this.name = "SessionPausedError";
  }
}

/** The rejection a `move_error`/`combat_error` frame settles its correlated request with:
 * `SessionPausedError` for the paused reason, a plain `Error` carrying the server text otherwise.
 * @param msg The frame's `message` and optional typed `reason`.
 * @param msg.message The server's player-presentable text.
 * @param msg.reason The typed refusal reason (`"paused"` selects `SessionPausedError`), if any.
 * @returns The error to reject the pending entry with.
 * @example
 * ```
 * refusalError({ message: "the game is paused", reason: "paused" }) instanceof SessionPausedError;
 * ```
 */
function refusalError(msg: {
  /** The server's player-presentable text. */
  message: string;
  /** The typed refusal reason; only `"paused"` selects a distinct error type. */
  reason?: string | null;
}): Error {
  return msg.reason === "paused" ? new SessionPausedError(msg.message) : new Error(msg.message);
}

/** Rejection carried by a failed pathfind: the server answered with a `path_error` frame. `reason`
 * is the server's typed failure; `unreachable` also covers every refusal the server deliberately
 * does not distinguish, so it discloses no more than "no route". */
export class PathfindError extends Error {
  /** Construct from the wire `path_error` frame.
   * @param message The server's player-presentable text.
   * @param reason The typed failure.
   * @example new PathfindError("unreachable", "unreachable");
   */
  constructor(message: string, public readonly reason: WirePathErrorReason) {
    super(message);
    this.name = "PathfindError";
  }
}

/** Rejection carried by a failed merge intent (`WsClient.merge`). `reason` is the raw
 * `WireMergeErrorKind` — `stale_resolutions`/`unknown_resolution`/`unresolvable` carry the
 * outcome as recomputed from live documents at rejection time, so a caller re-opens its conflict
 * modal with it rather than round-tripping again. Every other variant (`not_found`/
 * `not_an_instance`/`forbidden`/`corrupt_base`/`internal`) is a plain refusal with no payload to
 * recover. */
export class MergeIntentError extends Error {
  /** Construct from the wire `MergeErrorKind`, deriving a player-presentable `message`.
   * @param reason The raw rejection reason from `ServerMsg::MergeError`.
   * @example new MergeIntentError("forbidden");
   */
  constructor(public readonly reason: WireMergeErrorKind) {
    super(mergeErrorMessage(reason));
  }
}

/** The server refused an undo or a redo and wrote nothing. Only the reason `invalid` says that the
 * change can never be put back; after any other the same request may work later. */
export class UndoError extends Error {
  /** Construct from the fields of `ServerMsg::UndoError`.
   * @param reason Why it was refused.
   * @param detail Player-presentable text, or `null` when the session pause refused it.
   * @example new UndoError("paused", null);
   */
  constructor(
    public readonly reason: RejectReason,
    public readonly detail: string | null,
  ) {
    super(detail ?? reason);
  }
}

/** A command called with `WsClient.callCommand` refused or failed. */
export class CallCommandError extends Error {
  /** Construct from the refusal in a `call_command_result`.
   * @param reason The short fixed word, such as `not_found` or `failed`.
   * @param detail The sentence that explains it, or `null`.
   * @example new CallCommandError("not_found", null);
   */
  constructor(
    public readonly reason: string,
    public readonly detail: string | null,
  ) {
    super(detail ?? reason);
  }
}

/** A call of one of this tab's tools (`WsClientHandlers.onTabCall`). */
export interface TabCallNotice {
  /** Echoed by `WsClient.answerTabCall`. */
  callId: string;
  /** The name the tool is called with. */
  tool: string;
  /** The tool's input. */
  input: unknown;
}

/** Player-presentable text for a `WireMergeErrorKind`. Not exported (folded into
 * `MergeIntentError`'s public surface).
 * @param reason The rejection reason to describe.
 * @returns A short, human-readable description.
 * @example
 * ```
 * // internal helper; not part of the public API
 * declare const reason: WireMergeErrorKind;
 * mergeErrorMessage(reason);
 * ```
 */
function mergeErrorMessage(reason: WireMergeErrorKind): string {
  if (typeof reason !== "string") {
    if ("stale_resolutions" in reason) return "the documents changed since the conflicts were reported";
    if ("unknown_resolution" in reason) return "one of the submitted resolutions no longer applies";
    return "the template's side of one conflict cannot be applied here; keep the instance's value instead";
  }
  switch (reason) {
    case "not_found":
      return "the template or instance no longer exists";
    case "not_an_instance":
      return "this document is not a template instance";
    case "forbidden":
      return "you do not have permission to do that";
    case "corrupt_base":
      return "the stored template snapshot is corrupt";
    case "internal":
      return "an internal error occurred";
  }
}

/** Handle to an active live search subscription (Core.subscribeSearch). */
export interface SubscriptionHandle {
  /** Stop receiving `search_update`s and tell the server to drop the subscription. */
  unsubscribe(): void;
}

/** A SceneDerived frame delivered to a scene subscription. */
export interface SceneFrame {
  /** The channel-specific derived payload; shape depends on the subscribed channel. */
  payload: unknown;
  /** The authoritative seq this frame was computed against. */
  computedAtSeq: number;
}

/** Handle to an active SceneDerived subscription. */
export interface SceneSubscription {
  /** Drop the channel and tell the server to stop pushing frames. */
  unsubscribe(): void;
}

import type { Connect, Transport } from "./transport";

/** A relayed location ping (`WsClientHandlers.onScenePing`); carries no seq. */
export interface ScenePingNotice {
  /** The scene the ping landed on. */
  scene: string;
  /** Scene-coordinate x. */
  x: number;
  /** Scene-coordinate y. */
  y: number;
  /** The user id who sent the ping (server-stamped, not client-asserted). */
  user: string;
}

/** A relayed shared ruler (`WsClientHandlers.onRuler`); carries no seq. `points` are the route as
 * the sender sent it, thinned by the sender to at most `RULER_LIMITS.maxPoints` vertices, and
 * relayed unclipped by the server. */
export interface RulerNotice {
  /** The user id measuring (server-stamped, not client-asserted). */
  from: string;
  /** The scene the ruler is measured on. */
  scene: string;
  /** The route preview's vertices in scene coordinates, start through goal. */
  points: [number, number][];
  /** `false` ends `from`'s ruler (`points` is then empty). */
  active: boolean;
  /** The token the sending connection chose (`WsClient.rulerOrigin` on the sender). The server
   * relays it unverified, so any client can send any value: a frame carries this client's own
   * `WsClient.rulerOrigin` when this connection sent it, or when another client forged it. */
  origin: string;
}

/** A relayed emote over a token (`WsClientHandlers.onEmote`); carries no seq. */
export interface EmoteNotice {
  /** The scene the token stands on. */
  scene: string;
  /** The token the emote plays over. */
  token: string;
  /** The user id who emoted (server-stamped, not client-asserted). */
  user: string;
  /** The emote glyph(s). */
  emote: string;
}

/**
 * A GM's `reset_explored_fog` intent took effect (`WsClientHandlers.onExploredFogReset`);
 * carries no seq. Delivered to every connection in the room, including the resetting GM's
 * own; there is no client-side action required beyond letting the next "vision" push
 * (which the server re-computes on receipt) reflect the cleared memory.
 */
export interface ExploredFogResetNotice {
  /** The scene whose explored memory was reset. */
  scene: string;
  /** The user the reset was scoped to, or `null` for every user. */
  user: string | null;
  /** The level the reset was scoped to, or `null` for every level. */
  level: string | null;
}

/**
 * A member's roster row (`WsClientHandlers.onMemberProfile`); carries no seq. Sent when the
 * member changes their account profile or is seated in the world, to every connection in each
 * world the member is seated in. The avatar bytes are not carried: a receiver derives the URL
 * with `avatarUrl` and fetches it.
 */
export interface MemberProfileNotice {
  /** The member the row describes. */
  user: string;
  /** The member's username, the name the roster and chat show. */
  username: string;
  /** Colour accent as `#rrggbb`, or `null` when unset. */
  colour: string | null;
  /** Pronouns text, or `null` when unset. */
  pronouns: string | null;
  /** Whether the member has an avatar. */
  hasAvatar: boolean;
}

/** Optional scope for `WsClient.resetExploredFog`/`AppContext.resetExploredFog`. */
export interface ResetExploredFogOptions {
  /** Limit the reset to one user's memory; omit to clear every user's. */
  user?: string;
  /** Limit the reset to one level; omit to clear every level. */
  level?: string;
}

/** A region-triggered scrolling-text overlay (`WsClientHandlers.onScrollingText`); carries no seq. */
export interface ScrollingTextNotice {
  /** The scene the token stands on. */
  scene: string;
  /** The token the overlay plays over. */
  token: string;
  /** The overlay text. */
  text: string;
  /** True when the firing region is not visible to every world member — this frame reaches
   * only GM connections (server-decided; a non-GM client never receives one with this set). */
  gmOnly: boolean;
}

/** In-flight requests whose only reply is a refusal frame, keyed by request_id: success is
 * assumed once `CHAT_ERROR_WINDOW_MS` passes in silence. */
type SilencePending = Map<
  string,
  {
    /** Resolves (void) once the silence window elapses with no refusal. */
    resolve: () => void;
    /** Rejects with the server's reason on a correlated refusal, or on disconnect. */
    reject: (e: Error) => void;
    /** The silence-window timeout handle that resolves success-assumed. */
    timer: ReturnType<typeof setTimeout>;
  }
>;

/** A portal offer (`WsClientHandlers.onPortalOffer`); carries no seq. Holds no coordinates:
 * the answer names an option by its `index`. */
export interface PortalOfferNotice {
  /** Identifies the offer in `WsClient.choosePortal`. */
  offerId: string;
  /** The scene the token stands on. */
  scene: string;
  /** The token that may take a portal. */
  token: string;
  /** The GM-authored heading, if any. */
  prompt: string | null;
  /** The destinations in display order. */
  options: PortalOfferOption[];
  /** True when the firing region is not visible to every world member — the frame reaches only
   * GM connections (server-decided). */
  gmOnly: boolean;
  /** The token's effective owner, the one non-GM recipient of a public offer. */
  owner: string | null;
}

/** A relayed VFX one-shot (`WsClientHandlers.onVfx`); carries no seq. */
export interface VfxNotice {
  /** The scene the effect plays on. */
  scene: string;
  /** Who fired it (senders receive their own echo). */
  user: string;
  /** The spritesheet or animated-source asset id. */
  asset: string;
  /** Scene-coordinate x. */
  x: number;
  /** Scene-coordinate y. */
  y: number;
  /** Uniform scale multiplier; `null` = the asset's native scale (1). */
  scale: number | null;
  /** Rotation in degrees; `null` = unrotated. */
  rotation: number | null;
  /** Playback duration cap in ms; `null` = one loop of the asset. */
  durationMs: number | null;
  /** Paired sound asset id; `null` = none. */
  sound: string | null;
  /** Elevation the effect plays at; `null` = ground. */
  elevation: number | null;
  /** Fresh per-broadcast id — the render layer's one-shot node key. */
  id: string;
}

/** A relayed "the GM is presenting this note" focus signal (`WsClientHandlers.onPresentNote`);
 * carries no seq and no note content. */
export interface PresentNoteNotice {
  /** The note document being presented. */
  noteId: string;
  /** The GM who presented it (server-stamped). */
  presentedBy: string;
}

/** Timeout override for a correlated request whose only option is how long to wait for the
 * reply before rejecting. Shared by `WsClient.moveRequest` and `WsClient.pathfind` — each
 * signature's own doc states its default. */
export interface WsTimeoutOptions {
  /** How long to wait for the correlated reply before rejecting. */
  timeoutMs?: number;
}

/** `WsClient.subscribeSearch` options. */
export interface WsSubscribeSearchOptions {
  /** Max hits tracked, sent on the wire as `limit: opts.limit ?? 20` (client-side default
   * only — the server's `Search` frame field is mandatory, no server default;
   * `ws::protocol::ClientMsg::Search.limit: u32`). */
  limit?: number;
  /** How long to wait for the initial result before rejecting (default 10000). */
  timeoutMs?: number;
  /** Narrows the live query to the listed doc_types, sent on the wire as
   * `doc_types: opts.docTypes ?? []` (empty = every type; refused above
   * `data::search::MAX_SEARCH_DOC_TYPES`). */
  docTypes?: string[];
}

/** `WsClient.subscribeScene` options. */
export interface WsSubscribeSceneOptions {
  /** How long to wait for the first `scene_derived`/`scene_error` before rejecting
   * (default 10000). */
  timeoutMs?: number;
  /** GM-only see-as-player override; sent as `as_user` only when set (the server gates and
   * resolves it — an unauthorized value is the server's rejection to make). */
  asUser?: string;
  /** The level to scope explored-fog accumulation/emission to (`"vision"` channel only; ignored
   * by every other channel — see `SceneSubscribe.level`); sent as `level` only when set. */
  level?: string;
}

/** Options for `WsClient.sendChatMessage` and `ChatApi.send` — both post a chat message over
 * the identical wire shape. */
export interface ChatSendOptions {
  /** The chat channel to post into. */
  channel: string;
  /** The message body. Server-sanitized before storage and broadcast: a shortcode pre-pass runs
   * in every mode, then the world's chat policy decides the rest — Markdown is rendered to HTML
   * and cleaned by `ammonia`, HTML-only skips the render and goes straight to `ammonia`, and with
   * both off the text is emitted as an inert text segment. Never stored or broadcast as raw
   * client-supplied markup. */
  content: string;
  /** Optional actor attribution; sent as `null` when omitted. */
  actorOwner?: WireActorOwnerRef | null;
  /** Recipient scoping; defaults to `{ kind: "public" }`. */
  audience?: WireAudience;
  /** Opaque module-owned payload stored verbatim as the message document's `system` band and
   * rendered by `CHAT_CARD_EXTENSION_CONTRACT` contributions. The server never inspects it; it
   * is size-capped like every document's `system` band and readable by exactly the message's
   * audience. Omitted from the frame when absent. */
  system?: unknown;
}

/** Options for `WsClient.drawTable`. */
export interface DrawTableOptions {
  /** The table document to draw from. */
  tableId: string;
  /** The chat channel to post the resulting message into. */
  channel: string;
  /** Number of top-level draws; defaults to 1 server-side when omitted. */
  count?: number;
  /** Optional actor attribution; sent as `null` when omitted. */
  actorOwner?: WireActorOwnerRef | null;
  /** Recipient scoping; defaults to `{ kind: "public" }`. */
  audience?: WireAudience;
}

/** The handler set a `WsClient` dispatches inbound frames to; every member is a callback the
 * client invokes, never one it calls itself. */
export interface WsClientHandlers {
  /** An in-order, sequence-guarded authoritative command (live or replayed).
   * @param cmd The applied command (`seq`/`world_id`/`author`/`ts`/`ops`).
   * @param intentId The id of the intent that caused the command. The server sends it only to the
   *   command's author, so it is `null` for everyone else and for a write no intent caused. */
  onCommand(cmd: WireCommand, intentId: string | null): void;
  /** An intent the server refused.
   * @param intentId The rejected intent's correlation id.
   * @param reason The server's rejection category.
   * @param detail Player/GM-presentable detail text (rendered as a text node only), if the
   *   server supplied any. */
  onReject?(intentId: string, reason: RejectReason, detail: string | null): void;
  /** The `welcome` frame following a (re)connect; carries capability/role/current-seq state.
   * @param welcome The parsed `welcome` frame. */
  onWelcome?(welcome: WireWelcome): void;
  /** The live transport closed (a replaced transport's late close does not fire it). Every
   * request already sent on it is gone: a change the server never received will not be answered. */
  onDisconnected?(): void;
  /** A resync replay began later than the client's watermark, so the events between are never
   * delivered (the server raised the replay start to the user's resync floor). The client's
   * state is missing them; the caller reloads current state when the resync completes. */
  onReplayGap?(): void;
  /** Fires once per (re)connect after any resync replay is fully applied (or
   * immediately when no replay is needed). The seam for replaying actions queued
   * while offline, after the optimistic view has rebased onto authoritative state. */
  onResyncComplete?(): void;
  /** A command that failed to apply (e.g. schema drift), or a frame of this client that the
   * server refused as `bad_message`. Surfaced, never thrown into the socket loop.
   * @param error The thrown value from the failed `onCommand` apply, or an `Error` with the
   * server's sentence. */
  onError?(error: unknown): void;
  /** An out-of-band asset mutation notice (replace/delete); carries no seq.
   * @param msg The changed asset's id and whether it was replaced or deleted. */
  onAssetChanged?(msg: AssetChangedNotice): void;
  /** An out-of-band relayed location ping (carries no seq).
   * @param msg The ping's scene, coordinates, and sending user. */
  onScenePing?(msg: ScenePingNotice): void;
  /** An out-of-band relayed emote over a token (carries no seq).
   * @param msg The emote's scene, token, sending user, and glyph(s). */
  onEmote?(msg: EmoteNotice): void;
  /** An out-of-band relayed shared ruler (carries no seq), delivered unclipped to every
   * connection in the room, the sender's own included (`RulerNotice.origin` identifies it).
   * @param msg The measuring user, scene, vertices, active flag, and origin token. */
  onRuler?(msg: RulerNotice): void;
  /** An out-of-band region-triggered scrolling-text overlay (carries no seq).
   * @param msg The overlay's scene, token, text, and GM-only secrecy flag. */
  onScrollingText?(msg: ScrollingTextNotice): void;
  /** An out-of-band portal offer for a token the user may move through a portal (carries no
   * seq). Addressed by the server: only a GM connection and the token's owner receive it.
   * @param msg The offer's id, scene, token, prompt and options. */
  onPortalOffer?(msg: PortalOfferNotice): void;
  /** A GM's `reset_explored_fog` intent took effect (carries no seq); delivered to every
   * connection in the room. No client action is required — the next "vision" push already
   * reflects the cleared memory — this exists for UI feedback only.
   * @param msg The reset's scene and its user/level scope. */
  onExploredFogReset?(msg: ExploredFogResetNotice): void;
  /** A GM changed the world's enabled-module set (carries no seq, no payload); delivered to
   * every connection in the room, the saving GM's own included. The handler re-runs the
   * session's module reconcile, which is idempotent when nothing differs. */
  onModulesChanged?(): void;
  /** A member's live-connection count crossed 0->1 or 1->0 (carries no seq); delivered to every
   * connection in the room, the member's own included. Transitions only: the members already
   * online at connect time arrive on the `welcome` frame's `online_users`.
   * @param user The member whose presence changed.
   * @param online `true` when the member's first connection opened, `false` when the last closed. */
  onPresence?(user: string, online: boolean): void;
  /** A program of a member came to work in this world, or the last one of theirs left (carries no
   * seq). The members with a program already at work arrive on the `welcome` frame's `agent_users`.
   * @param user The member whose key the program uses.
   * @param connected `true` when their first program came, `false` when the last one left. */
  onAgentPresence?(user: string, connected: boolean): void;
  /** A member changed their account profile (carries no seq); delivered to every connection in
   * each world the member is seated in, the member's own included.
   * @param profile The member and their new colour, pronouns and avatar flag. */
  onMemberProfile?(profile: MemberProfileNotice): void;
  /** An `audio_transport` op this connection sent was refused. Carries no correlation id —
   * `audio_transport` itself carries none (fire-and-forget on the wire; see that frame's own
   * doc).
   * @param reason Player-presentable failure text. */
  onAudioError?(reason: string): void;
  /** An out-of-band relayed VFX one-shot (carries no seq).
   * @param msg The effect's scene, position, asset, and sending user. */
  onVfx?(msg: VfxNotice): void;
  /** An out-of-band "the GM is presenting this note" signal (carries no seq).
   * @param msg The presented note id and the presenting GM. */
  onPresentNote?(msg: PresentNoteNotice): void;
  /** A program or a browser of this user calls one of this tab's tools. Answered with
   * `WsClient.answerTabCall`.
   * @param call The call's id, the tool's name and its input. */
  onTabCall?(call: TabCallNotice): void;
  /** A connection attempt failed (connect rejected, socket closed, or no `welcome` before the
   * watchdog) before this client has EVER been welcomed. `consecutive` counts the failures since
   * `start()` and is monotonically increasing; it never fires once a `welcome` has been received,
   * so a mid-session drop is not reported here. The seam for a first-connect diagnostic hint
   * (for example a self-signed certificate a browser refuses for `wss:`).
   * @param consecutive Failed attempts so far, starting at 1. */
  onConnectFailure?(consecutive: number): void;
  /** Eviction (world or account deleted, account signed out everywhere, or this world's
   * membership or role changed). The client has already stopped (it does not reconnect this
   * connection) when this fires. The owner leaves the world, or, for `role_changed`, opens a new
   * session so the server seats the user with the new role.
   * @param reason Set only when the membership or role in this world changed. */
  onEvicted?: (reason?: WireEvictionReason) => void;
  /** The server refused this connection's join before its `welcome`: the world does not exist,
   * or the user is not a member. Terminal: the client has already stopped (no reconnect) when
   * this fires. A refusal of any other kind (`internal`) is transient and is not reported here.
   * @param code Why the join was refused. */
  onJoinRefused?(code: "world_not_found" | "forbidden"): void;
}

/** Construction options for `WsClient`: the connection factory, handler set, and the
 * timing/backoff knobs that default per-field below. */
export interface WsClientOptions {
  /** Factory that opens the underlying transport; called once per connection attempt. */
  connect: Connect;
  /** The callback set inbound frames are dispatched to. */
  handlers: WsClientHandlers;
  /** Clock source for timestamps and backoff timing; defaults to `Date.now`. */
  now?: () => number;
  /** Delay primitive used between reconnect attempts; defaults to a `setTimeout` wrapper. */
  sleep?: (ms: number) => Promise<void>;
  /** Base delay (ms) for the exponential-with-full-jitter reconnect backoff; defaults to 250. */
  backoffBaseMs?: number;
  /** Ceiling (ms) the exponential backoff delay is clamped to before jitter; defaults to
   * 10_000. */
  backoffMaxMs?: number;
  /** Ms to wait for the server's Welcome after a transport opens before the
   * connection is treated as dead (closed → normal reconnect/backoff). The
   * browser's socket `open` fires at HTTP 101, BEFORE the server's Welcome
   * preamble, so "open but never welcomed" is otherwise an unbounded silent
   * wait no reconnect machinery can see. Same 10s convention as the
   * correlated-request timeouts below. */
  welcomeTimeoutMs?: number;
  /** The world id sent as `Hello.world` on every socket open. */
  world: string;
}

/** Default `WsClientOptions.sleep`: a bare `setTimeout` wrapped as a promise.
 * @param ms Delay in milliseconds before the promise resolves.
 * @returns Resolves (void) after `ms` milliseconds.
 * @example
 * ```
 * await defaultSleep(100);
 * ```
 */
const defaultSleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** How long a correlated chat op waits for a `chat_error` before assuming
 * success. Comfortably beyond the server's synchronous link-preview deadline
 * (5s) so a slow-but-successful send never resolves ahead of a would-be error. */
const CHAT_ERROR_WINDOW_MS = 15_000;

/** A `time_pong` sample with a round trip at or under this, ms, is always accepted. The rule
 * "ignore a sample slower than twice the best" would otherwise discard nearly every sample once
 * the best round trip is 0 or 1 ms, as on a local network. */
const TIME_SAMPLE_ALWAYS_OK_MS = 20;

/**
 * Client-side WebSocket connection to one world: owns the transport lifecycle (connect,
 * Welcome watchdog, exponential-backoff reconnect), the ordered application watermark
 * (`nextExpected`) with gap-triggered resync, correlated one-shot requests (pathfind/
 * moveRequest/scene-subscribe, and the first result of a live search), the asymmetric chat-op reply protocol, and broadcast
 * `MoveStream`/`onScenePing`/`onAssetChanged` fan-out. One instance per world connection;
 * `start()`/`stop()` bracket its lifetime.
 * @example
 * ```ts
 * import { WsClient, webSocketConnect } from "@shadowcat/core";
 *
 * const client = new WsClient({
 *   connect: webSocketConnect("wss://example.test/ws"),
 *   world: "world-1",
 *   handlers: { onCommand: (cmd) => console.log(cmd.seq) },
 * });
 * await client.start();
 * ```
 */
export class WsClient {
  /** The live transport, or `null` when disconnected. */
  private transport: Transport | null = null;
  /** True between `start()` and `stop()`; see the `running` getter. */
  private running_ = false;
  /** Count of reconnect attempts since the last successful Welcome; resets only on Welcome,
   * never on socket `open`. */
  private reconnectAttempt = 0;
  /** True once any `welcome` has been received by this instance; gates `onConnectFailure`, which
   * reports only failures BEFORE the first welcome. */
  #hasEverWelcomed = false;
  /** Next seq to apply; the client-side ordering watermark. Persists across
   * reconnects so resync resumes from where application left off. */
  private nextExpected = 1;
  /** Estimated server-clock offset from `this.now()`; set from `welcome`, then refined by each
   * accepted `time_pong` sample. */
  private serverOffsetMs = 0;
  /** Smallest round trip, ms, among this connection's accepted `time_pong` samples; `null` until
   * the first sample. A sample slower than twice this, and slower than `TIME_SAMPLE_ALWAYS_OK_MS`,
   * carries queueing delay and is ignored. */
  #bestRttMs: number | null = null;
  /** In-flight correlated requests (a live search's first result, pathfind), keyed by request_id. */
  private pending = new Map<
    string,
    {
      /** Resolves the caller's promise with the correlated frame's mapped result. */
      resolve: (result: PendingResult) => void;
      /** Rejects the caller's promise (timeout or disconnect). */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if no correlated reply arrives in time. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** `moveRequest` calls that still wait for an answer about some token, keyed by request_id. */
  private pendingMoves = new Map<
    string,
    {
      /** The tokens with no answer yet. */
      waiting: Set<string>;
      /** The answers so far. */
      reply: MoveReply;
      /** Resolves the caller's promise. */
      resolve: (reply: MoveReply) => void;
      /** Rejects the caller's promise (every token refused, timeout or disconnect). */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if some answer never comes. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** Persistent listeners for broadcast MoveStream frames (mover + all observers). */
  private moveStreamListeners = new Set<(s: MoveStream) => void>();
  /** Active live search subscriptions, keyed by request_id; persists across
   * updates until unsubscribe/disconnect. */
  private subscriptions = new Map<string, (hits: WireSearchHit[]) => void>();
  /** Active scene subscriptions, keyed by request_id (ongoing onUpdate dispatch). */
  private sceneSubs = new Map<string, (frame: SceneFrame) => void>();
  /** In-flight scene-subscribe initial promises, keyed by request_id. */
  private scenePending = new Map<
    string,
    {
      /** Resolves with the subscription handle once the first frame arrives. */
      resolve: (s: SceneSubscription) => void;
      /** Rejects (timeout, `scene_error`, or disconnect). */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if no initial frame arrives in time. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** In-flight combat intents (`CombatStart`/`CombatPause`/etc.), keyed by request_id. An entry
   * resolves when BOTH its `combat_result` has arrived AND the broadcast `event` at that
   * `seq` has been applied (`nextExpected > seq`): `case "combat_result"` resolves immediately
   * if the event already applied (`msg.seq < nextExpected`), else records `seq` on the entry;
   * `applyEvent` then resolves any entry whose recorded `seq` falls below the newly-advanced
   * `nextExpected`. This correlates by `request_id`/`seq` rather than a same-connection
   * author-echo FIFO, which could not tell its own broadcast apart from another connected
   * user's and could permanently misalign on an out-of-order reply/broadcast pair. A
   * `combat_error` rejects the correlated entry directly by `request_id` (mirrors
   * `move_error`'s handling). */
  private combatPending = new Map<
    string,
    {
      /** Resolves (void) once both the `combat_result` and its `event` have arrived. */
      resolve: () => void;
      /** Rejects with the server's reason on a correlated `combat_error`, on timeout, or on
       * disconnect. */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if neither a `combat_result` nor a `combat_error` arrives
       * in time. */
      timer: ReturnType<typeof setTimeout>;
      /** The committed command's `seq`, once a `combat_result` names it; `null` until then. */
      seq: number | null;
    }
  >();
  /** In-flight chat ops (send/edit/delete), keyed by request_id. Chat is
   * asymmetric: ONLY a rejection replies (a `chat_error` frame). A successful op
   * gets no reply at all — the broadcast Event echo carries no `request_id`, so
   * nothing correlates it back to an entry here. The timer therefore RESOLVES
   * (success-ASSUMED from silence, never acknowledged) and cleans the entry up
   * when no error arrives within the window. The three settle paths are exactly:
   * that timer, a `chat_error` reject, and a disconnect reject. */
  private chatPending: SilencePending = new Map();
  /** In-flight `presentNote` requests: `request_id` -> the presented note's id. The server answers a
   * successful present with the `present_note` broadcast, which every connection receives (the
   * presenting GM included) and which carries no `request_id`; the broadcast's `note_id` is what
   * settles the matching `chatPending` entry early. */
  private presentRequests = new Map<string, string>();
  /** In-flight door toggles, keyed by request_id — the same asymmetric settle shape as
   * `chatPending` (ONLY a rejection replies, as a `door_toggle_error` frame; success is the
   * broadcast Event echo, which carries no `request_id` correlation), kept as its own map so
   * the two families' error frames never cross-correlate. */
  private doorPending = new Map<
    string,
    {
      /** Resolves (void) once the silence window elapses with no `door_toggle_error`. */
      resolve: () => void;
      /** Rejects with the server's reason on a correlated `door_toggle_error`, or on
       * disconnect. */
      reject: (e: Error) => void;
      /** The silence-window timeout handle that resolves success-assumed. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** In-flight portal answers and re-open requests, keyed by request_id — the same
   * refusal-only reply shape as `doorPending` (`portal_choice_error` is the only reply), kept
   * as its own map so the two families' error frames never cross-correlate. */
  private portalPending: SilencePending = new Map();
  /** In-flight module-placed effect requests, keyed by request_id — the same refusal-only reply
   * shape as `doorPending` (`place_effect_error` is the only reply), kept as its own map so the
   * families' error frames never cross-correlate. */
  private placePending: SilencePending = new Map();
  /** In-flight merge intents (`MergePull`/`MergePush`/`MergeRevert`), keyed by request_id. Unlike
   * `combatPending`/`chatPending`, a merge intent's reply IS a correlated frame carrying real
   * payload (`ServerMsg::MergeResult`'s `outcome`) — the same one-shot request/reply shape as
   * `pending` (pathfind/moveRequest), kept in its own map only because its reject value is
   * a structured `MergeIntentError`, not a plain `Error`. */
  private mergePending = new Map<
    string,
    {
      /** Resolves with the correlated `merge_result`'s outcome. */
      resolve: (outcome: WireMergeOutcome) => void;
      /** Rejects with a `MergeIntentError` on a correlated `merge_error`, a plain `Error` on
       * timeout or disconnect. */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if no correlated reply arrives in time. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  /** Undo requests awaiting their reply, by `request_id`. */
  private undoPending = new Map<
    string,
    {
      /** Resolves with the correlated `undo_result`. */
      resolve: (reply: UndoResultReply) => void;
      /** Rejects with an `UndoError` on `undo_error`, a plain `Error` on timeout or
       * disconnect. */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if no correlated reply arrives in time. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  /** `callCommand` requests awaiting their reply, by `request_id`. */
  private commandPending = new Map<
    string,
    {
      /** Resolves with the command's answer. */
      resolve: (value: unknown) => void;
      /** Rejects with a `CallCommandError` on a refusal, a plain `Error` on timeout or
       * disconnect. */
      reject: (e: Error) => void;
      /** Timeout handle that rejects if no correlated reply arrives in time. */
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  /** Resolved `WsClientOptions.now`. */
  private readonly now: () => number;
  /** Resolved `WsClientOptions.sleep`. */
  private readonly sleep: (ms: number) => Promise<void>;
  /** Resolved `WsClientOptions.backoffBaseMs`. */
  private readonly backoffBaseMs: number;
  /** Resolved `WsClientOptions.backoffMaxMs`. */
  private readonly backoffMaxMs: number;
  /** Resolved `WsClientOptions.welcomeTimeoutMs`. */
  private readonly welcomeTimeoutMs: number;
  /** Handle for the armed Welcome watchdog, or `null` when none is armed. */
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every `open()` attempt; each connection's `onMessage` closure
   * captures its own value. A frame delivered after the client has already
   * moved on to a later connection (e.g. a Welcome already queued as a
   * message task when the watchdog closed this connection) carries a stale
   * generation and must not act on the CURRENT connection's state — notably
   * it must not disarm the current watchdog, which would silently reopen the
   * hang this task exists to close. */
  private connGeneration = 0;
  /** The `connGeneration` that has been welcomed, or `-1` if none yet.
   * `connGeneration` starts at 0 and is pre-incremented before assignment, so
   * `-1` never collides with a real generation. Guards `armWelcomeWatchdog`
   * against the out-of-order case where a `Connect` delivers Welcome (via a
   * microtask) BEFORE its own `await` continuation runs: without this check
   * the watchdog would arm anyway once the continuation resumes, and nothing
   * would ever disarm it (Welcome already came and went) — the healthy
   * connection would be closed at the watchdog window, forever. */
  private welcomedGeneration = -1;
  /** True once this instance has ever successfully opened a transport. Identity fact about
   * the INSTANCE, not derived from `nextExpected` — `nextExpected` is pre-seeded from a
   * snapshot (`seedWatermark`) before the first `open()` in the normal bootstrap path, so by
   * the time the first `Hello` is sent it is already past 1; deriving cold-start-ness from it
   * would never report `None` and the server would never learn this is a genuine cold start. */
  #hasEverOpened = false;

  /**
   * Construct a client bound to one connection factory + handler set; call `start()` to open it.
   * @param opts Connection factory + handlers + timing knobs (`backoffBaseMs`/`backoffMaxMs`/
   * `welcomeTimeoutMs` all default per `WsClientOptions`'s own field docs).
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * ```
   */
  constructor(private readonly opts: WsClientOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
    this.backoffBaseMs = opts.backoffBaseMs ?? 250;
    this.backoffMaxMs = opts.backoffMaxMs ?? 10_000;
    this.welcomeTimeoutMs = opts.welcomeTimeoutMs ?? 10_000;
  }

  /** Arm the Welcome watchdog for the currently-open transport. Identity guard:
   * close only the transport this timer was armed for — a stale timer
   * surviving into a successor connection must no-op.
   * @example
   * ```
   * // called from open() once opts.connect resolves; not part of the public API
   * this.armWelcomeWatchdog();
   * ```
   */
  private armWelcomeWatchdog(): void {
    this.clearWelcomeWatchdog();
    if (this.welcomedGeneration === this.connGeneration) {
      // Welcome for THIS connection already arrived (out-of-order Connect
      // delivery) before this arm call ran — arming now would create a
      // watchdog nothing will ever disarm.
      return;
    }
    const armed = this.transport;
    this.welcomeTimer = setTimeout(() => {
      this.welcomeTimer = null;
      if (this.running_ && armed !== null && this.transport === armed) {
        // Treat as a dead link: close() fires the transport's onClose →
        // handleClose → failPending + scheduleReconnect. Self-healing.
        armed.close();
      }
    }, this.welcomeTimeoutMs);
  }

  /** Disarm the Welcome watchdog, if one is currently armed. Called on Welcome
   * receipt, on `stop()`, and before re-arming (`armWelcomeWatchdog`'s own
   * leading call) so at most one watchdog timer is ever live.
   * @example
   * ```
   * // called from handleFrame's "welcome" case and from stop(); not public API
   * this.clearWelcomeWatchdog();
   * ```
   */
  private clearWelcomeWatchdog(): void {
    if (this.welcomeTimer !== null) {
      clearTimeout(this.welcomeTimer);
      this.welcomeTimer = null;
    }
  }

  /** Open the connection (and keep it open across drops until `stop`).
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.start();
   * ```
   */
  async start(): Promise<void> {
    this.running_ = true;
    await this.open();
  }

  /** Stop reconnecting and close the live transport (if any); fails every
   * in-flight correlated request/subscription with "client stopped". Terminal
   * for this instance's connection attempts — a subsequent `start()` begins a
   * fresh cycle (`connGeneration` keeps counting up, so a stray frame from the
   * stopped connection cannot be mistaken for the new one).
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.stop();
   * ```
   */
  stop(): void {
    this.running_ = false;
    this.clearWelcomeWatchdog();
    this.transport?.close();
    this.transport = null;
    this.failPending("client stopped");
  }

  /** Reject every in-flight correlated request (e.g. on disconnect/stop): the
   * request was sent on a socket that will not answer it, so fail fast rather
   * than wait out the timeout (which would also outlive the connection).
   * @param reason Message for the `NotConnectedError` every pending promise rejects with.
   * @example
   * ```
   * // called from handleClose() / stop(); not part of the public API
   * this.failPending("connection closed");
   * ```
   */
  private failPending(reason: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.pending.clear();
    for (const move of this.pendingMoves.values()) {
      clearTimeout(move.timer);
      move.reject(new NotConnectedError(reason));
    }
    this.pendingMoves.clear();
    // Live subscriptions are bound to this socket; a reconnect does not replay
    // them, so drop them (the caller re-subscribes after reconnect if desired).
    this.subscriptions.clear();
    for (const p of this.scenePending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.scenePending.clear();
    // Scene subscriptions are bound to this socket; WorldSession re-subscribes on
    // the next Welcome, so drop them here.
    this.sceneSubs.clear();
    // Chat ops were sent on a socket that will not answer; whether the op landed
    // is unknown, so reject rather than silently resolve.
    for (const p of this.chatPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.chatPending.clear();
    // Door toggles share the chat-op settle shape; same cleanup rule.
    for (const p of this.doorPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.doorPending.clear();
    for (const p of this.portalPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.portalPending.clear();
    for (const p of this.placePending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.placePending.clear();
    // Combat intents were sent on a socket that will not answer; whether the intent landed is
    // unknown, so reject rather than silently resolve (mirrors the chat-op cleanup above).
    for (const p of this.combatPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.combatPending.clear();
    // Merge intents were sent on a socket that will not answer; whether the intent landed is
    // unknown, so reject rather than silently resolve (mirrors the combat-intent cleanup above).
    for (const p of this.mergePending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.mergePending.clear();
    for (const p of this.undoPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.undoPending.clear();
    for (const p of this.commandPending.values()) {
      clearTimeout(p.timer);
      p.reject(new NotConnectedError(reason));
    }
    this.commandPending.clear();
  }

  /** Run a consumer callback in isolation: a throw is routed to `onError` and
   * never propagates into the socket message pump. A throw from `onError`
   * itself is swallowed so the pump cannot die.
   * @param fn The handler-invoking callback to run in isolation.
   * @example
   * ```
   * // wraps every handler dispatch in handleFrame(); not part of the public API
   * declare const msg: WireWelcome;
   * this.safeEmit(() => this.opts.handlers.onWelcome?.(msg));
   * ```
   */
  private safeEmit(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      try {
        this.opts.handlers.onError?.(err);
      } catch {
        // onError must not break the pump; ignore its failure.
      }
    }
  }

  /** Send a client frame (no-op if currently disconnected). `ClientMsg` is a plain TS union
   * (outgoing frames are not runtime-validated, unlike `ServerMsgSchema` on the inbound side —
   * `SendMessageSchema`/`PathfindSchema` are standalone opt-in mirrors for callers
   * that want to validate before sending, not enforced here).
   * @param msg The frame to serialize (`JSON.stringify`) and send.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.send({ type: "time_ping", client_t0: Date.now() });
   * ```
   */
  send(msg: ClientMsg): void {
    this.transport?.send(JSON.stringify(msg));
  }

  /** Random token naming this client instance, generated once and never persisted. It rides on
   * every `ruler_update` and returns unchanged on the relayed `ruler` frame, so this client can
   * tell the frame its own connection sent from the same user's frames sent by another
   * connection. */
  readonly rulerOrigin: string = randomUuid();

  /** Send a `ruler_update` for `scene` carrying `rulerOrigin`. Fire-and-forget: the server
   * relays the frame to every connection in the room, this one included. A list over
   * `RULER_LIMITS.maxPoints` vertices, or a non-finite coordinate (JSON carries `NaN` and
   * `Infinity` as `null`, which the server rejects as malformed), is answered with a generic
   * `error` to this connection; a finite coordinate beyond `RULER_LIMITS.maxCoord`, an
   * unreadable scene, an over-budget rate or an over-long `origin` is dropped silently.
   * @param scene The scene the ruler is measured on.
   * @param points The route preview's vertices in scene coordinates.
   * @param active `false` ends this user's ruler for observers.
   * @example
   * ```ts
   * import type { WsClient } from "@shadowcat/core";
   *
   * declare const client: WsClient;
   * client.sendRulerUpdate("scene-1", [[0, 0], [70, 70]], true);
   * ```
   */
  sendRulerUpdate(scene: string, points: [number, number][], active: boolean): void {
    this.send({ type: "ruler_update", scene, points, active, origin: this.rulerOrigin });
  }

  /** Send a one-shot `PlayVfx` frame. Fire-and-forget: the server replies with nothing on
   * success (the broadcast `vfx` echo IS the confirmation, mirroring the ping/emote relay);
   * a denial (rate limit, unreadable scene, spectator role) drops silently — no reject frame.
   * @param req The one-shot request.
   * @example
   * ```ts
   * import type { WsClient } from "@shadowcat/core";
   *
   * declare const client: WsClient;
   * client.playVfx({ scene: "s1", asset: "a1", x: 0, y: 0 });
   * ```
   */
  playVfx(req: VfxPlayRequest): void {
    this.send({
      type: "play_vfx",
      scene: req.scene,
      asset: req.asset,
      x: req.x,
      y: req.y,
      scale: req.scale,
      rotation: req.rotation,
      duration_ms: req.durationMs,
      sound: req.sound,
      elevation: req.elevation,
    });
  }

  /** The highest authoritative seq applied.
   * @returns `nextExpected - 1`; the watermark `OptimisticClient`/`DocumentStore` key their
   * rebase against (see `render-from-optimistic-view`). */
  get appliedSeq(): number {
    return this.nextExpected - 1;
  }

  /** True when a live transport is attached, so `send` will actually transmit.
   * @returns `true` between a successful `open()` and the next `handleClose`/`stop()`. */
  get connected(): boolean {
    return this.transport !== null;
  }

  /** True between `start` and `stop`: a dropped transport will reconnect. Lets a
   * caller distinguish "reconnecting" (queue + retry) from "stopped" (give up).
   * @returns `true` from `start()` until the matching `stop()`, regardless of the transport's
   * own connected state. */
  get running(): boolean {
    return this.running_;
  }

  /** Estimated server clock.
   * @returns `this.now() + serverOffsetMs`, where `serverOffsetMs` is set from the `welcome`
   * frame's `server_time` (and refined by each accepted `time_pong` sample).
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const t: number = client.serverNow();
   * ```
   */
  serverNow(): number {
    return this.now() + this.serverOffsetMs;
  }

  /** Pre-seeds the sequence watermark from a current-state snapshot's `seq`, so the first
   * `Welcome`'s existing gap-check (`current_seq >= nextExpected`) only triggers a resync for
   * whatever committed AFTER the snapshot was read, never a full replay from the start. Must be
   * called BEFORE the first `open()` — calling it after a connection has already advanced
   * `nextExpected` further would incorrectly move the watermark BACKWARD.
   * @param seq The snapshot's own `seq` field — the caller has already applied every document as
   * of this point.
   * @example
   * ```ts
   * declare const client: WsClient;
   * client.seedWatermark(42);
   * ```
   */
  seedWatermark(seq: number): void {
    this.nextExpected = Math.max(this.nextExpected, seq + 1);
  }

  /** One connection attempt: bumps `connGeneration`, awaits `opts.connect`, and on success arms
   * the Welcome watchdog; on failure schedules a reconnect instead. `running_` is re-checked
   * immediately after `opts.connect` resolves, together with `connGeneration`; a `stop()` call
   * (or a `stop()` then `start()`) while the connect is pending closes and discards the resolved
   * transport rather than adopting it unwatched. The transport's `onClose` acts only while its
   * own generation is current, so a replaced transport's late close cannot tear down its
   * successor.
   * Called by `start()` and by `scheduleReconnect`'s resolved sleep. Not exported.
   * @returns Resolves once this attempt has either armed the watchdog or scheduled a retry.
   * @example
   * ```
   * // called from start() and scheduleReconnect(); not part of the public API
   * await this.open();
   * ```
   */
  private async open(): Promise<void> {
    if (!this.running_) return;
    const gen = ++this.connGeneration;
    try {
      const transport = await this.opts.connect({
        onMessage: (d) => this.handleFrame(d, gen),
        // Same generation guard as the `welcome`/`resync_end` arms: a close event from a
        // replaced transport must not tear down the current one.
        onClose: () => {
          if (gen === this.connGeneration) this.handleClose();
        },
      });
      // A `stop()` then `start()` while this connect was pending leaves `running_` true again
      // but bumps `connGeneration`; the superseded attempt must not adopt its transport.
      if (!this.running_ || gen !== this.connGeneration) {
        transport.close();
        return;
      }
      this.transport = transport;
      // Hello is the FIRST outgoing frame on every open (including internal
      // reconnects). Cold-start-ness is the instance's own open history, never
      // derived from `nextExpected` (see `#hasEverOpened`'s field doc).
      const isColdStart = !this.#hasEverOpened;
      this.#hasEverOpened = true;
      this.send({
        type: "hello",
        world: this.opts.world,
        last_seq: isColdStart ? null : this.nextExpected - 1,
      });
      // reconnectAttempt resets on WELCOME (handleFrame's "welcome" case), not
      // here: a server that accepts the socket but never sends Welcome must
      // keep backing off on each watchdog-close/reconnect cycle, not retry at
      // the base delay forever (that would amplify load against exactly the
      // degraded server the watchdog exists to escape).
      this.armWelcomeWatchdog();
    } catch {
      // A superseded attempt (stopped, or replaced by a later `open()`) that fails owns no
      // state: a reconnect or a connect-failure report here would act on the current attempt.
      if (!this.running_ || gen !== this.connGeneration) return;
      this.scheduleReconnect();
    }
  }

  /** Close handling for the current connection: disarms the watchdog, clears `this.transport`,
   * fails every in-flight correlated request with "connection closed", and — if still `running_`
   * (not a `stop()`-triggered close) — schedules a reconnect. `open()` wires the transport's
   * `onClose` to call this only while that transport's own generation equals `connGeneration`,
   * so a replaced transport's late close never reaches it. Not exported.
   * @example
   * ```
   * // wired in open(): onClose: () => { if (gen === this.connGeneration) this.handleClose(); }
   * this.handleClose();
   * ```
   */
  private handleClose(): void {
    this.clearWelcomeWatchdog();
    this.transport = null;
    // In-flight requests were sent on the now-dead socket; a reconnect will not
    // replay them, so reject rather than leave them hanging until timeout.
    this.failPending("connection closed");
    this.safeEmit(() => this.opts.handlers.onDisconnected?.());
    if (this.running_) this.scheduleReconnect();
  }

  /** Schedule the next `open()` attempt after an exponential-with-full-jitter delay:
   * `min(backoffMaxMs, backoffBaseMs * 2**attempt) * (0.5 + random()*0.5)`. `reconnectAttempt`
   * increments on every call and resets ONLY on a successful Welcome (`handleFrame`'s
   * `"welcome"` case), not on socket `open` — so a server that accepts the socket but never
   * welcomes keeps backing off across watchdog-close/reconnect cycles instead of retrying at
   * the base delay forever. While this client has never been welcomed, each call also reports the
   * failure run to `WsClientHandlers.onConnectFailure` (with the running count, starting at 1)
   * before sleeping; after the first `welcome` it never does, so a mid-session drop is silent.
   * Not exported.
   * @example
   * ```
   * // called from open()'s catch and from handleClose(); not part of the public API
   * this.scheduleReconnect();
   * ```
   */
  private scheduleReconnect(): void {
    const attempt = this.reconnectAttempt++;
    if (!this.#hasEverWelcomed) {
      this.safeEmit(() => this.opts.handlers.onConnectFailure?.(attempt + 1));
    }
    const ceiling = Math.min(
      this.backoffMaxMs,
      this.backoffBaseMs * 2 ** attempt,
    );
    const delay = ceiling * (0.5 + Math.random() * 0.5); // full jitter (half..full)
    void this.sleep(delay).then(() => this.open());
  }

  /** Sends a `time_ping` stamped with `this.now()`; the `time_pong` reply refines
   * `serverOffsetMs`.
   * @example
   * ```
   * // called after a resync completes and after each pong reply; not part of the public API
   * this.sendTimePing();
   * ```
   */
  private sendTimePing(): void {
    this.send({ type: "time_ping", client_t0: this.now() });
  }

  /** Parse (`parseServerMsg`, Zod-validated against `ServerMsgSchema` — malformed/unknown JSON
   * is silently dropped) and dispatch one inbound text frame by `msg.type`. `gen` is the
   * `connGeneration` this connection's `onMessage` closure was created with (stamped in
   * `open()` before the connect `await`); ONLY the `"welcome"`, `"resync_begin"`, `"resync_end"` and (for a
   * join-refusing code) `"error"` cases compare `gen` against `this.connGeneration` — every
   * other frame type (`event`, `reject`,
   * `move_stream`, chat/search/pathfind replies, etc.) acts regardless of generation, because
   * those either carry their own `request_id` correlation (dropped harmlessly if the requester
   * already gave up) or are idempotent/order-tolerant on the applied-seq watermark.
   * @param text The raw frame text off the socket.
   * @param gen This connection's `connGeneration`, captured when its `onMessage` closure was
   * created.
   * @example
   * ```
   * // wired as onMessage in open(): this.opts.connect({ onMessage: (d) => this.handleFrame(d, gen), ... })
   * declare const text: string;
   * declare const gen: number;
   * this.handleFrame(text, gen);
   * ```
   */
  private handleFrame(text: string, gen: number): void {
    const msg = parseServerMsg(text);
    if (!msg) return;
    switch (msg.type) {
      case "welcome":
        // Generation guard: a Welcome queued on a since-superseded connection
        // (e.g. already in flight when the watchdog closed it) must not act
        // on the CURRENT connection's state — in particular it must not
        // disarm the current connection's own watchdog.
        if (gen !== this.connGeneration) break;
        this.clearWelcomeWatchdog();
        this.welcomedGeneration = gen;
        // "Connection established" means welcomed, not merely socket-opened —
        // reset here so an accepted-but-degraded server (open, never welcomes)
        // keeps backing off instead of retrying at the base delay forever.
        this.reconnectAttempt = 0;
        this.#hasEverWelcomed = true;
        this.#bestRttMs = null;
        this.serverOffsetMs = msg.server_time - this.now();
        this.safeEmit(() => this.opts.handlers.onWelcome?.(msg));
        // Catch up anything applied-after our watermark (initial sync or a
        // reconnect gap). Idempotent: the server replays from from_seq.
        if (msg.current_seq >= this.nextExpected) {
          this.send({ type: "resync_request", from_seq: this.nextExpected });
          // onResyncComplete fires on the resulting resync_end.
        } else {
          // Already caught up: no replay will arrive, so signal completion now.
          this.safeEmit(() => this.opts.handlers.onResyncComplete?.());
          this.sendTimePing();
        }
        break;
      case "event":
        this.applyEvent(msg.command, msg.intent_id);
        break;
      case "reject":
        this.safeEmit(() => this.opts.handlers.onReject?.(msg.intent_id, msg.reason, msg.detail ?? null));
        break;
      case "resync_begin":
        // Generation guard (mirrors "resync_end"): a superseded connection says nothing about
        // the current one. `nextExpected` is what this client still lacks; a replay starting
        // above it leaves a hole.
        if (gen === this.connGeneration && msg.from_seq > this.nextExpected) {
          this.safeEmit(() => this.opts.handlers.onReplayGap?.());
        }
        break;
      case "resync_end":
        // Generation guard (mirrors "welcome"): a superseded connection's
        // queued resync_end must not fire onResyncComplete on the successor.
        if (gen !== this.connGeneration) break;
        this.nextExpected = Math.max(this.nextExpected, msg.current_seq + 1);
        this.safeEmit(() => this.opts.handlers.onResyncComplete?.());
        this.sendTimePing();
        break;
      case "time_pong": {
        // NTP-style estimate: the server stamped `server_t` about midway through the round trip.
        const t1 = this.now();
        const rtt = t1 - msg.client_t0;
        if (this.#bestRttMs !== null && rtt > TIME_SAMPLE_ALWAYS_OK_MS && rtt > 2 * this.#bestRttMs) break;
        this.#bestRttMs = this.#bestRttMs === null ? rtt : Math.min(this.#bestRttMs, rtt);
        this.serverOffsetMs = msg.server_t - (msg.client_t0 + t1) / 2;
        break;
      }
      case "ping":
        this.send({ type: "pong" });
        this.sendTimePing();
        break;
      case "error":
        // A refused join is terminal, and only for the CURRENT connection before its own
        // Welcome (same guard shape as the `welcome`/`resync_end` arms): an in-session
        // `forbidden` (a refused fog reset, say) is not a refused join, and a frame from a
        // superseded connection says nothing about this one. `internal` is transient and keeps
        // the reconnect loop running.
        if (
          (msg.code === "world_not_found" || msg.code === "forbidden") &&
          this.welcomedGeneration !== gen &&
          gen === this.connGeneration
        ) {
          const refused = msg.code;
          this.stop();
          this.safeEmit(() => this.opts.handlers.onJoinRefused?.(refused));
        }
        // What this client sent was refused, such as a tool with a name the server does not take.
        // Nothing waits for the frame, so the host hears it here.
        if (msg.code === "bad_message") this.safeEmit(() => this.opts.handlers.onError?.(new Error(msg.message)));
        break;
      case "evicted":
        // The server ended this connection on purpose (a deleted world or account, a sign-out
        // everywhere, or a membership or role change). Stop first (running=false → the onClose
        // path will not schedule a reconnect), then let the owner decide: leave the world, or
        // open a new session after a role change.
        this.stop();
        this.safeEmit(() => this.opts.handlers.onEvicted?.(msg.reason));
        break;
      case "search_result": {
        const p = this.pending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.request_id);
          (p.resolve as (r: WireSearchHit[]) => void)(msg.hits);
        }
        break;
      }
      case "search_error": {
        const p = this.pending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.request_id);
          p.reject(new Error(msg.message));
        }
        // A live subscription that errors server-side is dropped.
        this.subscriptions.delete(msg.request_id);
        break;
      }
      case "path_result": {
        const p = this.pending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.request_id);
          (p.resolve as (r: PathResult) => void)({
            path: msg.path,
            cost: msg.cost,
            arrested: msg.arrested,
            truncated: msg.truncated,
            budgetCells: msg.budget_cells,
          });
        }
        break;
      }
      case "path_error": {
        const p = this.pending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.request_id);
          p.reject(new PathfindError(msg.message, msg.reason));
        }
        break;
      }
      case "move_stream": {
        // Map wire snake_case to camelCase MoveStream for all consumers.
        const stream: MoveStream = {
          requestId: msg.request_id,
          tokenId: msg.token_id,
          mover: msg.mover,
          scene: msg.scene,
          startServerMs: msg.start_server_ms,
          durationMs: msg.duration_ms,
          stop: msg.stop,
          samples: msg.samples.map((s) => ({ tMs: s.t_ms, pos: s.pos })),
          moverVision: msg.mover_vision
            ? msg.mover_vision.map((v) => ({ tMs: v.t_ms, polygons: v.polygons as [number, number][][] }))
            : null,
          moverLight: msg.mover_light
            ? msg.mover_light.map((l) => ({
                tMs: l.t_ms,
                pos: l.pos,
                bright: l.bright,
                dim: l.dim,
                color: l.color,
                intensity: l.intensity,
                falloff: l.falloff,
                angle: l.angle,
                rotation: l.rotation,
                polygons: l.polygons as [number, number][][],
              }))
            : null,
          cost: msg.cost,
          truncated: msg.truncated,
        };
        // The mover's own request, when the frame answers one.
        const move = this.pendingMoves.get(msg.request_id);
        if (move?.waiting.delete(stream.tokenId)) {
          move.reply.streams.push(stream);
          this.settleMove(msg.request_id);
        }
        // Broadcast to all registered listeners (mover + observers).
        for (const cb of this.moveStreamListeners) {
          this.safeEmit(() => cb(stream));
        }
        break;
      }
      case "move_error": {
        // Arrives before or after the streams of the tokens that moved.
        const move = this.pendingMoves.get(msg.request_id);
        if (move) {
          for (const token of msg.tokens) move.waiting.delete(token);
          move.reply.refused = { tokens: msg.tokens, error: refusalError(msg) };
          this.settleMove(msg.request_id);
        }
        break;
      }
      case "chat_error": {
        // A rejected send/edit/delete: reject the correlated op so the composer
        // surfaces the reason (already classified server-side — no leak).
        const p = this.chatPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.chatPending.delete(msg.request_id);
          p.reject(new Error(msg.message));
        }
        break;
      }
      case "door_toggle_error": {
        // A rejected door toggle: reject the correlated request so the clicking user gets
        // the toast (the wording is already the role-appropriate one — uniform for a
        // non-GM, diagnostic for a GM — applied server-side by `door_toggle_wire_message`).
        const p = this.doorPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.doorPending.delete(msg.request_id);
          p.reject(new Error(msg.message));
        }
        break;
      }
      case "place_effect_error": {
        // A refused module placement: reject the correlated request with the server's
        // role-conditioned wording (uniform for a non-GM).
        const p = this.placePending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.placePending.delete(msg.request_id);
          p.reject(new Error(msg.message));
        }
        break;
      }
      case "portal_choice_error": {
        // A refused portal answer or re-open: reject the correlated request. `refusalError`
        // maps the paused reason to `SessionPausedError`; every other refusal keeps the
        // server's role-conditioned (uniform for a non-GM) wording.
        const p = this.portalPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.portalPending.delete(msg.request_id);
          p.reject(refusalError(msg));
        }
        break;
      }
      case "portal_offer":
        this.safeEmit(() =>
          this.opts.handlers.onPortalOffer?.({
            offerId: msg.offer_id,
            scene: msg.scene,
            token: msg.token,
            prompt: msg.prompt,
            options: msg.options,
            gmOnly: msg.gm_only,
            owner: msg.owner,
          }),
        );
        break;
      case "combat_error": {
        // A rejected combat intent: reject the correlated entry directly by request_id.
        const p = this.combatPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.combatPending.delete(msg.request_id);
          p.reject(refusalError(msg));
        }
        break;
      }
      case "combat_result": {
        // An accepted combat intent: resolve now if its event already applied
        // (nextExpected > seq — the reply arrived after the broadcast), else record the seq
        // and let `applyEvent`'s post-apply sweep resolve it once that event applies.
        const p = this.combatPending.get(msg.request_id);
        if (p) {
          if (msg.seq < this.nextExpected) {
            clearTimeout(p.timer);
            this.combatPending.delete(msg.request_id);
            p.resolve();
          } else {
            p.seq = msg.seq;
          }
        }
        break;
      }
      case "undo_result": {
        const p = this.undoPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.undoPending.delete(msg.request_id);
          p.resolve({ request_id: msg.request_id, now: msg.now, warnings: msg.warnings });
        }
        break;
      }
      case "undo_error": {
        const p = this.undoPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.undoPending.delete(msg.request_id);
          p.reject(new UndoError(msg.reason, msg.detail));
        }
        break;
      }
      case "tab_call":
        this.safeEmit(() =>
          this.opts.handlers.onTabCall?.({ callId: msg.call_id, tool: msg.tool, input: msg.input }),
        );
        break;
      case "call_command_result": {
        const p = this.commandPending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.commandPending.delete(msg.request_id);
          if (msg.result.ok) {
            const { value, image } = msg.result;
            p.resolve(image ? new TabToolImage(image.mime_type, image.data, value) : value);
          }
          else p.reject(new CallCommandError(msg.result.reason, msg.result.detail ?? null));
        }
        break;
      }
      case "merge_result": {
        const p = this.mergePending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.mergePending.delete(msg.request_id);
          p.resolve(msg.outcome);
        }
        break;
      }
      case "merge_error": {
        const p = this.mergePending.get(msg.request_id);
        if (p) {
          clearTimeout(p.timer);
          this.mergePending.delete(msg.request_id);
          p.reject(new MergeIntentError(msg.reason));
        }
        break;
      }
      case "search_update": {
        const handler = this.subscriptions.get(msg.request_id);
        if (handler) this.safeEmit(() => handler(msg.hits));
        break;
      }
      case "asset_changed":
        this.safeEmit(() =>
          this.opts.handlers.onAssetChanged?.({ uuid: msg.uuid, op: msg.op, version: msg.version }),
        );
        break;
      case "scene_ping":
        this.safeEmit(() =>
          this.opts.handlers.onScenePing?.({ scene: msg.scene, x: msg.x, y: msg.y, user: msg.user }),
        );
        break;
      case "emote":
        this.safeEmit(() =>
          this.opts.handlers.onEmote?.({ scene: msg.scene, token: msg.token, user: msg.user, emote: msg.emote }),
        );
        break;
      case "ruler":
        this.safeEmit(() =>
          this.opts.handlers.onRuler?.({
            from: msg.from,
            scene: msg.scene,
            points: msg.points,
            active: msg.active,
            origin: msg.origin,
          }),
        );
        break;
      case "explored_fog_reset":
        this.safeEmit(() =>
          this.opts.handlers.onExploredFogReset?.({ scene: msg.scene, user: msg.user, level: msg.level }),
        );
        break;
      case "modules_changed":
        this.safeEmit(() => this.opts.handlers.onModulesChanged?.());
        break;
      case "presence":
        this.safeEmit(() => this.opts.handlers.onPresence?.(msg.user, msg.online));
        break;
      case "agent_presence":
        this.safeEmit(() => this.opts.handlers.onAgentPresence?.(msg.user, msg.connected));
        break;
      case "member_profile":
        this.safeEmit(() =>
          this.opts.handlers.onMemberProfile?.({
            user: msg.user,
            username: msg.username,
            colour: msg.colour,
            pronouns: msg.pronouns,
            hasAvatar: msg.has_avatar,
          }),
        );
        break;
      case "scrolling_text":
        this.safeEmit(() =>
          this.opts.handlers.onScrollingText?.({
            scene: msg.scene,
            token: msg.token,
            text: msg.text,
            gmOnly: msg.gm_only,
          }),
        );
        break;
      case "audio_error":
        this.safeEmit(() => this.opts.handlers.onAudioError?.(msg.reason));
        break;
      case "vfx":
        this.safeEmit(() =>
          this.opts.handlers.onVfx?.({
            scene: msg.scene, user: msg.user, asset: msg.asset, x: msg.x, y: msg.y,
            scale: msg.scale, rotation: msg.rotation, durationMs: msg.duration_ms,
            sound: msg.sound, elevation: msg.elevation, id: msg.id,
          }),
        );
        break;
      case "present_note":
        this.settlePresented(msg.note_id);
        this.safeEmit(() =>
          this.opts.handlers.onPresentNote?.({ noteId: msg.note_id, presentedBy: msg.presented_by }),
        );
        break;
      case "scene_derived": {
        const handler = this.sceneSubs.get(msg.request_id);
        if (handler) this.safeEmit(() => handler({ payload: msg.payload, computedAtSeq: msg.computed_at_seq }));
        const init = this.scenePending.get(msg.request_id);
        if (init) {
          clearTimeout(init.timer);
          this.scenePending.delete(msg.request_id);
          init.resolve({
            unsubscribe: () => {
              this.sceneSubs.delete(msg.request_id);
              this.send({ type: "scene_unsubscribe", request_id: msg.request_id });
            },
          });
        }
        break;
      }
      case "scene_error": {
        const init = this.scenePending.get(msg.request_id);
        if (init) {
          clearTimeout(init.timer);
          this.scenePending.delete(msg.request_id);
          init.reject(new Error(msg.message));
        }
        this.sceneSubs.delete(msg.request_id);
        break;
      }
    }
  }

  /**
   * Core.subscribeSearch — live top-N search. Resolves once the initial result
   * arrives (and fires `onUpdate` for it); subsequent server pushes fire
   * `onUpdate(hits)`. `unsubscribe()` stops updates and tells the server. On
   * disconnect the subscription is dropped and a pending initial rejects.
   * @param query The full-text query string.
   * @param opts Live-search options.
   * @param onUpdate Fires with the current top-N hits on the initial result and every
   * subsequent `search_update` push.
   * @returns A handle whose `unsubscribe()` stops updates and sends `{ type: "unsubscribe" }`.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const handle = await client.subscribeSearch("goblin", {}, (hits) => console.log(hits.length));
   * handle.unsubscribe();
   * ```
   */
  subscribeSearch(
    query: string,
    opts: WsSubscribeSearchOptions,
    onUpdate: (hits: WireSearchHit[]) => void,
  ): Promise<SubscriptionHandle> {
    const request_id = randomUuid();
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<SubscriptionHandle>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      this.subscriptions.set(request_id, onUpdate);
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        this.subscriptions.delete(request_id);
        reject(new RequestTimeoutError("subscribe request timeout"));
      }, timeoutMs);
      this.pending.set(request_id, {
        resolve: (hits) => {
          this.safeEmit(() => onUpdate(hits as WireSearchHit[]));
          resolve({
            unsubscribe: () => {
              this.subscriptions.delete(request_id);
              this.send({ type: "unsubscribe", request_id });
            },
          });
        },
        reject,
        timer,
      });
      this.send({
        type: "search",
        request_id,
        query,
        limit: opts.limit ?? 20,
        doc_types: opts.docTypes ?? [],
      });
    });
  }

  /**
   * Subscribe to a SceneDerived channel. Resolves once the first frame arrives;
   * `onUpdate` fires for every frame. Rejects on `scene_error`, timeout, or no
   * transport. Dropped on disconnect (WorldSession re-subscribes on reconnect).
   * @param channel The SceneDerived channel name to subscribe to.
   * @param onUpdate Fires with `{ payload, computedAtSeq }` for every frame delivered on this
   * subscription.
   * @param opts Subscription options.
   * @returns A handle whose `unsubscribe()` drops the channel and sends `scene_unsubscribe`.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const sub = await client.subscribeScene("vision", (frame) => console.log(frame.computedAtSeq));
   * sub.unsubscribe();
   * ```
   */
  subscribeScene(
    channel: string,
    onUpdate: (frame: SceneFrame) => void,
    opts: WsSubscribeSceneOptions = {},
  ): Promise<SceneSubscription> {
    const request_id = randomUuid();
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<SceneSubscription>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      this.sceneSubs.set(request_id, onUpdate);
      const timer = setTimeout(() => {
        this.scenePending.delete(request_id);
        this.sceneSubs.delete(request_id);
        reject(new RequestTimeoutError("scene subscribe timeout"));
      }, timeoutMs);
      this.scenePending.set(request_id, { resolve, reject, timer });
      // `as_user` (GM-only see-as-player) and `level` are omitted unless set; the server
      // gates/resolves `as_user` and defaults `level` to implicit ground.
      this.send({
        type: "scene_subscribe",
        request_id,
        channel,
        ...(opts.asUser ? { as_user: opts.asUser } : {}),
        ...(opts.level !== undefined ? { level: opts.level } : {}),
      });
    });
  }

  /**
   * Issue a correlated pathfind request and resolve with the computed path when
   * the matching `path_result` reply arrives. Rejects on a `path_error` frame or
   * after `timeoutMs`. The wire field is `footprint_radius`; the method param is
   * `footprintRadius` (camelCase per project convention).
   *
   * `token`, when given, names the token the route is for: the server derives the footprint from
   * it and IGNORES `footprintRadius` entirely — the client value is honored only when `token` is
   * omitted (an explicitly hypothetical preview with no preview-equals-execution guarantee).
   * @param scene The scene id to route through.
   * @param start Starting `[x, y]` grid/world coordinate.
   * @param waypoints Ordered `[x, y]` waypoints the route must pass through.
   * @param footprintRadius Hypothetical mover footprint radius; ignored server-side when
   * `token` is given.
   * @param token Optional token id the route is for; when present the server derives the
   * footprint from the token and this method's `footprintRadius` argument is not honored.
   * @param opts Request options; `timeoutMs` (how long to wait for `path_result`/`path_error`
   * before rejecting) defaults to 10000.
   * @returns The computed path, cost, and whether it was cut short by a visible arrest region.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const result = await client.pathfind("scene-1", [0, 0], [[5, 5]], 0.5);
   * ```
   */
  pathfind(
    scene: string,
    start: [number, number],
    waypoints: [number, number][],
    footprintRadius: number,
    token?: string,
    opts: WsTimeoutOptions = {},
  ): Promise<PathResult> {
    const request_id = randomUuid();
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<PathResult>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new RequestTimeoutError("pathfind request timeout"));
      }, timeoutMs);
      this.pending.set(request_id, { resolve: resolve as (r: PendingResult) => void, reject, timer });
      this.send({
        type: "pathfind",
        request_id,
        scene,
        start,
        waypoints,
        footprint_radius: footprintRadius,
        ...(token ? { token } : {}),
      });
    });
  }

  /**
   * Issue a correlated move-execution request for one or more tokens, which the server writes as
   * one change. Resolves once every token has its answer: a `move_stream` frame for a token that
   * moved, or the `move_error` frame naming the refused ones. Rejects when every token is refused,
   * or after `timeoutMs`. Pure transport mirror — no client-side movement logic. All scene viewers
   * (mover + observers) also receive each stream via `onMoveStream`.
   * @param scene The scene id the tokens are on.
   * @param moves The tokens, each once, with the way each is to go.
   * @param opts Request options; `timeoutMs` (how long to wait for the answers before rejecting)
   * defaults to 10000.
   * @param requestId The request's correlation token. A caller that will undo the move passes its
   * own, since the change the move writes carries it as its `intent_id`.
   * @returns The mover's streams (full trajectory + `moverVision`) and the refused tokens;
   * observers instead receive their own clipped copy via `onMoveStream`, never through this
   * promise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const reply = await client.moveRequest("scene-1", [{ tokenId: "token-1", path: [[0, 0], [1, 1]] }]);
   * ```
   */
  moveRequest(
    scene: string,
    moves: TokenPath[],
    opts: WsTimeoutOptions = {},
    requestId: string = randomUuid(),
  ): Promise<MoveReply> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<MoveReply>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.pendingMoves.delete(requestId);
        reject(new RequestTimeoutError("move_request timeout"));
      }, timeoutMs);
      const waiting = new Set(moves.map((m) => m.tokenId));
      this.pendingMoves.set(requestId, { waiting, reply: { streams: [], refused: null }, resolve, reject, timer });
      this.send({
        type: "move_request",
        request_id: requestId,
        scene,
        moves: moves.map((m) => ({ token_id: m.tokenId, path: m.path })),
      });
    });
  }

  /** Settles a move request once each of its tokens has an answer.
   * @param requestId The request's correlation token.
   * @example
   * ```
   * // private method; not part of the public API
   * this.settleMove("request-1");
   * ```
   */
  private settleMove(requestId: string): void {
    const move = this.pendingMoves.get(requestId);
    if (!move || move.waiting.size > 0) return;
    clearTimeout(move.timer);
    this.pendingMoves.delete(requestId);
    const { reply } = move;
    if (reply.streams.length === 0 && reply.refused) move.reject(reply.refused.error);
    else move.resolve(reply);
  }

  /**
   * Send a GM-only audio-transport op. Fire-and-forget on the wire: there is no success
   * reply (the broadcast `event` echo of the `audio-state` Update is the confirmation) and no
   * correlation id — a refusal arrives as `onAudioError`, not a rejected promise.
   * @param op The transport operation to apply.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.audioTransport({ type: "stop_all" });
   * ```
   */
  audioTransport(op: WireAudioOp): void {
    this.send({ type: "audio_transport", op });
  }

  /**
   * Set (or clear) this connection's spatial-audio listening token. Fire-and-forget: sends
   * `{"type":"audio_listen_as","token":...}` with no correlated reply; takes effect on the next
   * `"audibility"` channel push.
   * @param token The token to listen as, or `null` to clear the override.
   * @example
   * ```ts
   * declare const client: WsClient;
   * client.audioListenAs("tok-1");
   * client.audioListenAs(null); // clears the override
   * ```
   */
  audioListenAs(token: string | null): void {
    this.send({ type: "audio_listen_as", token });
  }

  /**
   * GM-only: purge explored-fog memory for `scene`, optionally narrowed to one user and/or
   * one level. Fire-and-forget on the wire: there is no correlated success reply (the
   * `explored_fog_reset` broadcast — delivered to every connection, including this one — is
   * the confirmation); a refusal arrives as a generic `onError`.
   * @param scene The scene whose explored memory is reset.
   * @param opts Optionally narrow the reset to one `user` and/or one `level`.
   * @example
   * ```ts
   * declare const client: WsClient;
   * client.resetExploredFog("scene-1");
   * client.resetExploredFog("scene-1", { user: "player-1" });
   * ```
   */
  resetExploredFog(scene: string, opts?: ResetExploredFogOptions): void {
    this.send({ type: "reset_explored_fog", scene, user: opts?.user, level: opts?.level });
  }

  /**
   * Subscribe to broadcast MoveStream frames. Called for every recipient (mover + observers)
   * whenever a token's server-authoritative move completes. Returns an unsubscribe function.
   * Listeners survive reconnects; a caller that subscribes once keeps receiving across drops.
   * @param cb Fires with every `MoveStream` frame delivered to this connection, from ANY scene
   * in the world — `WsClient` is a per-world connection with no notion of a "current scene",
   * and the server's per-recipient egress clip (`ws::conn::clip_move_stream`) filters only
   * by vision/GM-trust, never by scene (a GM with no active see-as gets the full unclipped
   * stream regardless of scene). Filtering to a viewed scene via `MoveStream.scene` is the
   * CALLER's responsibility (see `worldSession`'s `onMoveStream` handler).
   * @returns An unsubscribe function that removes `cb` from the listener set.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const off = client.onMoveStream((s) => console.log(s.tokenId));
   * off();
   * ```
   */
  onMoveStream(cb: (s: MoveStream) => void): () => void {
    this.moveStreamListeners.add(cb);
    return () => this.moveStreamListeners.delete(cb);
  }

  /** Register a correlated chat op: resolves (success-assumed) when no
   * `chat_error` arrives within the window, rejects with the server's reason
   * when one does. The timer is unref'd where supported so it never keeps a
   * test's event loop alive.
   * @param request_id The op's correlation id (already sent on the wire by the caller).
   * @returns Resolves (void) after `CHAT_ERROR_WINDOW_MS` with no error; rejects immediately
   * if a matching `chat_error` arrives first.
   * @example
   * ```
   * // called from sendChatMessage/editChatMessage/deleteChatMessage; not part of the public API
   * declare const request_id: string;
   * const p = this.trackChatOp(request_id);
   * ```
   */
  private trackChatOp(request_id: string): Promise<void> {
    return this.awaitSilence(this.chatPending, request_id);
  }

  /**
   * Send a chat message. Resolution is SILENCE-BASED, not acknowledged: `trackChatOp`
   * resolves when `CHAT_ERROR_WINDOW_MS` elapses with no correlated `chat_error`. There is
   * no ack frame, and the broadcast Event echo carries no `request_id` correlating it back
   * to this promise — the only settle paths are that timer, a `chat_error` reject, and a
   * disconnect reject (an op sent on a socket that will not answer has an unknown fate, so
   * it rejects rather than resolving silently). Rejects with the server's
   * player-presentable reason on a correlated `chat_error`; the composer surfaces the
   * rejection instead of it vanishing.
   * @param opts Send options.
   * @returns Resolves (void) once the send is accepted; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.sendChatMessage({ channel: "main", content: "hello" });
   * ```
   */
  sendChatMessage(opts: ChatSendOptions): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({
      type: "send_message",
      request_id,
      channel: opts.channel,
      content: opts.content,
      actor_owner: opts.actorOwner ?? null,
      audience: opts.audience ?? { kind: "public" },
      ...(opts.system !== undefined ? { system: opts.system } : {}),
    });
    return p;
  }

  /** Edit an existing chat message. Resolves/rejects like `sendChatMessage`; the
   * server enforces edit ownership and rejects via a correlated `chat_error`.
   * @param messageId The message document id to edit.
   * @param content The replacement content.
   * @returns Resolves (void) once the edit is accepted; rejects with the server's reason
   * otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.editChatMessage("msg-1", "corrected text");
   * ```
   */
  editChatMessage(messageId: string, content: string): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({ type: "edit_message", request_id, message_id: messageId, content });
    return p;
  }

  /** Delete an existing chat message. Resolves/rejects like `sendChatMessage`; the
   * server enforces delete ownership and rejects via a correlated `chat_error`.
   * @param messageId The message document id to delete.
   * @returns Resolves (void) once the delete is accepted; rejects with the server's reason
   * otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.deleteChatMessage("msg-1");
   * ```
   */
  deleteChatMessage(messageId: string): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({ type: "delete_message", request_id, message_id: messageId });
    return p;
  }

  /** GM-only roll correction. Resolves/rejects like `sendChatMessage`; the
   * server rejects a non-GM sender via a correlated `chat_error`.
   * @param messageId The message carrying the targeted roll.
   * @param rollId The targeted roll's stable id.
   * @param ops The targeted mutation(s) to apply.
   * @returns Resolves (void) once the recalc is accepted; rejects with the
   * server's player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.recalcRoll("msg-1", "roll-1", [{ kind: "reroll_dice", ids: [0] }]);
   * ```
   */
  recalcRoll(messageId: string, rollId: string, ops: WireRecalcOp[]): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({ type: "recalc_roll", request_id, message_id: messageId, roll_id: rollId, ops });
    return p;
  }

  /** GM-only reveal or conceal of a stored message. Resolves/rejects like
   * `sendChatMessage`; the server rejects a non-GM sender, an unknown or deleted
   * message, or a whisper naming a non-member via a correlated `chat_error`.
   * @param messageId The message whose audience changes.
   * @param audience The replacement readership.
   * @returns Resolves (void) once the revision is accepted; rejects with the
   * server's player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.reviseAudience("msg-1", { kind: "public" });
   * ```
   */
  reviseAudience(messageId: string, audience: WireAudience): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({ type: "revise_audience", request_id, message_id: messageId, audience });
    return p;
  }

  /** Draw one or more rows from a `table` document, posted as one chat message.
   * Resolves/rejects like `sendChatMessage`; a refusal (unknown table, no READ,
   * cycle, etc.) rejects via a correlated `chat_error`.
   * @param opts Draw options.
   * @returns Resolves (void) once the draw is accepted; rejects with the
   * server's player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.drawTable({ tableId: "t1", channel: "general" });
   * ```
   */
  drawTable(opts: DrawTableOptions): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.send({
      type: "draw_table",
      request_id,
      table_id: opts.tableId,
      channel: opts.channel,
      count: opts.count ?? 1,
      actor_owner: opts.actorOwner ?? null,
      audience: opts.audience ?? { kind: "public" },
    });
    return p;
  }

  /** GM-only: ask the server to tell every connected client to open a shared note. Resolves as
   * soon as the server's `present_note` broadcast for the note arrives (the presenter receives it
   * too), or after `CHAT_ERROR_WINDOW_MS` of silence; a refusal (not a GM, unknown note, note not shared with
   * players, rate limit) rejects via a correlated `chat_error`.
   * @param noteId The `note` document to present.
   * @returns Resolves (void) once the request is accepted; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.presentNote("note-1");
   * ```
   */
  presentNote(noteId: string): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackChatOp(request_id);
    this.presentRequests.set(request_id, noteId);
    const forget = (): void => void this.presentRequests.delete(request_id);
    p.then(forget, forget);
    this.send({ type: "present_note", request_id, note_id: noteId });
    return p;
  }

  /** Resolves every in-flight `presentNote` request for `noteId`: the server's `present_note`
   * broadcast is its acceptance, so the request needs no silence window.
   * @param noteId The presented note named by the broadcast.
   * @example
   * ```
   * // called from the present_note frame handler; not part of the public API
   * this.settlePresented("note-1");
   * ```
   */
  private settlePresented(noteId: string): void {
    for (const [request_id, presented] of this.presentRequests) {
      if (presented !== noteId) continue;
      const p = this.chatPending.get(request_id);
      if (!p) continue;
      clearTimeout(p.timer);
      this.chatPending.delete(request_id);
      p.resolve();
    }
  }

  /** Register a correlated door toggle: resolves (success-assumed) when no
   * `door_toggle_error` arrives within the window, rejects with the server's reason when one
   * does — the same asymmetric settle shape as `trackChatOp` (success is the broadcast Event
   * echo, which carries no `request_id` correlation).
   * @param request_id The toggle's correlation id (already sent on the wire by the caller).
   * @returns Resolves (void) after `CHAT_ERROR_WINDOW_MS` with no error; rejects immediately
   * if a matching `door_toggle_error` arrives first.
   * @example
   * ```
   * // called from toggleDoor; not part of the public API
   * declare const request_id: string;
   * const p = this.trackDoorToggle(request_id);
   * ```
   */
  private trackDoorToggle(request_id: string): Promise<void> {
    return this.trackSilenceSettled(this.doorPending, request_id);
  }

  /** Register a correlated request whose only reply is a refusal: resolves (success-assumed)
   * when the silence window elapses, rejects when the matching refusal frame settles the entry
   * in `pending`. With no open transport the frame cannot be sent, so it rejects at once with
   * `NotConnectedError` instead of resolving success after the window. The shared body of
   * `trackDoorToggle`, `choosePortal`, `openPortal` and `placeEffect`.
   * @param pending The map the request is registered in, keyed by `request_id`.
   * @param request_id The request's correlation id (already sent on the wire by the caller).
   * @returns Resolves (void) after `CHAT_ERROR_WINDOW_MS` with no refusal; rejects when the
   * refusal handler rejects the entry, or immediately when there is no transport.
   * @example
   * ```
   * // called from trackDoorToggle; not part of the public API
   * declare const request_id: string;
   * const p = this.trackSilenceSettled(this.doorPending, request_id);
   * ```
   */
  private trackSilenceSettled(pending: SilencePending, request_id: string): Promise<void> {
    if (!this.transport) return Promise.reject(new NotConnectedError());
    return this.awaitSilence(pending, request_id);
  }

  /** Register `request_id` in `pending` and settle it by silence: the entry resolves once the
   * window elapses with no refusal, and a refusal or a disconnect rejects it through the stored
   * `reject`. The timer is unref'd where supported so it never keeps a test's event loop alive.
   * The one body behind `trackChatOp` and `trackSilenceSettled`.
   * @param pending The map the request is registered in, keyed by `request_id`.
   * @param request_id The request's correlation id.
   * @returns Resolves (void) after `CHAT_ERROR_WINDOW_MS` with no refusal; rejects when the
   * refusal handler or a disconnect rejects the entry.
   * @example
   * ```
   * // called from trackChatOp and trackSilenceSettled; not part of the public API
   * declare const request_id: string;
   * const p = this.awaitSilence(this.chatPending, request_id);
   * ```
   */
  private awaitSilence(pending: SilencePending, request_id: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(request_id);
        resolve();
      }, CHAT_ERROR_WINDOW_MS);
      // Node exposes `unref` on its Timeout objects; browsers don't. The cast + optional
      // call reaches it where present without taking a `@types/node` dependency.
      (
        timer as unknown as {
          /** Node-only: detach the timer from keeping the event loop alive. */
          unref?: () => void;
        }
      ).unref?.();
      pending.set(request_id, { resolve, reject, timer });
    });
  }

  /** Answer a portal offer: pick destination `choice` or decline with `null`. Silence-based
   * success like `toggleDoor`: the broadcast Event of the teleport's commit confirms an accept
   * and a decline replies nothing; only a refusal replies (`portal_choice_error`), rejecting
   * with the server's reason (`SessionPausedError` when the session pause refused the accept).
   * @param offerId The offer being answered (`PortalOfferNotice.offerId`).
   * @param choice The chosen option's `index`, or `null` to decline.
   * @param requestId The request's correlation token. A caller that will undo the teleport passes
   * its own, since the change it writes carries it as its `intent_id`.
   * @returns Resolves (void) once no refusal arrives; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.choosePortal("offer-1", 0);
   * ```
   */
  choosePortal(offerId: string, choice: number | null, requestId: string = randomUuid()): Promise<void> {
    const request_id = requestId;
    const p = this.trackSilenceSettled(this.portalPending, request_id);
    this.send({ type: "choose_portal", request_id, offer_id: offerId, choice });
    return p;
  }

  /** Ask the server to re-issue the offer for a token standing in a portal-choice region. The
   * offer arrives through `WsClientHandlers.onPortalOffer`; a refusal rejects with the server's
   * reason like `choosePortal`.
   * @param token The token that stands in the portal region.
   * @returns Resolves (void) once no refusal arrives; rejects with the server's reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.openPortal("token-1");
   * ```
   */
  openPortal(token: string): Promise<void> {
    const request_id = randomUuid();
    const p = this.trackSilenceSettled(this.portalPending, request_id);
    this.send({ type: "open_portal", request_id, token });
    return p;
  }

  /** Request a door toggle on the named wall. Resolves/rejects like `sendChatMessage`:
   * silence-based success, a correlated `door_toggle_error` rejects with the server's reason
   * (uniform "door rejected" for a non-GM — the refusal class is deliberately not
   * disclosed). The server authorizes positionally (reach + visibility, or GM standing); the
   * client-side reach pre-check in the scene-tools select tool is advisory UX only, never
   * the authority.
   * @param sceneId The scene the wall is on (checked server-side against the wall's own
   * parent, never trusted to select).
   * @param wallId The wall whose door state flips.
   * @param to The target state (`closed`/`open`; `locked` is GM-only).
   * @param requestId The request's correlation token. A caller that will undo the toggle passes
   * its own, since the change it writes carries it as its `intent_id`.
   * @returns Resolves (void) once the toggle is accepted; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.toggleDoor("scene-1", "wall-1", "open");
   * ```
   */
  toggleDoor(sceneId: string, wallId: string, to: DoorState, requestId: string = randomUuid()): Promise<void> {
    const request_id = requestId;
    const p = this.trackDoorToggle(request_id);
    this.send({ type: "toggle_door", request_id, scene_id: sceneId, wall_id: wallId, to });
    return p;
  }

  /** Ask the server to place a module-declared effect over an area. Silence-based success like
   * `toggleDoor`: the broadcast Event of the region create confirms it and only a refusal replies
   * (`place_effect_error`), rejecting with the server's reason (uniform "placement rejected" for
   * a non-GM). The frame carries the area and the caster only; the effect set is the module
   * manifest's, applied by the server, so no client input can choose what a placement does.
   * @param module The installed module's folder id that declares the placement.
   * @param placement The placement declaration id within that module.
   * @param sceneId The scene the region is created on.
   * @param shape The area the player chose, scene units.
   * @param caster The caster token id, required when the declaration's `who` is `caster_owner`.
   * @param requestId The request's correlation token. A caller that will undo the placement passes
   * its own, since the change it writes carries it as its `intent_id`.
   * @returns Resolves (void) once no refusal arrives; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.placeEffect("spells", "fireball", "scene-1", { kind: "circle", points: [0, 0, 3] }, "token-1");
   * ```
   */
  placeEffect(
    module: string,
    placement: string,
    sceneId: string,
    shape: RegionShape,
    caster?: string,
    requestId: string = randomUuid(),
  ): Promise<void> {
    const request_id = requestId;
    const p = this.trackSilenceSettled(this.placePending, request_id);
    this.send({ type: "place_effect", request_id, module, placement, scene_id: sceneId, shape, ...(caster ? { caster } : {}) });
    return p;
  }

  /**
   * Send any one of the combat intent frames (`combat_start`/`combat_pause`/
   * `combat_end`/`combat_advance`/`combat_rewind`/`combat_advance_round`/`combat_rewind_round`/
   * `combat_roll`/`combat_resource`/`combat_sort`/`combat_set_turn`/`combat_set_order`). Resolves once the correlated `combat_result` has arrived AND the broadcast
   * `event` it names has been applied (see `combatPending`'s field doc for the exact rule);
   * the resolved value is `void` because the document store already reflects the event by the
   * time the promise settles. Rejects on a matching `combat_error` or after `timeoutMs`.
   * @param msg The combat frame to send, already carrying its own `request_id`.
   * @param opts Request options; `timeoutMs` (how long to wait for confirmation/`combat_error`
   * before rejecting) defaults to 10000.
   * @returns Resolves (void) once the intent's event has applied; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.combat({ type: "combat_advance", request_id: randomUuid(), combat_id: "c1" });
   * ```
   */
  combat(
    msg: Extract<
      ClientMsg,
      {
        /** Combat frame discriminant literal (matches every `combat_*` tag). */
        type: `combat_${string}`;
      }
    >,
    opts: WsTimeoutOptions = {},
  ): Promise<void> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<void>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.combatPending.delete(msg.request_id);
        reject(new RequestTimeoutError("combat request timeout"));
      }, timeoutMs);
      this.combatPending.set(msg.request_id, { resolve, reject, timer, seq: null });
      this.send(msg);
    });
  }

  /**
   * Send one of the three merge intent frames (`merge_pull`/`merge_push`/`merge_revert`).
   * Resolves with the correlated `merge_result`'s `WireMergeOutcome`; rejects with a
   * `MergeIntentError` on a correlated `merge_error`, or a `RequestTimeoutError` on timeout / `NotConnectedError` on disconnect.
   * A one-shot correlated request/reply, the same shape as `pathfind` — unlike
   * `combat`/chat ops, the reply carries the actual computed outcome rather than confirming via
   * the broadcast `event` echo.
   * @param msg The merge frame to send, already carrying its own `request_id`.
   * @param opts Request options; `timeoutMs` defaults to 10000.
   * @returns The correlated `WireMergeOutcome`.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * await client.merge({ type: "merge_revert", request_id: randomUuid(), child_id: "c1" });
   * ```
   */
  merge(
    msg: Extract<
      ClientMsg,
      {
        /** Merge frame discriminant literal (`merge_pull`/`merge_push`/`merge_revert`). */
        type: "merge_pull" | "merge_push" | "merge_revert";
      }
    >,
    opts: WsTimeoutOptions = {},
  ): Promise<WireMergeOutcome> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<WireMergeOutcome>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.mergePending.delete(msg.request_id);
        reject(new RequestTimeoutError("merge request timeout"));
      }, timeoutMs);
      this.mergePending.set(msg.request_id, { resolve, reject, timer });
      this.send(msg);
    });
  }

  /**
   * Put one of the caller's own changes back, or do it again when `change` names an undo. What
   * the server writes arrives as an ordinary `event`.
   * @param change The change to put back: its number and the id of the request that caused it.
   * @param requestId The request's correlation token; the change written carries it as its
   * `intent_id`.
   * @param opts Request options; `timeoutMs` (how long to wait for the reply before rejecting)
   * defaults to 10000.
   * @returns The reply: the change that puts this one back, and what did not go back as it was.
   * Rejects with an `UndoError` when the server refuses.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onWelcome: () => {}, onCommand: () => {}, onReject: () => {} },
   * });
   * const done = await client.undoChange({ seq: 7, change: "request-1" }, "request-2");
   * ```
   */
  undoChange(
    change: ChangeRef,
    requestId: string,
    opts: WsTimeoutOptions = {},
  ): Promise<UndoResultReply> {
    const timeoutMs = opts.timeoutMs ?? 10_000;
    return new Promise<UndoResultReply>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.undoPending.delete(requestId);
        reject(new RequestTimeoutError("undo_change timeout"));
      }, timeoutMs);
      this.undoPending.set(requestId, { resolve, reject, timer });
      this.send({ type: "undo_change", request_id: requestId, seq: change.seq, change: change.change });
    });
  }

  /**
   * Tell the server which tools this tab offers. The list takes the place of the one sent
   * before; an empty list still makes this connection a tab that can be called.
   * @param tools Every tool of the tab.
   * @param focusedMsAgo How long ago the tab last had focus, in whole ms: 0 while it has it,
   * left out when it never had it. It keeps this tab's place when it registers on a new
   * connection.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.registerTab([]);
   * ```
   */
  registerTab(tools: TabToolDecl[], focusedMsAgo?: number): void {
    this.send({ type: "tab_register", tools, focused_ms_ago: focusedMsAgo });
  }

  /**
   * Tell the server this tab came to the front: of a user's tabs, a call goes to the one that
   * did so last.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.focusTab();
   * ```
   */
  focusTab(): void {
    this.send({ type: "tab_focus" });
  }

  /**
   * Answer a call received through `onTabCall`.
   * @param callId The call's id.
   * @param result How the tool ended.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * client.answerTabCall("call-1", { ok: true, value: null });
   * ```
   */
  answerTabCall(callId: string, result: TabToolResult): void {
    this.send({ type: "tab_result", call_id: callId, result });
  }

  /**
   * Call a command that was added while the server runs, such as a tool of this user's tabs.
   * @param name The command's name.
   * @param input Its input.
   * @param opts Request options; `timeoutMs` defaults to 15000, longer than the server waits for
   * a tab, so that the server's own refusal arrives first.
   * @returns The command's answer, as a `TabToolImage` when it has a picture. Rejects with a
   * `CallCommandError` when it is refused.
   * @example
   * ```ts
   * import { WsClient, webSocketConnect } from "@shadowcat/core";
   *
   * const client = new WsClient({
   *   connect: webSocketConnect("wss://example.test/ws"),
   *   world: "world-1",
   *   handlers: { onCommand: () => {} },
   * });
   * const answer = await client.callCommand("my-module__shout", { text: "hi" });
   * ```
   */
  callCommand(name: string, input: unknown, opts: WsTimeoutOptions = {}): Promise<unknown> {
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const request_id = randomUuid();
    return new Promise<unknown>((resolve, reject) => {
      if (!this.transport) {
        reject(new NotConnectedError());
        return;
      }
      const timer = setTimeout(() => {
        this.commandPending.delete(request_id);
        reject(new RequestTimeoutError("call_command timeout"));
      }, timeoutMs);
      this.commandPending.set(request_id, { resolve, reject, timer });
      this.send({ type: "call_command", request_id, name, input });
    });
  }

  /** Apply one authoritative `event` frame's `WireCommand` against the ordering watermark:
   * a duplicate (`seq < nextExpected`) is dropped, a gap (`seq > nextExpected`) triggers a
   * `resync_request` from the current watermark instead of applying out of order, and an
   * in-order command is dispatched to `handlers.onCommand` (a thrown apply error is surfaced
   * via `onError`, never left to kill the socket loop) before `nextExpected` advances past it.
   * @param cmd The command to apply, from `ServerMsgSchema`'s `"event"` variant's `command`
   * field (`CommandSchema`: `seq`/`world_id`/`author`/`ts`/`ops`).
   * @param intentId The frame's `intent_id`, passed through to `onCommand`.
   * @example
   * ```
   * // called from handleFrame's "event" case; not part of the public API
   * declare const cmd: WireCommand;
   * this.applyEvent(cmd, null);
   * ```
   */
  private applyEvent(cmd: WireCommand, intentId: string | null): void {
    if (cmd.seq < this.nextExpected) return; // duplicate / already applied
    if (cmd.seq > this.nextExpected) {
      // Gap: request the missing prefix; the replay delivers it in order.
      this.send({ type: "resync_request", from_seq: this.nextExpected });
      return;
    }
    try {
      this.opts.handlers.onCommand(cmd, intentId);
    } catch (err) {
      // A failed apply (e.g. schema drift, itself a build-time failure via the
      // ts-rs CI sync) must not kill the socket loop. Surface it; still advance
      // so we don't resync-loop on an unrecoverable frame.
      this.opts.handlers.onError?.(err);
    }
    this.nextExpected = cmd.seq + 1;
    // Resolve every combat entry whose recorded `combat_result` seq is now behind the
    // watermark — in practice at most one, but a loop keeps this correct if several combat
    // intents landed close together. See `combatPending`'s own field doc for the full
    // correlation rule.
    for (const [id, p] of this.combatPending) {
      if (p.seq !== null && p.seq < this.nextExpected) {
        clearTimeout(p.timer);
        this.combatPending.delete(id);
        p.resolve();
      }
    }
  }
}
