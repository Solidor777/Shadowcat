import { getContext, setContext } from "svelte";
import type { ContributionRegistry, DocumentStore, ReadableDocuments, AssetResolver, AssetChangedNotice, SceneFrame, SceneSubscription, WireOperation, WireDocument, PathResult, MoveReply, TokenPath, ChatSendOptions, WireRecalcOp, WireAudience, DrawTableOptions, SheetRef, SubscriptionHandle, WireSearchHit, StampOpts, SyncState, FootprintLookup, BarsLookup, NotificationLevel, Notification, NotificationProgress, CardPlacement, CombatApi, AudioApi, VfxPlayRequest, VfxNotice, PortalOfferNotice, CoreHooks, DoorState, ResetExploredFogOptions, RulerNotice, ModuleStatusEntry, ModuleManifest } from "@shadowcat/core";
import type { RegionShape, TlsStatus, WorldRole } from "@shadowcat/types";
import type { UndoHistory, UndoResult } from "@shadowcat/core";
import type { SceneInteraction } from "./sceneInteraction";
import type { Dice3DInteraction } from "./dice3dInteraction";
import type { ActorSelection } from "./actorSelection.svelte";
import type { TokenSelection } from "./tokenSelection.svelte";
import type { SettingsNav } from "./settingsNav.svelte";
import type { BackupNav } from "./backupNav.svelte";
import type { PanelsApi, PanelsChipsView } from "./panelsBridge.svelte";
import type { ToursFeed } from "./toursBridge.svelte";
import type { SceneSelection } from "./sceneSelection.svelte";
import type { SpeakAs } from "./speakAs.svelte";
import type { SpeakAsToken } from "./speakAsToken.svelte";
import type { SnapModePreference } from "./snapModePreference.svelte";
import type { StageView } from "./stageView.svelte";
import type { ShareRulerPreference } from "./shareRulerPreference.svelte";
import type { AssetPickController, PickAssetOptions, PickAssetMultiple } from "./assetPickController.svelte";
import type { PerformanceController } from "./performance.svelte";

/** Translate function shape (framework-neutral; the Svelte adapter supplies a
 * reactive implementation). */
export type TFunc = (key: string, params?: Record<string, string | number>) => string;

/** Plural-selection function shape, matching `I18n.plural` (framework-neutral; the Svelte
 * adapter supplies a reactive implementation). */
export type PluralFunc = (key: string, count: number, params?: Record<string, string | number>) => string;

/** Locale-aware string comparator shape, matching `I18n.compare` (framework-neutral; the Svelte
 * adapter supplies a reactive implementation). */
export type CompareFunc = (a: string, b: string) => number;

/** The handle `AppContext.notify` returns for one posted notice.
 * @example
 * ```ts
 * declare const ctx: AppContext;
 * const notice = ctx.notify("Saved");
 * notice.dismiss();
 * ```
 */
export interface NoticeHandle {
  /** Closes the notice if it is still showing. */
  dismiss(): void;
}

/** The handle `AppContext.notifyProgress` returns for one in-flight operation. */
export interface ProgressNotification {
  /** The notification's id in the shared notification center. */
  id: string;
  /** Replaces the notification's message and/or progress in place; a no-op once dismissed.
   * @param patch The fields to replace. */
  update: (patch: Partial<Pick<Notification, "message" | "progress">>) => void;
  /** Removes the notification; a no-op once removed. */
  dismiss: () => void;
}

/** One world member's display profile, from the roster. A member absent from
 * `AppContext.memberProfiles` has no profile set. */
export interface MemberProfile {
  /** Colour accent as `#rrggbb`, or `null` when unset. */
  colour: string | null;
  /** Pronouns display text, or `null` when unset. */
  pronouns: string | null;
  /** URL of the member's avatar image (`avatarUrl` in `@shadowcat/core`), or `null` when unset. */
  avatar: string | null;
}

/** Options for `AppContext.subscribeScene`. Shares its one field's shape with `@shadowcat/shell`'s
 * `SubscribeSceneOpts` by coincidence, not by a package-boundary dependency — check that type too
 * if this one's fields change. */
export interface AppSubscribeSceneOptions {
  /** Userid to view the channel as; GM-only, server-rejected otherwise. */
  asUser?: string;
}

/** Chat transport seam (see `AppContext.chat`). Each call resolves when the op
 * is accepted (success-assumed after a short window with no error), and rejects
 * with the server's player-presentable reason on a correlated rejection so the
 * caller can surface it instead of the op silently vanishing. */
export interface ChatApi {
  /** Post a new chat message. Resolves per the class doc's success/rejection contract.
   * @param opts - Message content plus optional attribution/audience.
   * @returns Resolves (void) once the send is accepted; rejects with the server's
   * player-presentable reason otherwise. */
  send(opts: ChatSendOptions): Promise<void>;
  /** Edit an existing message's content. The server enforces edit ownership and
   * rejects via the same correlated-rejection path as `send`.
   * @param messageId - Id of the message to edit.
   * @param content - The replacement body.
   * @returns Resolves once the edit is accepted; rejects on ownership/server refusal. */
  edit(messageId: string, content: string): Promise<void>;
  /** Delete an existing message. The server enforces delete ownership and
   * rejects via the same correlated-rejection path as `send`.
   * @param messageId - Id of the message to delete.
   * @returns Resolves once the delete is accepted; rejects on ownership/server refusal. */
  delete(messageId: string): Promise<void>;
  /** GM-only roll correction: locate a roll by id and apply targeted die
   * mutations, appending an auditable `recalc_history` entry. Same
   * correlated-rejection contract as `send`/`edit`/`delete`.
   * @param messageId - Id of the message carrying the targeted roll.
   * @param rollId - The targeted roll's stable id.
   * @param ops - The targeted mutation(s) to apply.
   * @returns Resolves once the recalc is accepted; rejects on a non-GM sender
   * or server refusal. */
  recalc(messageId: string, rollId: string, ops: WireRecalcOp[]): Promise<void>;
  /** GM-only reveal or conceal: replace a stored message's audience. Same
   * correlated-rejection contract as `send`/`edit`/`delete`/`recalc`.
   * @param messageId - Id of the message whose audience changes.
   * @param audience - The replacement readership.
   * @returns Resolves once the revision is accepted; rejects on a non-GM sender
   * or server refusal. */
  reviseAudience(messageId: string, audience: WireAudience): Promise<void>;
  /** Draw one or more rows from a `table` document, posted as one chat message.
   * Same correlated-rejection contract as `send`/`edit`/`delete`/`recalc`.
   * @param opts - Draw options.
   * @returns Resolves once the draw is accepted; rejects with the server's
   * player-presentable reason otherwise. */
  drawTable(opts: DrawTableOptions): Promise<void>;
}

/** Template pull/push/revert/stamp seam. Thin orchestration over `store`/`documents` +
 * `dispatchIntent`; the controller opens the conflict modal when needed. */
export interface TemplatesApi {
  /** Deep-clone `source` into a new stamped instance; the caller dispatches the Create.
   * @param source - The template document to stamp from.
   * @param opts - Stamping options (placement exclusions, etc.).
   * @returns The new instance document, not yet dispatched. */
  stampInstance(source: WireDocument, opts: StampOpts): WireDocument;
  /** Merge the template into the child; opens the modal on conflicts, else dispatches directly.
   * @param childId - Id of the instance document to pull into. */
  pull(childId: string): void;
  /** Push the template to every in-store instance the pusher can see + write.
   * @param templateId - Id of the template document to push from. */
  push(templateId: string): void;
  /** Reset the child's mergeable bands to the template (keeping placement); refresh base.
   * @param childId - Id of the instance document to revert. */
  revert(childId: string): void;
  /** In-store instances stamped from `templateId`.
   * @param templateId - Id of the template document.
   * @returns The matching in-store instance documents. */
  findInstances(templateId: string): WireDocument[];
  /** Provenance/sync state for the sheet badge.
   * @param childId - Id of the instance document.
   * @returns The child's current sync state relative to its template. */
  syncState(childId: string): SyncState;
  /** Whether the current user may pull/revert this child (owner-or-GM + write caps).
   * @param childId - Id of the instance document.
   * @returns Whether the pull/revert controls should be shown. */
  canPull(childId: string): boolean;
  /** Whether the current user may push this template (owner-or-GM).
   * @param templateId - Id of the template document.
   * @returns Whether the push control should be shown. */
  canPush(templateId: string): boolean;
}

/**
 * Ambient app state contributed components read via Svelte context. Carries the
 * contribution registry the host renders plus the in-world session essentials
 * (document store, world id, user role, and the i18n `t` function).
 */
export interface AppContext {
  /** The registry the panel/surface host renders contributed UI from. */
  contributions: ContributionRegistry;
  /** Authoritative (confirmed-only) document mirror — the rollback base. */
  store: DocumentStore;
  /** Optimistic (predicted) document view — the canvas render source, so a placed or
   * dragged document shows immediately. */
  documents: ReadableDocuments;
  /** The combat seam: reads over the per-recipient optimistic view, server-resolved resource
   * numbers, the server-owned clock's intents, and the document helpers; see `CombatApi`.
   * Advisory affordances only — the server authorizes every intent. */
  combat: CombatApi;
  /** The current world's id. */
  world: string;
  /** The current world's display name; the world id until the name is read. Reactive: the
   * session reads it after the first Welcome, so read it at use time rather than caching it. */
  worldName: string;
  /** The current user's world-scoped role. */
  role: WorldRole;
  /** The caller's SERVER tier, orthogonal to `role` (per-world). Only
   * `"admin"` reaches the server-administration routes, and no world role
   * confers it. Advisory: it decides whether an admin-only control is
   * rendered; the server re-checks every request. */
  serverRole: "admin" | "user";
  /** The server's published TLS status (`GET /api/config`), or `null` while it is unread or when
   * reading it failed. Reactive: the shell retries a failed read with backoff and again on every
   * WebSocket welcome (first connect and reconnects) while it is still `null`, so read it at use
   * time rather than caching it.
   * Advisory: it decides which explanatory message a secure-context-only feature shows
   * (`https-access` in `@shadowcat/core` derives the addresses); it grants nothing. */
  tls: TlsStatus | null;
  /** The current user's id (ownership checks). */
  selfId: string;
  /** Advisory client-side edit gate (mirrors the server's Update-path check) for showing/hiding
   * write controls. The server remains authoritative and re-checks independently at
   * `apply_intent`. **GM ⇒ always true, unconditionally** — the implementation
   * (`worldSession.canEdit`) short-circuits on `role === "gm"` without consulting
   * `doc.permissions.gm_role`, while the server's GM bypass IS conditional on it. So this can
   * over-permit a GM's write affordances on a `gm_role`-capped document; see the caveat on the
   * implementation for the reachability bound. Advisory-only — never treat a `true` here as
   * authorization.
   * @param doc - The document the caller wants to write to.
   * @param path - The field path within `doc` being edited.
   * @returns Whether write controls for that path should render as enabled. */
  canEdit(doc: WireDocument, path: string): boolean;
  /** Advisory mirror of the server's `core:create` policy (`WorldCapDefaults::role_has`,
   * `apply_intent`'s Create gate), `role_has`-shaped: a GM may always create; otherwise the
   * caller's projected `role_capabilities` must name `core:create` for `docType` (or every
   * doc_type via `all`). The server's baseline-message exemption
   * (`chat::build_message_doc`'s server-authored Create) is not mirrored — this only ever
   * gates a client-initiated create. Advisory-only — never treat a `true` here as authorization.
   * @param docType - The document's `doc_type`.
   * @returns Whether create controls for that doc_type should render as enabled. */
  canCreate(docType: string): boolean;
  /** Advisory mirror of the server's `Operation::Delete` gate for showing/hiding delete
   * controls. **GM ⇒ always true, unconditionally.** Never derives a delete affordance from
   * `doc.owner` — the `owner` field is a separate ownership OVERRIDE, distinct from the
   * DocRole `owner` grant `grantAuthor` sets, which is what actually carries `core:delete`.
   * The one exception is a token: its effective owner (the per-token `owner` override, else the
   * linked actor's owner) holds `core:delete` on that token and nothing else.
   * Advisory-only — the server re-checks independently at `apply_intent`.
   * @param doc - The document the caller wants to delete.
   * @returns Whether delete controls should render as enabled. */
  canDelete(doc: WireDocument): boolean;
  /** Open (or focus) a document as a floating sheet panel. `docId` targets a top-level
   * document (optionally one embedded child via `embeddedPath`); `tokenId` resolves to the
   * token's linked actor or embedded actor copy. Fail-closed: a dangling/raw ref opens
   * nothing (logged), never a crash.
   * @param ref - The document/token/embedded-child reference to open. */
  openDocument(ref: SheetRef): void;
  /** Show a UI-visible notification for operation-level feedback the user needs to see (e.g. "an
   * operation partially applied," "some targets were skipped") — distinct from `Logger`, which is
   * a developer-facing diagnostic sink only. Not itself an i18n lookup; resolve any key via `t`
   * before calling this.
   * @param message The message text, already resolved/interpolated.
   * @param level Severity, driving visual treatment; a call that names none is `"info"`, and an
   * info notice closes by itself after 5 seconds.
   * @param placement Where the notice shows; notices with equal placements stack together. Absent,
   * the notice takes the default spot inside the stage canvas's bottom-right corner, stacking upward; on
   * the compact (phone) layout it takes the top-left spot under the top bar (`defaultCardPlacement`).
   * @param action An optional call-to-action button (`{ label, run, key? }`, label already resolved). A notice
   * with an action stays up until the user presses the button or dismisses it, or until the world session
   * ends, and pressing the button runs `run` and closes the notice. With a `key` (a superseding offer) the notice also closes by itself after
   * 15 seconds, and a newer notice with the same key and placement replaces it.
   * @returns A handle whose `dismiss` closes the notice if it is still showing. */
  notify: (message: string, level?: NotificationLevel, placement?: CardPlacement, action?: NonNullable<Notification["action"]>) => NoticeHandle;
  /** Shows an info-level progress notification and returns the handle that ends it. Writes to the
   * same notification center as `notify`; the host never auto-dismisses it, so the caller MUST call
   * `dismiss` when the operation settles (success or failure).
   * @param message The message text, already resolved/interpolated.
   * @param progress The starting progress: `{ value, max }` for a determinate bar, or
   * `{ value: null, max: 0 }` for an operation with no incremental signal. */
  notifyProgress: (message: string, progress: NotificationProgress) => ProgressNotification;
  /** userId → username for the world's members (all roles; used for chat name resolution + GM see-as labels). */
  members: Map<string, string>;
  /** userId → display profile (colour accent, pronouns, avatar URL) for the world's members,
   * refreshed with `members` on every (re)connect. The signed-in user's own profile editor writes
   * its saved values here so the roster shows them without a reconnect. A member with no entry
   * has nothing set. */
  memberProfiles: Map<string, MemberProfile>;
  /** userId → whether that member currently has a live connection to this world, kept current by
   * the server's presence transitions and seeded from each Welcome's online set. Once the roster
   * has loaded every member has an entry; before that, an absent key means unknown, never
   * offline. */
  presence: ReadonlyMap<string, boolean>;
  /** The members with a program at work in this world through an agent key, whether or not they are
   * online themselves. Changes in place. */
  agents: ReadonlySet<string>;
  /** Translate a key to the active locale's string. */
  t: TFunc;
  /** Select a plural-category message for `count` — see `I18n.plural`. Every module that needs
   * plural-aware text goes through this seam (never the ui-kit `i18n` singleton directly), so a
   * test can fixture-override it exactly like `t`. */
  plural: PluralFunc;
  /** Compare two strings under the active locale's collation order — see `I18n.compare`. Every
   * module that needs a locale-aware sort goes through this seam (never the ui-kit `i18n`
   * singleton directly), so a test can fixture-override it exactly like `t`. */
  compare: CompareFunc;
  /** Resolves asset UUIDs to serve URLs, cache-busting on replace. */
  assets: AssetResolver;
  /** Pick-mode orchestration (stable ref). The asset-browser overlay renders
   * `assetPick.pending` and settles it; every other consumer calls `pickAsset`
   * below instead of touching this directly. */
  assetPick: AssetPickController;
  /** Open the asset browser in pick mode for an ordered multi-pick.
   * @param opts - Filter presets plus the `multiple: true` arity marker.
   * @returns The picked ids in pick order, or `null` on cancel. */
  pickAsset(opts: PickAssetMultiple): Promise<string[] | null>;
  /** Open the asset browser in pick mode for a single pick.
   * @param opts - Filter presets for the browser.
   * @returns The picked id, or `null` on cancel. */
  pickAsset(opts?: PickAssetOptions): Promise<string | null>;
  /** Subscribe to out-of-band asset notices (`created` / `replaced` / `moved` / `deleted`);
   * returns an unsubscribe. `replaced` and `deleted` change what a URL serves (the resolver
   * already reflects them); `created` and `moved` mean a listing is stale.
   * @param cb - Called with each notice (the wire shape, see `AssetChangedNotice`).
   * @returns Unsubscribe function. */
  onAssetChanged(cb: (msg: AssetChangedNotice) => void): () => void;
  /** Whether a deleted file goes to the server trash, where an undo takes it back.
   * @returns `false` when the server's trash is off. */
  keepsDeletedFiles(): boolean;
  /** Deletes assets as one change of the person's undo history. GM-only.
   * @param ids - The assets; at least one.
   * @param name - The asset's name when `ids` holds one, else `null`.
   * @returns Resolves once deleted; rejects with the server's reason. */
  deleteAssets(ids: string[], name: string | null): Promise<void>;
  /** Deletes an asset folder as one change of the person's undo history. GM-only.
   * @param folderId - The `asset_folder` document.
   * @param assets - `"reparent"` keeps the files, moving them to the parent; `"delete"` deletes them.
   * @returns Resolves once deleted; rejects with the server's reason. */
  deleteAssetFolder(folderId: string, assets: "reparent" | "delete"): Promise<void>;
  /** Subscribe to a SceneDerived channel; the session re-establishes it across
   * reconnects. Returns a synchronous unsubscribe handle. `opts.asUser` (GM-only see-as-player)
   * views the channel as that user; the server rejects it for non-GMs.
   * @param channel - The SceneDerived channel name.
   * @param onUpdate - Called with each pushed frame.
   * @param opts - Optional GM see-as-player override.
   * @returns A subscription handle carrying a synchronous unsubscribe. */
  subscribeScene(
    channel: string,
    onUpdate: (f: SceneFrame) => void,
    opts?: AppSubscribeSceneOptions,
  ): SceneSubscription;
  /** Predict + transmit document operations as one correlated optimistic intent
   * (the module write path). `ctx.client`/`store` reflect the prediction.
   * @param ops - The wire operations to apply as one intent. */
  dispatchIntent(ops: WireOperation[]): void;
  /** `dispatchIntent` that also answers what the server did with the change, for a caller that
   * must not report success before it is stored.
   * @param ops The wire operations to apply as one intent.
   * @returns Resolves `true` once saved, `false` when refused or not sent (nothing is written),
   * `null` when the connection was lost before the answer. */
  commitIntent(ops: WireOperation[]): Promise<boolean | null>;
  /** Canvas interaction seam: set the active tool, snap to grid, mark a dragged
   * token. No-ops until the Stage attaches the render engine. */
  scene: SceneInteraction;
  /** The actor the place tool stamps; set by module-actors, read by scene-tools. */
  actorSelection: ActorSelection;
  /** Selected token ids for group-select; set by the factions panel, read by the select tool. */
  tokenSelection: TokenSelection;
  /** Category requests for settings panels: a module calls `settingsNav.open(panelId, categoryId)`
   * and then `panels.open(panelId)` to show a settings panel on one category. Modules cannot import
   * each other, so this is the seam between them. */
  settingsNav: SettingsNav;
  /** Requests for the backup browser: a module calls `backupNav.open(target)` and then
   * `panels.open("backup-browser:panel")` to show one document's saved versions, or the saved
   * worlds or settings. */
  backupNav: BackupNav;
  /** The server's resolved token footprints, from the `"footprints"` derived channel. The client
   * computes no footprint geometry of its own: the extent drawn, picked and ringed is the one the
   * movement gate collides with, stated by the server. Getter — reactive when read through a
   * `documents.subscribe` bridge, and `EMPTY_FOOTPRINTS` until the first frame arrives. */
  footprints: FootprintLookup;
  /** The server's resolved token nameplates and bars, from the `"bars"` derived channel. The
   * server evaluated every number and decided who receives each value; the client draws what
   * arrives and `EMPTY_BARS` until the first frame. Getter — reactive when read through a
   * `documents.subscribe` bridge. */
  bars: BarsLookup;
  /** The scene THIS client renders + subscribes to. Players follow
   * `world-settings.activeScene`; a GM roaming via `setGmViewedScene` overrides locally. Getter —
   * reactive when read through a `documents.subscribe` bridge. */
  viewedSceneId: string | null;
  /** GM local roam: view any scene without moving players. No-op for a non-GM. */
  setGmViewedScene: (id: string | null) => void;
  /** Live full-text document search seam. Resolves once the initial page arrives (and fires
   * `onUpdate` for it); subsequent pushes fire `onUpdate`. Ephemeral — NOT reconnect-resilient;
   * re-subscribe per query. Rejects when there is no transport. */
  searchDocuments: (
    query: string,
    opts: {
      /** Max hits per page; server-defaulted when omitted. */
      limit?: number;
      /** Milliseconds to wait for the initial page before rejecting; server-defaulted when omitted. */
      timeoutMs?: number;
      /** Narrows the ranked candidates to the listed doc_types; empty/omitted = every type. */
      docTypes?: string[];
    },
    onUpdate: (hits: WireSearchHit[]) => void,
  ) => Promise<SubscriptionHandle>;
  /** Which scene the game-settings per-scene section edits ("Configure"); set by the scene
   * browser, read by GameSettingsPanel. */
  sceneSelection: SceneSelection;
  /** The pending "speak as this token" selection for the composer's next send — see
   * `SpeakAsToken`'s class doc for the one-shot consume contract. */
  speakAsToken: SpeakAsToken;
  /** The session's sticky speak-as actor selection — the actor binding every roll-producing
   * surface (composer, chat-card roll buttons) resolves against; the one-shot `speakAsToken`
   * takes precedence when pending. See `SpeakAs`'s class doc. */
  speakAs: SpeakAs;
  /** The session's snap-MODE preference (cell-center, nearest-vertex or nearest-edge) for scene-tool
   * placement. Client-local GM authoring state: never persisted to a document and never
   * broadcast, so it needs no conflict/rollback handling; `Stage` pushes it to the engine's
   * `SceneToolHost.setSnapMode` chokepoint. See `SnapModePreference`. */
  snapModePreference: SnapModePreference;
  /** The stage camera as reactive state: a stage overlay projects scene points to the canvas's
   * pixel space through `sceneToScreen` and re-runs on every pan and zoom. `Stage` writes it
   * from the render engine's applied transform. See `StageView`. */
  stageView: StageView;
  /** Whether THIS user broadcasts their measure-tool drags to the other members (the shared
   * live ruler). Client-local and per-user: never a document field and never sent itself —
   * only the ruler's route travels, and only while it is on, plus the one terminating stop
   * that ends a ruler already shown when it is switched off. Defaults to off. `ToolRail`
   * writes it; the measure tool reads it. See `ShareRulerPreference`. */
  shareRuler: ShareRulerPreference;
  /** Broadcast this user's live ruler on `scene` to the other members; `active: false` (or an
   * empty `points`) ends it. Takes an explicit `scene` so a stop reaches the scene the ruler
   * was started on. Fire-and-forget: the server re-authorizes scene READ and bounds the point
   * count, the coordinates and the send rate. A list over `RULER_LIMITS.maxPoints` vertices, or
   * a non-finite coordinate (JSON carries `NaN` and `Infinity` as `null`, which the server
   * rejects as malformed), is answered with a generic `error` to this connection; a finite
   * coordinate beyond `RULER_LIMITS.maxCoord`, an unreadable scene, an over-budget rate or an
   * over-long `origin` is dropped silently. Every connection in the room receives `points`
   * unclipped; the sending connection drops its own frame on receipt. */
  sendRulerUpdate: (scene: string, points: [number, number][], active: boolean) => void;
  /** Broadcast a transient location ping at scene coords on the active scene. */
  sendPing: (x: number, y: number) => void;
  /** Broadcast a transient emote over `token` on the currently-viewed scene. The server
   * re-authorizes effective ownership (GM exempt) and drops an over-reaching send
   * silently, so callers may offer this client-advisory only. */
  sendEmote: (token: string, emote: string) => void;
  /** GM-only: purge explored-fog memory for `scene`, optionally narrowed to one `user`
   * and/or one `level`. Fire-and-forget: the server re-authorizes `WorldRole.Gm` and refuses
   * a non-GM sender or a scene outside this world with a generic error, so callers may offer
   * this client-advisory only. Every connection's next `"vision"` push (including the
   * caller's own) reflects the cleared memory once the server's `explored_fog_reset`
   * broadcast arrives — no local state to update. */
  resetExploredFog: (scene: string, opts?: ResetExploredFogOptions) => void;
  /** Request a grid A* path from `start` through `waypoints` on `scene`. Resolves
   * with the computed path + cost, rejects on unreachable or timeout. Thin
   * transport mirror — no client-side path logic. `token`, when given, names the
   * token the route is for: the server derives the footprint from it and ignores
   * `footprintRadius` entirely. */
  pathfind: (
    scene: string,
    start: [number, number],
    waypoints: [number, number][],
    footprintRadius: number,
    token?: string,
  ) => Promise<PathResult>;
  /** Request server-authoritative movement of one or more tokens on `scene`, written as one
   * change. Resolves with the streams of the tokens that moved and the refused tokens; rejects
   * when every token is refused, or on timeout. Animation is broadcast-driven for all viewers via
   * onMoveStream; the resolve value signals success only. `gesture` is an optional identity of
   * the user gesture the request belongs to; each outcome carries it back so `onMoveOutcome`'s
   * consumer raises one notice for it. */
  moveRequest: (scene: string, moves: TokenPath[], gesture?: object) => Promise<MoveReply>;
  /** Request a door toggle on the named wall (`closed`↔`open`; `locked` is GM-only). The
   * server authorizes positionally (an effectively-controlled token near and in sight of the
   * door, plus engine-tier visibility on the wall document — or GM standing); the client's
   * own reach pre-check is advisory UX only. Resolution is silence-based like the chat ops:
   * the broadcast Event echo confirms success; only a rejection replies (a correlated
   * `door_toggle_error`, which rejects this promise with the server's player-presentable
   * reason). */
  toggleDoor: (sceneId: string, wallId: string, to: DoorState) => Promise<void>;
  /** Ask the server to place a module-declared effect (`placements` in the module manifest) over
   * the area `shape`. The request carries the area and the caster only; the effect set is the
   * manifest's and the server authorizes the sender against the declaration's `who`, so no
   * client input chooses what a placement does. Resolution is silence-based like `toggleDoor`:
   * the broadcast Event of the region create confirms success; only a rejection replies (a
   * correlated `place_effect_error`, which rejects this promise with the server's
   * player-presentable reason). `caster` is required when the declaration's `who` is
   * `caster_owner`. */
  placeEffect: (module: string, placement: string, sceneId: string, shape: RegionShape, caster?: string) => Promise<void>;
  /** Subscribe to relayed location pings (incl. our own echo); returns an unsubscribe. */
  onPing: (cb: (msg: {
    /** Scene the ping was placed on. */
    scene: string;
    /** Scene-space x coordinate. */
    x: number;
    /** Scene-space y coordinate. */
    y: number;
    /** Userid of the pinging user. */
    user: string;
  }) => void) => () => void;
  /** Subscribe to relayed emotes (incl. our own echo); returns an unsubscribe. */
  onEmote: (cb: (msg: {
    /** Scene the token stands on. */
    scene: string;
    /** Token the emote plays over. */
    token: string;
    /** Userid of the emoting user. */
    user: string;
    /** The emote glyph(s). */
    emote: string;
  }) => void) => () => void;
  /** Subscribe to shared rulers on the viewed scene; returns an unsubscribe. The callback is
   * not called for a frame this connection sent (it draws its own local preview), but is for the
   * same user's frames from another connection. `points` arrive unclipped. */
  onRuler: (cb: (msg: RulerNotice) => void) => () => void;
  /** Subscribe to region-triggered scrolling-text overlays. Server-fired only (a region's own
   * `TriggerEffect::ScrollingText`) — there is no client `send` counterpart, unlike `onEmote`/
   * `sendEmote`. Returns an unsubscribe. */
  onScrollingText: (cb: (msg: {
    /** Token the overlay plays over. */
    token: string;
    /** The overlay text. */
    text: string;
  }) => void) => () => void;
  /** Subscribe to THIS client's own `moveRequest` outcomes (executed/truncated/rejected) — a
   * read-only observability signal, not a broadcast of every scene viewer's moves. The `Stage`
   * module is the single consumer that turns a `rejected` outcome into the player-visible
   * notice, so no tool raises its own rejection notice. Returns an unsubscribe. */
  onMoveOutcome: (cb: (msg: {
    /** Token the move was requested for. */
    tokenId: string;
    /** The `gesture` the request was issued with, when it had one. */
    gesture?: object;
    /** `truncated` means the server stopped the move short (e.g. a movement-gate rejection
     * mid-path); `rejected` means no move happened at all. */
    outcome: "executed" | "truncated" | "rejected";
    /** `true` on a `rejected` outcome the whole-session pause caused, so the consumer raises
     * the paused notice instead of the generic refusal. */
    paused?: boolean;
  }) => void) => () => void;
  /** Chat transport seam: send/edit/delete a chat message. NOT fire-and-forget — each frame
   * carries a `request_id` and a rejection correlates back to REJECT this promise with the
   * server's player-presentable reason (which the composer surfaces). Success is the
   * asymmetric case: the broadcast Event echo carries no `request_id`, so an accepted op is
   * never acknowledged and resolution is assumed from silence. See `ChatApi` above. */
  chat: ChatApi;
  /** Template merge seam: stamp + pull/push/revert. */
  templates: TemplatesApi;
  /** Re-reconciles this world's enabled EXTERNAL (community) module set against the running
   * session — loads newly-enabled modules, unloads newly-disabled ones. First-party modules are
   * never affected. Called by `ModuleManager.svelte` after a successful save so a toggle takes
   * effect immediately, without requiring the user to leave and re-enter the world.
   * @returns Resolves once the reconcile completes; never rejects (per-module failures are logged,
   * not thrown). */
  reconcileInstalledModules: () => Promise<void>;
  /** The last known load or activation problem per module, keyed on the install folder id (the
   * key `ModuleManager` lists installed modules by). A module with no entry has no known
   * problem. This is the live `WorldSession.moduleStatus` map, not a copy, so reads inside a
   * Svelte reactive scope track it. */
  moduleStatus: ReadonlyMap<string, ModuleStatusEntry>;
  /** The manifests of every module active in the running session, first-party included.
   * `ModuleManager.svelte` hands them to `checkSatisfiability` as the modules that satisfy a
   * candidate's dependencies and contracts without being toggled.
   * @returns One manifest per active module. */
  activeModuleManifests: () => ModuleManifest[];
  /** Leave the current world and return to world-select. */
  leaveWorld: () => void;
  /** Sign out of the server session and return to the pre-world (login) view. */
  logout: () => Promise<void>;
  /** Narrow per-world UI-state seam. The shell owns storage/persistence; this
   * seam only reads/writes the current world's slice. `getPanelLayout`/
   * `setPanelLayout` persist the panel host's dock/size/order blob (opaque to
   * this seam — the panel host owns its shape). */
  uiState: {
    /** Read the persisted panel-layout blob.
     * @returns The persisted panel-layout blob, or `null` if never saved. */
    getPanelLayout(): unknown | null;
    /** Persist the panel-layout blob.
     * @param blob - The panel host's dock/size/order blob to persist. */
    setPanelLayout(blob: unknown): void;
    /** The account's saved named panel layouts: name to the panel host's opaque layout blob.
     * Account-wide, not per world.
     * @returns The saved layouts; empty if none were saved. */
    getNamedLayouts(): Record<string, unknown>;
    /** Persist the account's saved named panel layouts, replacing the whole record.
     * @param store - The record of name to layout blob. */
    setNamedLayouts(store: Record<string, unknown>): void;
    /** Opaque per-channel chat read-marker blob, owned by the chat module
     * (unread tab badge).
     * @returns The persisted read-marker blob, or `null` if never saved. */
    getChatRead(): unknown | null;
    /** Persist the chat read-marker blob.
     * @param blob - The chat module's read-marker blob to persist. */
    setChatRead(blob: unknown): void;
    /** The chat composer's sent-text history for this world, oldest first.
     * @returns The persisted entries; empty if none were saved. */
    getChatHistory(): string[];
    /** Record one sent composer text, persisted per world and bounded in count and size.
     * @param text - The raw typed text that was sent. */
    pushChatHistory(text: string): void;
  };
  /** The account's default actor in this world, kept in its UI state. The Actors panel row menu
   * sets it and clears it with `null`. */
  defaultActor: {
    /** Reads the default actor id.
     * @returns The actor id, or `null` if none is chosen. */
    get(): string | null;
    /** Sets the default actor, or clears it with `null`.
     * @param actorId - The actor id, or `null` to clear. */
    set(actorId: string | null): void;
  };
  /** Imperative panel-host seam (open/close/focus/toggle by panel id) plus a
   * live read-only view (`minimized`/`metaMap`/`restore`) for surfaces that
   * render a panel-dock strip elsewhere. No-ops/empty (with a one-time console
   * warning on a write call) until the panel host binds; see `PanelsBridge`. */
  panels: PanelsApi & PanelsChipsView;
  /** Whether a guided tour is pending, offered or running, so a module can hold back a prompt
   * that would compete with it. Idle when no onboarding module is loaded. `report` is the
   * onboarding module's feed; other modules only read `busy` and `subscribe`. */
  tours: ToursFeed;
  /** Roll → 3D dice seam, owned by the `dice-3d` module. A no-op (each call
   * reads its own on/off setting) when the overlay is unmounted or the device has 3D dice
   * turned off. */
  dice3d: Dice3DInteraction;
  /** The level (of the viewed scene) this client renders/subscribes to; `null` for a
   * level-less scene, or before any scene/level is known. For a player: `levelOf` of their
   * primary token, tracked live (follows the token through a portal). For a GM: the last
   * chosen level for the viewed scene (persisted, `ui_state.worlds[id].viewedLevel`). */
  viewedLevel: string | null;
  /** Set the viewed level (GM local override; a no-op/warn for a player — mirrors
   * `setGmViewedScene`'s role gate). `WorldSession` re-subscribes the `"vision"` channel with
   * the new level.
   * @param id - The level to view, or `null` to clear to the scene's first level. */
  setViewedLevel: (id: string | null) => void;
  /** The per-device audio mixer + transport seam (channel gains/mutes, ducking,
   * one-shots, GM transport, unlock) — device state plus thin `WsClient`
   * forwarders; see `AudioApi`. */
  audio: AudioApi;
  /** Per-device render-budget controller — effective settings, active preset, live frame
   * stats, and the statusbar readout toggle. Per-device only: never read from or written to
   * the server `ui_state`. */
  performance: PerformanceController;
  /** VFX playback seam: fire a one-shot and subscribe to relayed ones (incl. our own echo). */
  vfx: {
    /** Broadcast a one-shot VFX playback request.
     * @param req The one-shot request. */
    play(req: VfxPlayRequest): void;
    /** Subscribe to relayed VFX one-shots; returns an unsubscribe.
     * @param cb Called with each relayed one-shot.
     * @returns A function that removes this listener. */
    onVfx(cb: (msg: VfxNotice) => void): () => void;
  };
  /** Note presentation seam: a GM asks the server to open a shared note on every client, and
   * every client subscribes to the resulting signal. */
  notes: {
    /** GM-only: ask the server to present a shared note to every connected client. The server
     * refuses a non-GM, an unknown note, and a note not shared with players.
     * @param noteId The `note` document to present.
     * @returns Resolves once accepted; rejects with the server's reason otherwise. */
    present(noteId: string): Promise<void>;
  };
  /** Portal seam: subscribe to the destination offers the server addresses to this connection,
   * answer or decline one, and ask the server to re-issue the offer for a token. The client
   * holds no destination data beyond what an offer carries and decides nothing about who may
   * see or answer one: the server addresses the offer and refuses every unauthorized answer. */
  portal: {
    /** Subscribe to portal offers; returns an unsubscribe.
     * @param cb Called with each offer.
     * @returns A function that removes this listener. */
    onOffer(cb: (msg: PortalOfferNotice) => void): () => void;
    /** Pick destination `choice` of an offer.
     * @param offerId The offer being answered.
     * @param choice The chosen option's `index`.
     * @returns Resolves once no refusal arrives; rejects with the server's reason otherwise. */
    choose(offerId: string, choice: number): Promise<void>;
    /** Decline an offer.
     * @param offerId The offer being answered.
     * @returns Resolves once no refusal arrives; rejects with the server's reason otherwise. */
    decline(offerId: string): Promise<void>;
    /** Ask the server to re-issue the offer for a token standing in a portal-choice region.
     * @param token The token that stands in the portal region.
     * @returns Resolves once no refusal arrives; rejects with the server's reason otherwise. */
    open(token: string): Promise<void>;
  };
  /** Emit surface onto the shared `HookBus` for statically-declared (`CoreHooks`) hook names —
   * a component-facing counterpart to `ModuleContext.hooks`, which a module's `register` uses
   * for LISTENING (`ctx.hooks.on`). A Svelte component has no `ModuleContext` of its own, so
   * this is the one seam through which built-in UI (e.g. the chat composer) emits a hook a
   * module registered against. */
  hooks: HooksEmitApi;
  /** The person's own changes in this tab, to undo and redo. */
  undo: UndoApi;
}

/** The undo history of the session and the ways to move in it. `history`, `canUndo` and `canRedo`
 * are reactive. */
export interface UndoApi {
  /** The items, oldest first, and how many of them are applied. */
  readonly history: UndoHistory;
  /** Whether an applied change is left to undo. */
  readonly canUndo: boolean;
  /** Whether an undone change is left to redo. */
  readonly canRedo: boolean;
  /** Puts the newest applied change back.
   * @returns The outcome. */
  undo(): Promise<UndoResult>;
  /** Does the oldest undone change again.
   * @returns The outcome. */
  redo(): Promise<UndoResult>;
  /** Undoes or redoes one at a time until `index` changes are applied.
   * @param index How many items are to be applied.
   * @returns The outcome. */
  jump(index: number): Promise<UndoResult>;
}

/** The component-facing hook-emission surface (see `AppContext.hooks`). Deliberately narrower
 * than `ModuleContext.hooks`: emitting is a host/built-in-UI concern, while `defineHook`/`on`
 * stay module-only (declared once by the seam that owns the hook, e.g.
 * `defineChatComposerHooks`, and subscribed to via a module's own `register`). */
export interface HooksEmitApi {
  /** Emits a mutate-kind hook by its statically-known `CoreHooks` name, threading `payload`
   * through every registered listener in priority order.
   * @param name A key declared on `CoreHooks`.
   * @param payload The initial payload, declared for `name` on `CoreHooks`.
   * @returns The payload after every listener has had a chance to transform it. */
  emitMutate<K extends keyof CoreHooks>(name: K, payload: CoreHooks[K]): Promise<CoreHooks[K]>;
}

/** Context key; exported only so test fixtures can seed an AppContext. */
export const __APP_CONTEXT_KEY__ = Symbol("shadowcat.appContext");

/** Publish `ctx` under {@link __APP_CONTEXT_KEY__} for descendants to read via
 * {@link getAppContext}. Call once, from a component that wraps the whole app tree.
 * @param ctx - The AppContext instance to publish.
 * @example setAppContext(buildAppContext(session));
 */
export function setAppContext(ctx: AppContext): void {
  setContext(__APP_CONTEXT_KEY__, ctx);
}

/** Read the {@link AppContext} set by an ancestor via {@link setAppContext}.
 * @returns The published AppContext.
 * @throws {Error} if no ancestor called `setAppContext` — every contribution renders
 * inside a provider, so a thrown error here means the component tree is misassembled,
 * not a normal absence to handle.
 * @example const ctx = getAppContext();
 */
export function getAppContext(): AppContext {
  const ctx = getContext<AppContext | undefined>(__APP_CONTEXT_KEY__);
  if (!ctx) {
    throw new Error("AppContext is not set; render within a provider that calls setAppContext");
  }
  return ctx;
}
