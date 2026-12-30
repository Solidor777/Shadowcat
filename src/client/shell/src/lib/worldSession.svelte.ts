import {
  randomUuid,
  WsClient,
  NotConnectedError,
  SessionPausedError,
  RequestTimeoutError,
  UndoError,
  UndoStack,
  labelName,
  labelOf,
  sessionFreezes,
  type PutBackAnswer,
  type UndoLabel,
  OptimisticClient,
  DocumentStore,
  ContributionRegistry,
  AssetResolver,
  deleteAssetFolder,
  deleteAssets,
  type AssetChangedNotice,
  type WireEvictionReason,
  ModuleRegistry,
  TabToolRegistry,
  HookBus,
  KeybindingsController,
  ServiceRegistry,
  MiddlewareChain,
  reconcileTopology,
  buildSceneDoc,
  resolveViewedScene,
  levelOf,
  type SceneEngine,
  type TokenEngine,
  consoleLogger,
  resolveCaps,
  ownerFloorApplies,
  canWritePath,
  soundDefault,
  canCreateDoc,
  parseFootprints,
  EMPTY_FOOTPRINTS,
  type FootprintLookup,
  parseBars,
  EMPTY_BARS,
  type BarsLookup,
  parseAudibility,
  sceneAudibility,
  EMPTY_AUDIBILITY,
  type AudibilityPayload,
  CombatController,
  defineCombatHooks,
  defineChatComposerHooks,
  CombatHookEmitter,
  commandTouchesCombat,
  deriveCombatHookEvents,
  COMBAT_SERVICE,
  COMBAT_HOOK_VERSION,
  parseCombats,
  EMPTY_COMBATS,
  type CombatApi,
  type Connect,
  type Logger,
  type Module,
  type WireWelcome,
  type WireOperation,
  type WireCommand,
  type WireDocument,
  type WireCapabilityRequirement,
  type ChatSendOptions,
  type WireRecalcOp,
  type WireAudience,
  type DrawTableOptions,
  type SceneFrame,
  type SceneSubscription,
  type PathResult,
  type MoveReply,
  type TokenPath,
  type VfxNotice,
  type PortalOfferNotice,
  type PresentNoteNotice,
  type VfxPlayRequest,
  type ResetExploredFogOptions,
  type SubscriptionHandle,
  type WireSearchHit,
  type ClientMsg,
  type WireMergeOutcome,
  type WsTimeoutOptions,
  loadModules,
  type ModuleManifest,
  listInstalledModules,
  getEnabledModules,
  listWorldMembers,
  avatarUrl,
  AUDIO_STATE_DOC_TYPE,
  PLAYLIST_DOC_TYPE,
  resolveNextTrackAsset,
  type AudioApi,
  type AudioChannelId,
  type AudioStateEngine,
  type PlaylistEngine,
  type HookFaultPayload,
  type ModuleActivationOutcome,
  type ModuleLoadFailure,
  type ModuleStatusEntry,
  type RulerNotice,
  UserModuleSettings,
  AssetMetaCache,
  apiPath,
} from "@shadowcat/core";
import type { ChangeRef, DoorState, WorldRole, InstalledModuleInfo, RegionShape, RejectReason } from "@shadowcat/types";
import { SceneInteractionBridge, Dice3DBridge, ActorSelection, TokenSelection, SettingsNav, BackupNav, ShareRulerPreference, i18n, performanceController } from "@shadowcat/ui-kit";
import type { HooksEmitApi, MemberProfile, UndoApi } from "@shadowcat/ui-kit";
import { AudioEngine, DEFAULT_DUCK_DEPTH, DEFAULT_LATE_SOUND_WAIT_SECS, setMediaElementFactory } from "@shadowcat/audio";
import { SvelteMap, SvelteSet, createSubscriber } from "svelte/reactivity";
import { LiveAssetResolver } from "./liveAssetResolver";
import { getWorldSnapshot, listWorlds } from "./api";
import { getAudioChannels, getKeybindings, getSessionState, setAudioChannels, getViewedLevel, setKeybindings, setViewedLevel as persistViewedLevel } from "./sessionState.svelte";
import { readAudioMirror, writeAudioMirror } from "./sessionState.svelte";

/** One authoritative event held back while a world-state reload loads its snapshot. */
interface HeldEvent {
  /** The command the event carried. */
  cmd: WireCommand;
  /** The id of the own intent that caused it, or `null`. */
  intentId: string | null;
}

/** A change of this person's that was sent and is not yet on the undo history. */
interface AwaitedChange {
  /** What the history is to call it; `"move"` for a move of tokens and `"push"` for a push of a
   * template, which the command names with the documents it wrote; `null` for a change that is no
   * item and only drops what was undone. */
  label: UndoLabel | "move" | "push" | null;
}

/** A request to put a change back that has no answer yet. */
interface AwaitedPutBack {
  /** The number of the command it wrote, once its event has come; `null` before. */
  seq: number | null;
  /** `true` once the connection closed before the reply: the event may still be replayed. */
  dropped: boolean;
  /** Answers the request and forgets it. */
  settle: (answer: PutBackAnswer) => void;
}

/** The documents whose position `ops` writes, or which they move to another parent or make anew.
 * Mirrors the server's test for a token that someone else moved.
 * @param ops One command's operations.
 * @returns The document ids.
 * @example
 * ```
 * positionWrites([{ op: "move", doc_id: "t1", parent_id: "s2", old_parent_id: "s1" }]); // ["t1"]
 * ```
 */
function positionWrites(ops: WireOperation[]): string[] {
  return ops.flatMap((op) => {
    if (op.op === "move") return [op.doc_id];
    if (op.op === "create") return [op.doc.id];
    if (op.op === "delete") return [];
    const moved = op.changes.some((change) => {
      if (change.path === "/engine/x" || change.path === "/engine/y") return true;
      if (change.path !== "/engine") return false;
      const before = change.old as Partial<TokenEngine> | undefined;
      const after = change.new as Partial<TokenEngine> | undefined;
      return before?.x !== after?.x || before?.y !== after?.y;
    });
    return moved ? [op.doc_id] : [];
  });
}

/** The WS connection lifecycle a `WorldSession` exposes as its reactive `state`. */
export type ConnState = "connecting" | "open" | "closed";

/** Options for {@link WorldSession.subscribeScene}. Shares its one field's shape with
 * `AppSubscribeSceneOptions` in `@shadowcat/ui-kit`'s `appContext` module by coincidence, not
 * by a package-boundary dependency — check that type too if this one's fields change. */
export interface SubscribeSceneOpts {
  /** GM-only see-as: resolve the channel as if for this user instead of self. */
  asUser?: string;
  /** The level to scope explored-fog accumulation/emission to (`"vision"` channel only;
   * ignored by every other channel) — forwarded to `WsClient.subscribeScene`'s own `level`. */
  level?: string;
}

/** One `subscribeScene` record, keyed by a locally-generated id in `WorldSession.#sceneSubs`
 * and (re-)established by `WorldSession.#establishScene`. */
interface SceneSubRecord {
  /** The SceneDerived channel name. */
  channel: string;
  /** Called with each new frame on that channel. */
  onUpdate: (f: SceneFrame) => void;
  /** GM-only see-as override, if this subscription used one. */
  asUser?: string;
  /** The level this subscription is scoped to (`"vision"` channel only). */
  level?: string;
  /** The currently-live WS handle, or `null` while (re-)establishing. */
  handle: SceneSubscription | null;
  /** Generation counter; bumped to invalidate a superseded establish attempt. */
  gen: number;
}

/** Construction options for `WorldSession`. */
export interface WorldSessionOpts {
  /** This client's own user id (ownership checks; see `WorldSession.selfId`). */
  selfId: string;
  /** Browser: webSocketConnect(wsUrl). Tests: a mock connect. */
  connect: Connect;
  /** First-party default modules, in activation order (the layout/core-ui module
   *  first so its region surfaces exist before panel modules activate). */
  modules: Module[];
  /** Diagnostics sink; defaults to the leveled console logger. */
  logger?: Logger;
  /** Eviction (this world or this account was deleted, the account was signed out everywhere,
   * or the membership or role in this world changed), or a `welcome` that seats this session
   * with another role than it held (`reason` is then `role_changed`). The shell routes the
   * user out of the world, or opens a new session when the role changed. For
   * `role_changed`, `onIntentsLost` has already reported changes this session cannot carry
   * over.
   * @param reason Set only when the membership or role in this world changed. */
  onEvicted?: (reason?: WireEvictionReason) => void;
  /** Terminal join refusal: the server refused this session's join before its first `welcome`
   * (the world does not exist, or this user is not a member). The WsClient has already stopped
   * — the shell tells the user and routes them out of the world. */
  onJoinRefused?: (code: "world_not_found" | "forbidden") => void;
  /** Called after every rejected intent, with the server's reason and any player-presentable
   * detail text — the optimistic prediction has already been rolled back (`#optimistic.reject`)
   * by the time this fires. The shell surfaces it as a toast; a headless caller (tests) may
   * leave it unset. */
  onReject?: (reason: RejectReason, detail: string | null) => void;
  /** Called once after a resync that dropped the prediction of changes sent on a connection that
   * closed before any reply. The shell tells the user.
   * @param mayBeSaved `false` when the replay was complete and did not confirm them, so the server
   * never received them. `true` when the replay began later than asked, so the server may have
   * saved them; current state was reloaded and the user should check. */
  onIntentsLost?: (mayBeSaved: boolean) => void;
  /** Called when a GM reset explored fog this player can see: the reset covers every user or this
   * user, and the scene is in this player's store. Never fires for a GM. The shell tells the
   * player; a headless caller may leave it unset. */
  onExploredFogReset?: () => void;
  /** Called when an `audio_transport` op this connection sent was refused, with the server's
   * player-presentable reason (fire-and-forget frame — there is no correlated reply to
   * reject instead). The shell surfaces it as a toast. */
  onAudioError?: (reason: string) => void;
  /** Called for every module problem: a load failure (`ModuleLoadResult.failed`) or a
   * non-`"activated"` `ModuleActivationOutcome`, from the first-party and external activation
   * passes and `reconcileInstalledModules`. `id` is the install folder id for an external module
   * and the registry id for a first-party one; `detail` is the failure message, or `null` for a
   * skipped module. Fired for the GM only, and once per change of a module's problem. The shell
   * surfaces it as a toast; a headless caller (tests) may leave it unset. */
  onModuleStatus?: (
    id: string,
    status: "skipped-deps-unmet" | "failed" | "load-failed",
    detail: string | null,
  ) => void;
  /** Called on each connection failure before the session's first `welcome` (see
   * `WsClientHandlers.onConnectFailure`), with the running count. The shell turns a run of them
   * into a first-connect hint; a headless caller may leave it unset. */
  onConnectFailure?: (consecutive: number) => void;
  /** Called on every `welcome` this session receives: the first connect and each reconnect. The
   * shell uses it to re-read the server's TLS status when an earlier read failed. */
  onWelcome?: () => void;
  /** External-module entry importer. Defaults to a runtime dynamic `import()`;
   * a seam for unit tests (jsdom cannot import a served module URL), not a
   * production configuration point. */
  importModule?: (url: string) => Promise<unknown>;
}

/** One enabled external module resolved against the installed catalog, as built by
 * `WorldSession.#buildEntries` and consumed by `WorldSession.#recordLoaded`. Carries the
 * install FOLDER id alongside the `(manifest, entry)` pair `loadModules` itself consumes,
 * because that pair alone loses the folder id — the key space `#externalModuleIds` is diffed
 * against — the moment it's handed to `loadModules`. */
interface ResolvedModuleEntry {
  /** The canonical install-folder id (`InstalledModuleInfo.id`); the server's enabled-set key
   * space, distinct from `manifest.id` (see `WorldSession.#buildEntries`'s own doc). */
  folderId: string;
  /** The discovered manifest, re-validated by `loadModules` before import. */
  manifest: ModuleManifest;
  /** The importable specifier/URL passed to `loadModules`' `ImportFn`. */
  entry: string;
}

/** The legacy-prefix global shape older WebKit exposes instead of the standard
 * `AudioContext` constructor (`createDeviceAudioContext`'s fallback read). */
interface WebkitAudioGlobal {
  /** The prefixed constructor (absent on every modern engine). */
  webkitAudioContext?: typeof AudioContext;
}

/** Construct the device's `AudioContext` for `AudioEngineOpts.createContext`: the standard
 * constructor first, then the legacy webkit-prefixed one; when NEITHER exists the throw is
 * what routes `AudioEngine.unlock` onto its degraded bare-element mode.
 * @returns The new audio context.
 * @example
 * ```
 * // wired as `AudioEngineOpts.createContext` in `WorldSession`'s constructor — exercised
 * // through `@shadowcat/audio`'s engine tests with a stub context
 * ```
 */
function createDeviceAudioContext(): AudioContext {
  const Ctor = globalThis.AudioContext ?? (globalThis as WebkitAudioGlobal).webkitAudioContext;
  if (!Ctor) throw new Error("this device has no Web Audio API");
  return new Ctor();
}

/**
 * Per-world session controller: owns the WS connection, the authoritative
 * `DocumentStore` + optimistic view, first-party and external module
 * activation, and the scene/chat/move/search request delegates the shell
 * exposes through `AppContext`. One instance per entered world; `enter(worldId)`
 * opens the connection and `leave()` tears it down.
 * @example
 * ```
 * declare const selfId: string;
 * declare const connect: Connect;
 * declare const layoutModule: Module;
 * declare const worldId: string;
 * const session = new WorldSession({ selfId, connect, modules: [layoutModule] });
 * await session.enter(worldId);
 * ```
 */
export class WorldSession {
  /** Authoritative document store, fed by `onCommand`; the rollback base for the
   * optimistic view (`documents`). */
  readonly store = new DocumentStore();
  /** Registry of contract declarations + contributions from active modules; passed
   * into `ModuleRegistry` and exposed to `AppContext`. */
  readonly contributions = new ContributionRegistry();
  /** Resolves asset ids to URLs; bumped on `onAssetChanged`. */
  readonly assets: AssetResolver = new LiveAssetResolver();
  /** Canvas interaction bridge: the Stage attaches the engine; tool components reach
   * it via AppContext. Stable across Stage remount. */
  readonly sceneInteraction = new SceneInteractionBridge();
  /** Roll -> 3D dice bridge: DiceOverlay attaches on mount; a system module reaches it via
   * AppContext even before the overlay has mounted. Stable across Stage/overlay remount. */
  readonly dice3d = new Dice3DBridge();
  /** The actor the place tool stamps; set by module-actors, read by scene-tools. Stable. */
  readonly actorSelection = new ActorSelection();
  /** Selected token ids for group-select; set by the factions panel, read by the select tool. Stable. */
  readonly tokenSelection = new TokenSelection();
  /** Category requests for settings panels (see `AppContext.settingsNav`). Stable. */
  readonly settingsNav = new SettingsNav();
  /** The request waiting for the backup browser (see `AppContext.backupNav`). Stable. */
  readonly backupNav = new BackupNav();
  /** Whether this session's user broadcasts their measure-tool drags (the shared live ruler's
   * toggle). Owned here because the session owns the user identity: it is constructed with the
   * session's immutable `selfId`, so it reads and persists under that user's storage key. The
   * `ToolRail` toggle writes it and the measure tool reads it through AppContext. */
  readonly shareRuler: ShareRulerPreference;
  /** `onAssetChanged` subscriber set. */
  #assetListeners = new Set<(msg: AssetChangedNotice) => void>();
  /** `onPing` subscriber set. */
  #pingListeners = new Set<
    (msg: {
      /** The scene the ping was placed on. */
      scene: string;
      /** Scene-space x coordinate. */
      x: number;
      /** Scene-space y coordinate. */
      y: number;
      /** The user who placed the ping. */
      user: string;
    }) => void
  >();
  /** `onEmote` subscriber set. */
  #emoteListeners = new Set<
    (msg: {
      /** The scene the token stands on. */
      scene: string;
      /** The token the emote plays over. */
      token: string;
      /** The user who emoted. */
      user: string;
      /** The emote glyph(s). */
      emote: string;
    }) => void
  >();
  /** `onRuler` subscriber set. */
  #rulerListeners = new Set<(msg: RulerNotice) => void>();
  /** `onVfx` subscriber set. */
  #vfxListeners = new Set<(msg: VfxNotice) => void>();
  /** `onPresentNote` subscriber set. */
  #presentNoteListeners = new Set<(msg: PresentNoteNotice) => void>();
  /** `onPortalOffer` subscriber set. */
  #portalOfferListeners = new Set<(msg: PortalOfferNotice) => void>();
  /** `onScrollingText` subscriber set. */
  #scrollingTextListeners = new Set<
    (msg: {
      /** The token the overlay plays over. */
      token: string;
      /** The overlay text. */
      text: string;
    }) => void
  >();
  /** Listeners for THIS client's own `moveRequest` outcomes —
   * not a broadcast of every scene viewer's moves, unlike `#pingListeners`. */
  #moveOutcomeListeners = new Set<
    (msg: {
      /** The token that moved. */
      tokenId: string;
      /** The `gesture` the request was issued with, when it had one. */
      gesture?: object;
      /** The derived outcome; see `moveRequest`'s doc for how `executed`/`truncated`
       * are derived and how they differ from `MoveStream.truncated`. */
      outcome: "executed" | "truncated" | "rejected";
      /** `true` on a `rejected` outcome the whole-session pause caused. */
      paused?: boolean;
    }) => void
  >();
  /** Live `subscribeScene` records, keyed by a locally-generated subscription id. */
  #sceneSubs = new Map<string, SceneSubRecord>();
  /** The WS connection lifecycle; `"open"` after `enter()`'s `WsClient.start()`
   * resolves, `"closed"` after `leave()`. */
  state = $state<ConnState>("closed");
  /** This client's role in the entered world, set from the Welcome frame; `null`
   * before the first Welcome and after `leave()`. */
  role = $state<WorldRole | null>(null);
  /** The entered world's id, set at the start of `enter()`; `null` after `leave()`. */
  world = $state<string | null>(null);
  /** The entered world's display name; holds the world id from `enter()` until a Welcome's
   * best-effort world-list read supplies the name, and keeps the id when that read fails. */
  worldName = $state("");
  /** Client-local GM override of the rendered/subscribed scene ("GM roams"). Never set for
   * a player (they follow `world-settings.activeScene`). Overrides `viewedSceneId` for THIS
   * client's own render + vision + see-as channels only; the server is unaware of it. */
  #gmViewedScene = $state<string | null>(null);
  /** GM per-scene token-selection stash: `setGmViewedScene` moves the live `tokenSelection` into
   * this map (keyed by the scene being LEFT) before switching, and restores whatever was stashed
   * for the scene being ENTERED (empty if never selected there) — so roaming away and back
   * preserves a selection instead of leaking it across scenes or losing it. */
  #tokenSelectionByScene = new Map<string, Set<string>>();
  /** GM per-scene viewed-level override (`sessionState`'s `viewedLevel` map), loaded lazily per
   * scene on first read. Never set for a player (they follow `levelOf` of their primary token's
   * elevation). A `SvelteMap`, not a plain `Map` wrapped in `$state` — `$state` only deep-proxies
   * plain objects/arrays (`Map`'s prototype is neither), so an in-place `.set()` on a plain
   * `$state<Map<...>>` is invisible to Svelte's reactivity; `SvelteMap` is the reactive built-in
   * that makes a `$derived`/`$effect` reading `viewedLevel` (e.g. `LevelSwitcher`'s `active` prop)
   * re-run after a `setViewedLevel` call. */
  #gmViewedLevel = new SvelteMap<string, string | null>();
  /** The server's resolved token footprints, replaced wholesale by each `"footprints"` frame.
   * `$state` so every consumer — canvas reconcile, hit-test, the place tool —
   * re-reads the same authoritative extents the moment a frame lands. `EMPTY_FOOTPRINTS` until
   * the first frame, under which a token draws at its document's own authored `w`/`h`. */
  #footprints = $state<FootprintLookup>(EMPTY_FOOTPRINTS);
  /** Handle for the session-owned `"footprints"` subscription; dropped in `leave()` so a second
   * `enter()` does not stack a duplicate record. */
  #footprintsSub: SceneSubscription | null = null;
  /** The server's resolved token nameplates and bars, replaced wholesale by each `"bars"` frame.
   * `$state` so the canvas re-projects the moment a frame lands; `EMPTY_BARS` until the first
   * frame, under which no nameplate or bar draws. */
  #bars = $state<BarsLookup>(EMPTY_BARS);
  /** Handle for the session-owned `"bars"` subscription; dropped in `leave()` so a second
   * `enter()` does not stack a duplicate record. */
  #barsSub: SceneSubscription | null = null;
  /** The per-device mixer + one-shot/loop engine (`AppContext.audio`'s backing); constructed
   * once here (its wire-facing closures read `#ws` lazily, so a pre-`enter()` read is a safe
   * no-op) and disposed in `leave()`. */
  #audioEngine: AudioEngine;
  /** The asset metadata the engine reads each sound's loudness correction from. */
  #assetMeta = new AssetMetaCache();
  /** The audio reactivity bridge, created on the first `audio` read (one per session):
   * `AudioEngine.subscribe` behind a `createSubscriber`, a bridge from the
   * engine's subscribe callback to Svelte reactivity — every `channels`/`duck` read through
   * `AppContext.audio` re-runs its caller's derivation on a device-state change. */
  #audioSubscribe: ReturnType<typeof createSubscriber> | null = null;
  /** The audio-state document-store subscription driving `#audioEngine.applyState`; dropped
   * in `leave()`. */
  #audioUnsub: (() => void) | null = null;
  /** Handle for the session-owned `"combat"` subscription; dropped in `leave()` so a second
   * `enter()` does not stack a duplicate record. */
  #combatSub: SceneSubscription | null = null;
  /** Handle for the session-owned `"audibility"` subscription; dropped in `leave()` so a
   * second `enter()` does not stack a duplicate record. */
  #audibilitySub: SceneSubscription | null = null;
  /** The full multi-scene payload from the latest `"audibility"` frame — cached (not just
   * forwarded) so `setGmViewedScene` can re-derive and re-apply the newly-viewed scene's slice
   * immediately on a roam, without waiting for the next server push (the SAME reason
   * `#footprints` caches its own multi-scene lookup rather than discarding it after use). */
  #audibilityPayload: AudibilityPayload = EMPTY_AUDIBILITY;
  /** userId → username for the world's members, fetched on every role's Welcome
   * (chat author/whisper-recipient name resolution; the GM additionally uses it
   * for see-as labels). A stable reactive Map (mutated in place, never reassigned)
   * so the reference captured into AppContext at mount stays valid and consumers
   * re-render when it populates on (re)connect. */
  readonly members = new SvelteMap<string, string>();
  /** userId → display profile (colour, pronouns, avatar URL) from the same roster read as
   * `members`; only members with something set have an entry. Mutated in place like `members`. */
  readonly memberProfiles = new SvelteMap<string, MemberProfile>();
  /** userId → whether that member currently has a live connection, set from the server's
   * `presence` transition frames and re-seeded from each Welcome's `online_users` snapshot.
   * Mutated in place like `members`, so the reference captured into AppContext at mount stays
   * valid. Once the roster read lands every member has an entry; before it, an absent key
   * means unknown, not offline. */
  readonly presence = new SvelteMap<string, boolean>();
  /** The members with a program at work in the world, seeded from each Welcome's `agent_users` and
   * kept current by the server's `agent_presence` frames. It says nothing about whether the member
   * is online. Mutated in place, like `presence`. */
  readonly agents = new SvelteSet<string>();
  /** Counter appended to a live-updated avatar URL (`avatarUrl`'s `version`) so an image
   * element re-requests bytes whose URL did not change. */
  #profileVersion = 0;
  /** World-default capability grants + declarative requirements from the latest Welcome; inputs
   * to the advisory `canEdit` gate. Re-set on every (re)connect. `$state` so a capability-only
   * Welcome (no other reactive field changing) still refreshes every `canEdit`-gated
   * `{#if}` reading through it. */
  #worldGrants: WireWelcome["world_default_grants"] = $state({ by_role: {}, by_user: {} });
  /** Module-declared write-capability requirements from the latest Welcome; the
   * advisory-only half of `canEdit`'s `#requirements` caveat — see `canEdit`'s doc. `$state`
   * for the same reactivity reason as `#worldGrants`. */
  #requirements: WireCapabilityRequirement[] = $state([]);
  /** This connection's own projected world-level capabilities from the latest Welcome
   * (`role_capabilities`); input to `canCreate`. Re-set on every (re)connect. `$state` so a
   * capability-only Welcome refreshes every `canCreate`-gated `{#if}` reading through it. */
  #roleCaps: WireWelcome["role_capabilities"] = $state({ all: [], by_type: {} });

  /** The live transport, constructed fresh in `enter()` and dropped in `leave()`;
   * `null` before the first `enter()` and after `leave()`. */
  #ws: WsClient | null = null;
  /** Set by `leave()` and never cleared: a session is single-use per world entry, so an
   * `enter()` that is still awaiting when `leave()` runs, or that starts afterwards, builds no
   * socket, subscription or store seed. */
  #left = false;
  /** Set once a role change has been reported (by the `evicted` frame or by a Welcome with another
   * role) and never cleared: this session is about to be replaced, so it sends no more saved-up
   * changes, reports nothing further about them and ignores later Welcomes. */
  #retired = false;
  /** The optimistic (predicted) document view backing `documents`. */
  #optimistic: OptimisticClient;
  /** Edits and token moves waiting to be sent. An edit waits whenever the session is not synced:
   * before the first socket opens, while the first connection attempts fail, and from a transport
   * close until the resync that follows it has finished. A token move waits only while the socket
   * is open and that resync is unfinished: with no connection it is refused at once, and a
   * transport close refuses the moves already waiting. Sent in FIFO order by
   * `#flushOfflineQueue`, which runs after that resync. */
  #offlineQueue: (
    | {
        /** Marks an edit. */
        kind: "intent";
        /** The correlated intent id, matched against the server echo/reject. */
        intentId: string;
        /** The operations predicted + queued as one intent. */
        ops: WireOperation[];
      }
    | {
        /** Marks a token move request that arrived while the session was not synced. */
        kind: "move";
        /** Sends the move on the synced transport and settles the caller's promise. */
        run: () => void;
        /** Refuses the move with the given error. */
        refuse: (e: Error) => void;
      }
  )[] = [];
  /** `false` from the moment the transport closes until `#flushOfflineQueue` runs after the
   * resync that follows it. While it is `false`, a new intent joins `#offlineQueue` even on an
   * open socket, so it cannot overtake an older queued intent. A world reload that began on an
   * earlier connection can finish while a newer connection is still resyncing and set it early;
   * edits then still go out in order, behind the queue. */
  #synced = true;
  /** Ids of the intents that were pending and already sent when the transport last closed. The
   * next resync either confirms them (their event names the id) or leaves them in the set, and
   * `onResyncComplete` then undoes the ones still pending. */
  #sentWhenDropped = new Set<string>();
  /** The person's changes that can be undone and redone. It lives as long as this session. */
  #undoStack = new UndoStack({
    now: () => Date.now(),
    settled: () => this.#settled(),
    state: () => this.#undoState(),
    putBack: (change) => this.#putBack(change),
  });
  /** Changes waiting for their event, keyed by intent or request id. */
  #awaited = new Map<string, AwaitedChange>();
  /** Those waiting in `commitIntent` for the server's answer, keyed by intent id. */
  #commits = new Map<string, (saved: boolean | null) => void>();
  /** Ids of the moves, doors, placed effects and portals that are sent and not yet answered. */
  #underWay = new Set<string>();
  /** Requests to put a change back with no answer yet, keyed by request id. */
  #putBacks = new Map<string, AwaitedPutBack>();
  /** The token of each portal offer received, keyed by offer id. */
  #offerTokens = new Map<string, string>();
  /** Those waiting in `#settled`. */
  #settledWaiters: (() => void)[] = [];
  /** Bridges the history's listeners to Svelte reactivity. */
  #historyChanged = createSubscriber((update) => this.#undoStack.subscribe(update));
  /** `true` once a resync replay began later than the watermark asked for: the events between
   * were never delivered, so current state must be reloaded when that resync completes. */
  #replayGap = false;
  /** Own and other events that arrive while `#reloadWorldState` waits for the snapshot, in
   * arrival order; `null` when no reload is in flight. Applied after the snapshot is seeded so a
   * newer event is neither lost nor overwritten by the older snapshot. */
  #heldEvents: HeldEvent[] | null = null;
  /** The optimistic (predicted) document view — the canvas render source, so a placed
   * or dragged document shows immediately. `store` stays the authoritative rollback base
   * (panels that want confirmed-only state read it).
   * @returns The optimistic client for this session. */
  get documents(): OptimisticClient {
    return this.#optimistic;
  }

  /** The current user's id (ownership checks).
   * @returns This client's own user id. */
  get selfId(): string {
    return this.opts.selfId;
  }

  /** The scene THIS client renders + subscribes to. A GM's local roam
   * (`#gmViewedScene`) overrides; otherwise follows `world-settings.activeScene`, else the first
   * scene. Reads the optimistic view + `#gmViewedScene` $state, so Svelte deriveds that read it
   * (bridged through `documents.subscribe`) react to both scene-doc changes and roam changes.
   * @returns The scene id this client renders/subscribes to, or `null` when the world has no scene yet. */
  get viewedSceneId(): string | null {
    return resolveViewedScene(this.#optimistic, { gmViewedScene: this.role === "gm" ? this.#gmViewedScene : null });
  }

  /** The server's resolved token footprints. There is no client-side footprint formula: the extent
   * the canvas draws and the hit-test picks is the one the server's
   * movement gate collides with, read off the `"footprints"` derived channel.
   * @returns The current lookup; `EMPTY_FOOTPRINTS` before the first frame. */
  get footprints(): FootprintLookup {
    return this.#footprints;
  }

  /** The server's resolved token nameplates and bars. The values and the decision of who receives
   * them are the server's, read off the `"bars"` derived channel; the client evaluates no
   * formula and applies no visibility rule of its own.
   * @returns The current lookup; `EMPTY_BARS` before the first frame. */
  get bars(): BarsLookup {
    return this.#bars;
  }

  /** The per-device audio seam (`AppContext.audio`). `AudioEngine` implements `AudioApi`
   * directly for everything but `setChannel`/`duck.setDepth`: those two additionally persist to
   * this device's `shadowcat.audio` mirror — a `localStorage` dependency `AudioEngine` itself
   * deliberately does not have, staying framework/platform-neutral — so this getter wraps
   * exactly those two surfaces. (`listenAs`, like `transport`, is the engine's own forwarder to
   * the `AudioEngineOpts` seam this session wires to `WsClient`.)
   * @returns The audio API the shell publishes on `AppContext.audio`. */
  get audio(): AudioApi {
    const engine = this.#audioEngine;
    const subscribeAudio = (this.#audioSubscribe ??= createSubscriber((update) =>
      engine.subscribe(update),
    ));
    /** Write every device-level audio setting to this device's mirror.
     * @example
     * ```
     * // private helper; exercised through `worldSession.test.ts`'s audio mirror cases
     * ```
     */
    const persistAudio = (): void => {
      if (typeof localStorage === "undefined") return;
      writeAudioMirror(localStorage, {
        duckDepth: engine.duck.depth,
        sounds: engine.sounds,
        recentSize: engine.recentSize,
      });
    };
    return {
      get channels() {
        subscribeAudio();
        return engine.channels;
      },
      setChannel: (id, patch) => {
        engine.setChannel(id, patch);
        setAudioChannels(engine.channels);
      },
      get sounds() {
        subscribeAudio();
        return engine.sounds;
      },
      setSound: (asset, patch) => {
        engine.setSound(asset, patch);
        persistAudio();
      },
      get recent() {
        subscribeAudio();
        return engine.recent;
      },
      get recentSize() {
        subscribeAudio();
        return engine.recentSize;
      },
      setRecentSize: (size) => {
        engine.setRecentSize(size);
        persistAudio();
      },
      unlock: () => engine.unlock(),
      get needsGesture() {
        subscribeAudio();
        return engine.needsGesture;
      },
      context: () => engine.context(),
      get duck() {
        const duck = engine.duck;
        return {
          addSource: (id: string) => duck.addSource(id),
          removeSource: (id: string) => duck.removeSource(id),
          get gain() {
            subscribeAudio();
            return duck.gain;
          },
          get depth() {
            subscribeAudio();
            return duck.depth;
          },
          setDepth: (depth: number) => {
            duck.setDepth(depth);
            persistAudio();
            engine.notifyAudioChanged();
          },
        };
      },
      playOneShot: (asset, opts) => engine.playOneShot(asset, opts),
      serverNow: () => engine.serverNow(),
      transport: (op) => engine.transport(op),
      listenAs: (token) => engine.listenAs(token),
      get listeningAs() {
        subscribeAudio();
        return engine.listeningAs;
      },
      preload: (asset) => engine.preload(asset),
    };
  }

  /** The session's keyboard shortcuts, for the tools a tab offers to read and change.
   * @returns The list and the rebind of the session's keybindings controller.
   * @example
   * declare const session: WorldSession;
   * const bound = session.keybindings.allBindings();
   */
  get keybindings(): Pick<KeybindingsController, "allBindings" | "rebind"> {
    return this.#keybindings;
  }

  /** The component-facing hook-emission seam (`AppContext.hooks`) — a thin forwarder onto the
   * session's own `HookBus` for statically-declared (`CoreHooks`) hook names. Built-in UI (the
   * chat composer's pre-send interception) emits through this; a module still LISTENS via its
   * own `ModuleContext.hooks.on` in `register()`, never through this getter.
   * @returns The hook-emission surface the shell publishes on `AppContext.hooks`. */
  get hooks(): HooksEmitApi {
    return { emitMutate: (name, payload) => this.#hooks.emitMutate(name, payload) };
  }

  /** GM local roam: view any scene without moving players. Ignored (warned) for a non-GM —
   * players have no local override. `null` clears the roam (follow `activeScene`).
   * @param id The scene to roam to, or `null` to resume following `activeScene`.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const otherSceneId: string | null;
   * session.setGmViewedScene(otherSceneId); // GM only; no-op+warns for a player
   * ```
   */
  setGmViewedScene(id: string | null): void {
    if (this.role !== "gm") {
      this.#logger.warn("setGmViewedScene ignored: caller is not a GM");
      return;
    }
    const leaving = this.viewedSceneId;
    if (leaving) this.#tokenSelectionByScene.set(leaving, new Set(this.tokenSelection.ids));
    this.#gmViewedScene = id;
    const entering = this.viewedSceneId;
    this.tokenSelection.set(entering ? (this.#tokenSelectionByScene.get(entering) ?? []) : []);
    // A roam carries no new server frame: re-apply the newly-viewed scene's slice from the
    // already-cached multi-scene payload immediately, rather than waiting for the next push.
    this.#audioEngine.applyAudibility(sceneAudibility(this.#audibilityPayload, entering));
  }

  /** The FIRST token (lowest `id`, for determinism) in `scene` whose `owner` equals `selfId` —
   * an advisory, client-only read mirroring the server's `token_effective_owner` override-first
   * rule at the shallow level; never authoritative. Used to derive a player's `viewedLevel` from
   * their own token's elevation.
   * @param scene The scene to search.
   * @returns The resolved token document, or `null` if the caller owns none in `scene`.
   * @example
   * ```
   * declare const scene: string;
   * // called from the viewedLevel getter; not part of the public API
   * this.#primaryTokenIn(scene);
   * ```
   */
  #primaryTokenIn(scene: string): WireDocument | null {
    const owned = this.#optimistic
      .query("token")
      .filter((t) => t.parent_id === scene && t.owner === this.selfId)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return owned[0] ?? null;
  }

  /** The level this client renders/subscribes to for the CURRENTLY viewed scene. A GM reads
   * `#gmViewedLevel`'s stash for that scene (seeded from `getViewedLevel` on first access); a
   * player follows `levelOf` of their primary token's elevation over the viewed scene's `levels`.
   * `null` for a level-less scene.
   * @returns The viewed level id, or `null`. */
  get viewedLevel(): string | null {
    const sceneId = this.viewedSceneId;
    if (sceneId === null) return null;
    const sceneDoc = this.#optimistic.query("scene").find((s) => s.id === sceneId);
    const levels = (sceneDoc?.engine as SceneEngine | undefined)?.levels ?? [];
    if (levels.length === 0) return null;
    if (this.role === "gm") {
      if (!this.#gmViewedLevel.has(sceneId)) {
        this.#gmViewedLevel.set(sceneId, getViewedLevel(this.world ?? "", sceneId));
      }
      const stashed = this.#gmViewedLevel.get(sceneId) ?? null;
      return levels.some((l) => l.id === stashed) ? stashed : (levels[0]?.id ?? null);
    }
    const primary = this.#primaryTokenIn(sceneId);
    const elevation = primary ? ((primary.engine as TokenEngine | undefined)?.elevation ?? 0) : 0;
    return levelOf(levels, elevation)?.id ?? null;
  }

  /** GM local viewed-level override for the current scene; ignored (warned) for a non-GM —
   * a player instead follows their primary token's level.
   * @param id The level to view, or `null` to clear to the scene's first level.
   * @example
   * ```
   * declare const session: WorldSession;
   * session.setViewedLevel("l2"); // GM only; no-op+warns for a player
   * ```
   */
  setViewedLevel(id: string | null): void {
    if (this.role !== "gm") {
      this.#logger.warn("setViewedLevel ignored: caller is not a GM");
      return;
    }
    const sceneId = this.viewedSceneId;
    if (sceneId === null) return;
    this.#gmViewedLevel.set(sceneId, id);
    if (this.world) persistViewedLevel(this.world, sceneId, id);
  }

  /** Live full-text search over documents (subscription seam). Ephemeral: NOT re-established
   * across reconnects (unlike `subscribeScene`) — the caller re-subscribes on the next query.
   * Rejects immediately when there is no live transport.
   * @param query The FTS query string.
   * @param opts Subscription options.
   * @param opts.limit Maximum number of hits to return.
   * @param opts.timeoutMs Timeout for the initial subscribe round-trip.
   * @param opts.docTypes Narrows the ranked candidates to the listed doc_types; empty/omitted
   * = every type.
   * @param onUpdate Called with the current hit set whenever the live results change.
   * @returns A handle that resolves once the subscription is established; call
   * `unsubscribe()` on it to stop receiving updates.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function render(hits: WireSearchHit[]): void;
   * const handle = await session.searchDocuments("goblin", { limit: 20 }, (hits) => render(hits));
   * handle.unsubscribe();
   * ```
   */
  searchDocuments(
    query: string,
    opts: {
      /** See the `@param opts.limit` doc above. */
      limit?: number;
      /** See the `@param opts.timeoutMs` doc above. */
      timeoutMs?: number;
      /** See the `@param opts.docTypes` doc above. */
      docTypes?: string[];
    },
    onUpdate: (hits: WireSearchHit[]) => void,
  ): Promise<SubscriptionHandle> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.subscribeSearch(query, opts, onUpdate);
  }

  /** Advisory client-side mirror of the server's Update-path check, for showing/hiding write
   * controls. GM bypasses; the server remains authoritative and rejects a bypass at apply_intent.
   *
   * Caveat (`#requirements`): the Welcome union mixes GM-authored world_cap_requirements
   * with module-declared manifest requirements. For GM-authored entries this mirror matches
   * server enforcement exactly. Module-published entries are advisory UX only — the server
   * does NOT reject a write solely because a module declared a requirement on that path, so
   * this gate can be stricter here than the server actually is for module-only requirements.
   *
   * Caveat (`gm_role`): the `role === "gm"` short-circuit immediately below returns `true`
   * unconditionally and never consults `doc.permissions.gm_role`. The server's GM bypass is
   * conditional — a document carrying `gm_role: Some(role)` floors even a GM to an ordinary
   * `DocRole` resolution instead of the unconditional grant (`effective_role`/`resolve_access`)
   * — so this gate's write affordances can over-permit on a
   * `gm_role`-capped document. Advisory-only, not a live bug today: `Repository::apply_intent`
   * re-checks independently, and separately rejects every ordinary client Update to a `message` doc
   * outright regardless of role. `build_message_doc` is the only place the SERVER
   * constructs a `gm_role` today — NOT a bound on where it can live: it is an ordinary field on
   * every document's `permissions` block, so do not assume it is chat-specific (see the SCOPE
   * NOTE on `canWritePath` in `@shadowcat/core`).
   *
   * @param doc The document being edited.
   * @param path The JSON-pointer path within `doc` the caller wants to write.
   * @returns Whether write controls for `path` should be shown to this user.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const doc: WireDocument;
   * declare function showHpInput(): void;
   * if (session.canEdit(doc, "/system/hp")) showHpInput();
   * ```
   */
  canEdit(doc: WireDocument, path: string): boolean {
    if (this.role === "gm") return true;
    const role = this.role;
    if (!role) return false;
    return canWritePath(path, this.#capsFor(doc, role), false, this.#requirements);
  }

  /** The caller's resolved capability set on `doc` — the shared resolution `canEdit` and
   * `canDelete` both build on. Effective ownership (a linked token inherits its actor's owner)
   * floors the caller at DocRole.Owner, mirroring the server's `effective_role` —
   * token-scoped there, so token-scoped here (`ownerFloorApplies`). Resolved from the
   * OPTIMISTIC view so a just-reassigned owner gates controls without waiting for the echo.
   * @param doc The document to resolve capabilities against.
   * @param role The caller's non-GM world role (callers have already handled the GM/unresolved
   * cases before reaching here).
   * @returns The resolved capability set.
   * @example
   * ```
   * // private helper; not part of the public API — see canEdit/canDelete
   * declare const doc: WireDocument;
   * this.#capsFor(doc, "player");
   * ```
   */
  #capsFor(doc: WireDocument, role: WorldRole): Set<string> {
    const owned = ownerFloorApplies(doc, this.opts.selfId, this.#optimistic);
    return resolveCaps(doc.permissions, this.opts.selfId, role, this.#worldGrants, owned);
  }

  /** Advisory mirror of the server's `Operation::Delete` gate: whether this caller may
   * delete `doc`. A GM may always delete; an unresolved role (not yet connected) may
   * never; otherwise the resolved capability set (see `#capsFor`) must hold
   * `core:delete` — never derived from `doc.owner` (see `grantAuthor`'s doc: the
   * DocRole `owner` grant, not the `owner` field, is what carries delete authority).
   * @param doc The document to check.
   * @returns Whether this caller may delete `doc`.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const doc: WireDocument;
   * declare function showDeleteButton(): void;
   * if (session.canDelete(doc)) showDeleteButton();
   * ```
   */
  canDelete(doc: WireDocument): boolean {
    if (this.role === "gm") return true;
    const role = this.role;
    if (!role) return false;
    return this.#capsFor(doc, role).has("core:delete");
  }

  /** Advisory mirror of the server's `core:create` policy (`WorldCapDefaults::role_has`,
   * consulted by `apply_intent`): whether this caller may create a document of `docType`.
   * @param docType The document's `doc_type`.
   * @returns Whether the create is advisory-permitted.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function showNewNoteButton(): void;
   * if (session.canCreate("note")) showNewNoteButton();
   * ```
   */
  canCreate(docType: string): boolean {
    const role = this.role;
    if (!role) return false;
    return canCreateDoc(docType, role, this.#roleCaps);
  }
  /** The tools this tab offers to a program at work in the world: modules add theirs through
   * `ModuleContext.tabTools`. */
  readonly tabTools = new TabToolRegistry();
  /** The send of the changed tool list that is waiting for the end of this turn, if one is. */
  #tabToolsSend: ReturnType<typeof setTimeout> | null = null;
  /** Removes the listeners that report this tab coming to the front; called in `leave()`. */
  #tabFocusUnsub: (() => void) | null = null;
  /** When this tab was last seen in front, by `performance.now`; `null` if it never was. */
  #frontAt: number | null = null;
  /** Registry of first-party + external modules; `activate()` is called from
   * `#onWelcome`. */
  #modules: ModuleRegistry;
  /** The shared hook bus every module's `hooks` wrapper delegates to, and the bus
   * `#combatEmitter` emits `combat:*` events on. Held directly (not read back off
   * `ModuleRegistry`, which does not expose its `Deps`) so `defineCombatHooks` can declare
   * against it before any module registers a listener. */
  #hooks: HookBus;
  /** The session's keybindings controller: owns the window keydown listener, every module's
   * bindings, and the account's overrides (loaded from `sessionState` at construction and
   * written back on every change). Disposed in `leave()`. */
  #keybindings: KeybindingsController;
  /** Unsubscribes the `sessionState` write-back from `#keybindings`; called in `leave()`. */
  #keybindingsUnsub: () => void;
  /** The shared service registry every module's `services` wrapper delegates to; also where
   * `#combat` is provided under `COMBAT_SERVICE` for module lookup. */
  #services: ServiceRegistry;
  /** The combat seam controller, exposed to Svelte via `get combat()` and to every module via
   * `COMBAT_SERVICE`. Constructed once per session (before any world is entered); its `world`/
   * `role` deps read `this.world`/`this.role` live rather than snapshotting them. */
  #combat: CombatController;
  /** Chains `combat:*` hook emissions from `onCommand`'s derived events onto a strict-order
   * queue; see `CombatHookEmitter`'s own doc. */
  #combatEmitter: CombatHookEmitter;
  /** Diagnostics sink for this session; `opts.logger` or a console default. */
  #logger: Logger;
  /** In-world bootstrap guards. Modules are ADDED exactly once per session
   * (re-adding would duplicate registrations). `#activated` is set
   * synchronously before the `activate()` call (so a Welcome arriving while a
   * prior one is still mid-activation cannot re-enter and double-activate),
   * but reverts to `false` if `activate()` throws — a thrown activation (e.g.
   * a contract cycle) is therefore re-attempted on the next Welcome instead of
   * being cached for the session's life with every Surface silently empty.
   * `ModuleRegistry.activate` is incremental (activates only not-yet-active
   * modules), so a retry never double-activates an already-active module. */
  #modulesAdded = false;
  /** Latches only on a SUCCESSFUL `activate()`; reverted to `false` in the catch on
   * a thrown activation so the next Welcome retries — see the field-level doc above. */
  #activated = false;
  /** The connected server's version, captured at Welcome: the engine-compat check of every
   * external-module load reads it. */
  #serverVersion: string | undefined;
  /** The Welcome's `keeps_deleted_files`; `true` until it arrives. */
  #keepsDeletedFiles = true;
  /** Settles when every module change queued so far has been carried out; see
   * `#queueModuleChange`. */
  #moduleChanges: Promise<void> = Promise.resolve();
  /** Every EXTERNAL (community) module currently loaded into `#modules`, keyed on the canonical
   * install FOLDER id (`InstalledModuleInfo.id` — the same key space `getEnabledModules`/
   * `listInstalledModules` use) and mapped to that module's own declared manifest id — first-party
   * modules (`opts.modules`) are never tracked here. Two distinct id spaces, both load-bearing:
   * `reconcileInstalledModules` diffs the FOLDER-id keys against a freshly-fetched enabled set
   * (which is folder-id-keyed), but `ModuleRegistry.unload` operates on `module.manifest.id`
   * (what `ModuleRegistry.add` actually keys the module under) — a folder id and its manifest id
   * may legitimately differ (see `#buildEntries`'s own doc), so unloading by the wrong one either
   * throws (module not found) or silently no-ops. */
  #externalModuleIds = new Map<string, string>();
  /** The `<link>` element carrying each loaded external module's declared
   * stylesheet (`ModuleManifest.style`), keyed by manifest id. Removed on
   * unload (reconcile) and in bulk on `leave()` — a link left behind would
   * keep a previous world's module styles applied app-wide. */
  #moduleStyleLinks = new Map<string, HTMLLinkElement>();
  /** The last known problem per module, keyed on the install folder id for an external module
   * and the registry id for a first-party one. A module with no entry has no known problem; a
   * later successful activation or a successful reload removes its entry. Reactive, so the
   * module manager reads it through `AppContext.moduleStatus` and re-renders as passes land. */
  readonly moduleStatus = new SvelteMap<string, ModuleStatusEntry>();

  /** Construct a session bound to one connection factory + default module set; call
   * `enter(worldId)` to open the world connection.
   * @param opts Connection factory, default modules, and diagnostics/eviction callbacks.
   * @example
   * ```
   * declare const selfId: string;
   * declare const connect: Connect;
   * declare const layoutModule: Module;
   * const session = new WorldSession({ selfId, connect, modules: [layoutModule] });
   * ```
   */
  constructor(private readonly opts: WorldSessionOpts) {
    this.shareRuler = new ShareRulerPreference(opts.selfId, typeof localStorage === "undefined" ? undefined : localStorage);
    this.#logger = opts.logger ?? consoleLogger();
    this.#optimistic = new OptimisticClient(this.#logger);
    this.#hooks = new HookBus(this.#logger);
    defineCombatHooks(this.#hooks);
    defineChatComposerHooks(this.#hooks);
    // Real consumer of core:hook-fault (see HookBus's own doc): a faulting listener is already
    // isolated from the hook it faulted on, but this session-wide sink is what makes the fault
    // itself observable in this world's diagnostics, same sink `#onWelcome`'s own catch-all uses.
    this.#hooks.on("core:hook-fault", (p) => {
      const fault = p as HookFaultPayload;
      this.#logger.error(`hook ${fault.hook} handler faulted`, fault.error);
    });
    this.#services = new ServiceRegistry();
    this.#combat = new CombatController({
      documents: this.#optimistic,
      dispatchIntent: (ops) => this.dispatchIntent(ops),
      sendCombat: (m) => (this.#ws ? this.#ws.combat(m) : Promise.reject(new NotConnectedError())),
      selfId: opts.selfId,
      role: () => (this.role === "gm" ? "gm" : this.role ? "player" : null),
      canEdit: (doc, path) => this.canEdit(doc, path),
      // `enter(worldId)` sets `this.world` before any document mutation can reach this
      // controller. Before `enter()` (or after `leave()`), `dispatchIntent` is a GUARDED DROP —
      // it warns and discards, returning `false` — and the controller turns that `false` into a
      // thrown `CombatClientError`, so an op built against the empty-string fallback is never
      // transmitted and no fabricated id is ever returned for a discarded op.
      world: () => this.world ?? "",
      logger: this.#logger,
    });
    this.#combatEmitter = new CombatHookEmitter(this.#hooks, this.#logger);
    this.#services.provide(COMBAT_SERVICE, this.#combat, { version: COMBAT_HOOK_VERSION });
    const mirror = typeof localStorage !== "undefined" ? readAudioMirror(localStorage) : undefined;
    this.#audioEngine = new AudioEngine({
      resolver: this.assets,
      serverNow: () => this.#ws?.serverNow() ?? 0,
      transport: (op) => this.#ws?.audioTransport(op),
      listenAs: (token) => this.#ws?.audioListenAs(token),
      createContext: createDeviceAudioContext,
      lateSoundWaitSecs: () => {
        const doc = this.documents.query("world-settings")[0];
        /** The world-settings engine body (only the audio overlay's effect wait is read here). */
        const engine = doc?.engine as {
          /** The audio overlay. */
          audio?: {
            /** How long after its trigger a sound effect may become ready and still play, seconds. */
            lateSoundWaitSecs?: number | null;
          };
        } | undefined;
        return engine?.audio?.lateSoundWaitSecs ?? DEFAULT_LATE_SOUND_WAIT_SECS;
      },
      editsDefault: (source) => {
        const sound = soundDefault(source, this.documents);
        return !!sound && this.canEdit(sound.doc, sound.path);
      },
      loudness: this.#assetMeta,
      duckDepth: mirror?.duckDepth ?? DEFAULT_DUCK_DEPTH,
      raf: (cb) => requestAnimationFrame(cb),
      caf: (handle) => cancelAnimationFrame(handle),
      timer: {
        setTimeout: (cb, ms) => window.setTimeout(cb, ms),
        clearTimeout: (handle) => window.clearTimeout(handle),
        setInterval: (cb, ms) => window.setInterval(cb, ms),
        clearInterval: (handle) => window.clearInterval(handle),
      },
      visibility: {
        isVisible: () => document.visibilityState === "visible",
        subscribe: (cb) => {
          document.addEventListener("visibilitychange", cb);
          return () => document.removeEventListener("visibilitychange", cb);
        },
      },
      spatial: () => performanceController.current.spatialAudio,
    });
    setMediaElementFactory(() => document.createElement("audio"));
    // The account's channel volumes win; a device that still holds them in its mirror hands them
    // to the account once and stops mirroring them.
    const account = getAudioChannels();
    const takenOver = account ? undefined : mirror?.channels;
    for (const [id, state] of Object.entries(account ?? takenOver ?? {})) {
      this.#audioEngine.setChannel(id as AudioChannelId, state);
    }
    if (takenOver && Object.keys(takenOver).length > 0) {
      setAudioChannels(this.#audioEngine.channels);
    }
    if (mirror) {
      if (mirror.channels && typeof localStorage !== "undefined") {
        writeAudioMirror(localStorage, {
          duckDepth: mirror.duckDepth,
          sounds: mirror.sounds,
          recentSize: mirror.recentSize,
        });
      }
      for (const [asset, sound] of Object.entries(mirror.sounds ?? {})) {
        this.#audioEngine.setSound(asset, sound);
      }
      if (mirror.recentSize !== undefined) this.#audioEngine.setRecentSize(mirror.recentSize);
    }
    this.#keybindings = new KeybindingsController(this.#hooks);
    this.#keybindings.loadOverrides(getKeybindings());
    this.#keybindingsUnsub = this.#keybindings.subscribe(() =>
      setKeybindings(this.#keybindings.serializeOverrides()),
    );
    this.#modules = new ModuleRegistry({
      keybindings: this.#keybindings,
      hooks: this.#hooks,
      services: this.#services,
      middleware: new MiddlewareChain(),
      store: this.store,
      client: this.#optimistic,
      logger: this.#logger,
      contributions: this.contributions,
      i18n,
      dispatchIntent: (ops) => this.dispatchIntent(ops),
      userSettings: new UserModuleSettings(getSessionState().modules),
      tabTools: this.tabTools,
    });
    // Changes made in one turn (a module offering several tools) go out as one list.
    this.tabTools.subscribe(() => {
      if (this.#tabToolsSend !== null) return;
      this.#tabToolsSend = setTimeout(() => {
        this.#tabToolsSend = null;
        this.#registerTab();
      }, 0);
    });
  }

  /** Offers this tab's tools on the current connection, with how long ago the tab was in front,
   * so that of several tabs that register anew the one last looked at stays first.
   * @example
   * this.#registerTab();
   */
  #registerTab(): void {
    let ago: number | undefined;
    if (document.hasFocus()) ago = 0;
    else if (this.#frontAt !== null) ago = Math.round(performance.now() - this.#frontAt);
    this.#ws?.registerTab(this.tabTools.list(), ago);
  }

  /** The combat seam: reads over the optimistic view, server-resolved resource numbers, the
   * server-owned clock's intents, and document helpers. See `CombatApi`'s own doc.
   * @returns This session's combat controller. */
  get combat(): CombatApi {
    return this.#combat;
  }

  /** Predict `ops` optimistically and transmit them as one correlated Intent. The
   * single `intent_id` ties the local prediction to the server event that carries it, or to
   * the reject. ORDERING: `applyIntent` runs BEFORE `ws.send` on every path that
   * predicts at all — the optimistic view is updated first, so a synchronous reader
   * observing the send has already seen the prediction, and a send that throws cannot
   * leave a transmitted-but-unpredicted op. While reconnecting (transport down but `running`), predict AND queue:
   * every offline intent queues and is sent in queue order. A flush happens after resync
   * (the optimistic view rebases onto authoritative state first). An intent made on the new
   * socket before that flush ends queues too, behind the older ones, so the server receives
   * edits in the order they were made. When stopped, drop
   * without an orphaned pending entry.
   * @param ops The operations to predict + transmit as one intent.
   * @returns `true` when `ops` were predicted and transmitted or queued; `false` when they were
   * dropped (no socket, or a stopped one) — the one signal a caller that must not silently lose
   * a write (`CombatController`) turns into an explicit failure.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const docId: string;
   * session.dispatchIntent([
   *   { op: "update", doc_id: docId, changes: [{ path: "/system/hp", old: 8, new: 10 }] },
   * ]);
   * ```
   */
  dispatchIntent(ops: WireOperation[]): boolean {
    return this.#dispatch(ops) !== null;
  }

  /** `dispatchIntent` that answers what the server did with the change (`AppContext.commitIntent`).
   * @param ops The operations to predict + transmit as one intent.
   * @returns Resolves `true` once saved, `false` when refused or dropped unsent, `null` when the
   * connection or session was lost before the answer.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const ops: Parameters<WorldSession["commitIntent"]>[0];
   * const saved = await session.commitIntent(ops);
   * ```
   */
  commitIntent(ops: WireOperation[]): Promise<boolean | null> {
    const intentId = this.#dispatch(ops);
    if (intentId === null) return Promise.resolve(false);
    return new Promise((resolve) => this.#commits.set(intentId, resolve));
  }

  /** Answers the `commitIntent` call waiting for an intent, if one does.
   * @param intentId The intent's id.
   * @param saved What happened to it, as `commitIntent` resolves.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#answerCommit("intent-1", true);
   * ```
   */
  #answerCommit(intentId: string, saved: boolean | null): void {
    this.#commits.get(intentId)?.(saved);
    this.#commits.delete(intentId);
  }

  /** Names, predicts and sends one intent.
   * @param ops The operations.
   * @returns The intent's id, or `null` when it was dropped.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#dispatch([]);
   * ```
   */
  #dispatch(ops: WireOperation[]): string | null {
    const intentId = randomUuid();
    // Named before it is predicted, from the documents as they were; a document that an earlier
    // unconfirmed change made is only in the predicted view.
    if (ops.length > 0) {
      const label = labelOf(ops, {
        get: (id) => this.store.get(id) ?? this.#optimistic.get(id),
        query: (docType) => this.#optimistic.query(docType),
      });
      this.#awaited.set(intentId, { label });
    }
    if (this.#sendIntent(ops, intentId)) return intentId;
    this.#awaited.delete(intentId);
    return null;
  }

  /** Predicts and sends one intent as `dispatchIntent` describes, and puts nothing on the undo
   * history.
   * @param ops The operations.
   * @param intentId The intent's id.
   * @returns `false` when they were dropped.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#sendIntent([], randomUuid());
   * ```
   */
  #sendIntent(ops: WireOperation[], intentId: string): boolean {
    if (this.#ws?.connected && this.#synced && this.#offlineQueue.length === 0) {
      this.#optimistic.applyIntent(intentId, ops);
      this.#ws.send({ type: "intent", intent_id: intentId, ops });
      return true;
    }
    if (this.#ws?.running) {
      // Reconnecting or resyncing: predict now (immediate feedback) and queue for FIFO replay.
      this.#optimistic.applyIntent(intentId, ops);
      this.#offlineQueue.push({ kind: "intent", intentId, ops });
      return true;
    }
    // Stopped (or no socket): no reconnect is coming, so drop without predicting —
    // an orphaned pending entry would never be confirmed or rejected.
    this.#logger.warn("dropping intent: world session stopped");
    return false;
  }

  /** Applies one authoritative command to the store and the optimistic view, and emits the combat
   * hook events it causes.
   * @param cmd The command to apply.
   * @param intentId The id of the own intent that caused it, or `null`.
   * @example
   * ```
   * // called from the onCommand handler and #reloadWorldState; not part of the public API
   * declare const cmd: WireCommand;
   * this.#applyCommand(cmd, null);
   * ```
   */
  #applyCommand(cmd: WireCommand, intentId: string | null): void {
    // Pre-scan cheaply: an ordinary token drag never touches a combat/combatant doc or
    // an embedded effect field, so it skips both the pre-image snapshot and the derive
    // call below entirely.
    const touches = commandTouchesCombat(cmd, this.store);
    const before = new Map<string, WireDocument | undefined>();
    if (touches) {
      for (const op of cmd.ops) {
        const id = op.op === "update" || op.op === "move" ? op.doc_id : op.doc.id;
        before.set(id, this.store.get(id));
      }
    }
    this.store.applyCommand(cmd);
    this.#optimistic.applyCommand(cmd, intentId);
    if (touches) {
      this.#combatEmitter.emit(deriveCombatHookEvents((id) => before.get(id), cmd, this.store));
    }
    this.#noteCommand(cmd, intentId);
  }

  /** Keeps the undo history in step with one command of the server: an awaited change of the person's
   * becomes an item, and a player's moves of a token that someone else moved leave the history.
   * @param cmd The command.
   * @param intentId The id of the own intent or request that caused it, or `null`.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const cmd: WireCommand;
   * this.#noteCommand(cmd, null);
   * ```
   */
  #noteCommand(cmd: WireCommand, intentId: string | null): void {
    if (intentId !== null) {
      this.#answerCommit(intentId, true);
      const awaited = this.#awaited.get(intentId);
      if (awaited) {
        this.#awaited.delete(intentId);
        const { label } = awaited;
        const change = { seq: cmd.seq, change: intentId };
        if (label === "move") {
          const tokens = positionWrites(cmd.ops);
          const playerMoveOf = this.role === "gm" ? null : tokens;
          this.#undoStack.push({ label: this.#requestLabel("moved", tokens), playerMoveOf, change });
        } else if (label === "push") {
          const copies = cmd.ops.map((op) => (op.op === "update" || op.op === "move" ? op.doc_id : op.doc.id));
          this.#undoStack.push({ label: this.#requestLabel("changed", copies), playerMoveOf: null, change });
        } else if (label) this.#undoStack.push({ label, playerMoveOf: null, change });
        else this.#undoStack.dropRedos();
      }
      this.#underWay.delete(intentId);
      const putBack = this.#putBacks.get(intentId);
      if (putBack) {
        putBack.seq = cmd.seq;
        if (putBack.dropped) putBack.settle({ ok: true, now: { seq: cmd.seq, change: intentId }, warnings: [] });
      }
    }
    if (cmd.author !== this.selfId) {
      for (const id of positionWrites(cmd.ops)) this.#undoStack.dropMovesOf(id);
    }
    this.#checkSettled();
  }

  /** Whether a request to put a change back can be made now.
   * @returns `"offline"` without a synced connection, `"paused"` while the session pause holds this
   * person, else `"ready"`.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#undoState();
   * ```
   */
  #undoState(): "ready" | "offline" | "paused" {
    if (!this.#ws?.connected || !this.#synced) return "offline";
    return this.role && sessionFreezes(this.#optimistic, this.role) ? "paused" : "ready";
  }

  /** Whether none of the person's changes is under way, or no answer can come.
   * @returns `true` when an undo need not wait.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#isSettled();
   * ```
   */
  #isSettled(): boolean {
    if (!this.#ws?.connected || !this.#synced) return true;
    return this.#underWay.size === 0 && this.#optimistic.pendingIntents().length === 0;
  }

  /** Waits until the person's changes under way are answered.
   * @returns Resolves then, or when the connection is lost.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.#settled();
   * ```
   */
  #settled(): Promise<void> {
    if (this.#isSettled()) return Promise.resolve();
    return new Promise((resolve) => this.#settledWaiters.push(resolve));
  }

  /** Releases those waiting in `#settled` once there is nothing to wait for.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#checkSettled();
   * ```
   */
  #checkSettled(): void {
    if (this.#settledWaiters.length === 0 || !this.#isSettled()) return;
    for (const resolve of this.#settledWaiters.splice(0)) resolve();
  }

  /** Asks the server to put a change back. A connection that closes before the reply leaves the
   * request open until the replay after the reconnect has or has not brought its event.
   * @param change The command to put back.
   * @returns The answer.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.#putBack({ seq: 4, change: "intent-1" });
   * ```
   */
  #putBack(change: ChangeRef): Promise<PutBackAnswer> {
    const ws = this.#ws;
    const lost: PutBackAnswer = { ok: false, reason: "lost", detail: null };
    if (!ws) return Promise.resolve(lost);
    const id = randomUuid();
    return new Promise((resolve) => {
      const awaited: AwaitedPutBack = {
        seq: null,
        dropped: false,
        settle: (answer) => {
          this.#putBacks.delete(id);
          resolve(answer);
        },
      };
      this.#putBacks.set(id, awaited);
      ws.undoChange(change, id).then(
        ({ now, warnings }) => awaited.settle({ ok: true, now, warnings }),
        (e: unknown) => {
          if (e instanceof UndoError) awaited.settle({ ok: false, reason: e.reason, detail: e.detail });
          else if (!(e instanceof NotConnectedError) || this.#left) awaited.settle(lost);
          else if (awaited.seq !== null) awaited.settle({ ok: true, now: { seq: awaited.seq, change: id }, warnings: [] });
          else awaited.dropped = true;
        },
      );
    });
  }

  /** Counts a request that only an event or a refusal answers as under way, until one of them or the
   * silence that means success.
   * @param id The request's id.
   * @param awaited What the history is to call the change.
   * @param send Sends the request.
   * @returns What `send` returns.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const id: string;
   * declare const awaited: AwaitedChange;
   * declare const ws: WsClient;
   * this.#track(id, awaited, () => ws.toggleDoor("s1", "w1", "open", id));
   * ```
   */
  #track<T>(id: string, awaited: AwaitedChange, send: () => Promise<T>): Promise<T> {
    this.#awaited.set(id, awaited);
    this.#underWay.add(id);
    const sent = send();
    sent.then(
      () => this.#answered(id),
      (e: unknown) => {
        // With no reply the change may still be stored, and its replayed event then names it.
        if (!(e instanceof NotConnectedError || e instanceof RequestTimeoutError)) this.#awaited.delete(id);
        this.#answered(id);
      },
    );
    return sent;
  }

  /** Marks a tracked request as answered.
   * @param id The request's id.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const id: string;
   * this.#answered(id);
   * ```
   */
  #answered(id: string): void {
    this.#underWay.delete(id);
    this.#checkSettled();
  }

  /** Whether a deleted file goes to the server trash, where an undo takes it back.
   * @returns `false` when the server's trash is off.
   * @example
   * ```
   * declare const session: WorldSession;
   * const final = !session.keepsDeletedFiles();
   * ```
   */
  keepsDeletedFiles(): boolean {
    return this.#keepsDeletedFiles;
  }

  /** Deletes assets as one change, which an undo takes back while the server keeps the files. With
   * the trash off nothing could be undone, so the history gets no item.
   * @param ids The assets; at least one.
   * @param name The asset's name when `ids` holds one, for the history; else `null`.
   * @returns Resolves once the server has deleted them; rejects with its reason.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.deleteAssets(["00000000-0000-0000-0000-000000000001"], "forest.png");
   * ```
   */
  deleteAssets(ids: string[], name: string | null): Promise<void> {
    const world = this.world;
    if (!world) return Promise.reject(new NotConnectedError());
    if (!this.#keepsDeletedFiles) return deleteAssets(world, ids).then(() => this.#undoStack.dropRedos());
    const id = randomUuid();
    const label: UndoLabel = { verb: "deleted", docType: "asset", name, count: ids.length };
    return this.#track(id, { label, playerMoveOf: null }, () => deleteAssets(world, ids, id));
  }

  /** Deletes an asset folder as one change, which an undo takes back.
   * @param folderId The `asset_folder` document.
   * @param assets `"reparent"` keeps the files, moving them to the parent; `"delete"` deletes them.
   * @returns Resolves once the server has deleted it; rejects with its reason.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.deleteAssetFolder("00000000-0000-0000-0000-000000000001", "reparent");
   * ```
   */
  deleteAssetFolder(folderId: string, assets: "reparent" | "delete"): Promise<void> {
    const id = randomUuid();
    const awaited = { label: this.#requestLabel("deleted", folderId), playerMoveOf: null };
    return this.#track(id, awaited, () => deleteAssetFolder(folderId, assets, id));
  }

  /** Names a change the server makes from a request, out of the confirmed documents.
   * @param verb What it does.
   * @param docIds The documents it changes.
   * @returns The label.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#requestLabel("moved", ["token-1"]);
   * ```
   */
  #requestLabel(verb: UndoLabel["verb"], docIds: string[]): UndoLabel {
    const doc = this.store.get(docIds[0]);
    const name = doc && docIds.length === 1 ? labelName(doc, this.store) : null;
    return { verb, docType: doc?.doc_type ?? "", name, count: docIds.length };
  }

  /** The undo history of this session and the ways to move in it. Reading `history`, `canUndo` or
   * `canRedo` in a reactive context follows it.
   * @returns The history's face for `AppContext.undo`.
   * @example
   * ```
   * declare const session: WorldSession;
   * if (session.undo.canUndo) await session.undo.undo();
   * ```
   */
  get undo(): UndoApi {
    const stack = this.#undoStack;
    const read = () => {
      this.#historyChanged();
      return stack.history();
    };
    return {
      get history() {
        return read();
      },
      get canUndo() {
        return read().current > 0;
      },
      get canRedo() {
        const { items, current } = read();
        return current < items.length;
      },
      undo: () => stack.undo(),
      redo: () => stack.redo(),
      jump: (index) => stack.jump(index),
    };
  }

  /** Undoes every intent that was sent on a transport that has since closed and is still
   * pending after the resync (the replay did not confirm it), then reports it once through
   * `opts.onIntentsLost`.
   * @example
   * ```
   * // called from onResyncComplete; not part of the public API
   * this.#undoLostIntents();
   * ```
   */
  #undoLostIntents(): void {
    if (this.#retired || this.#sentWhenDropped.size === 0) return;
    const stillPending = new Set(this.#optimistic.pendingIntents());
    let lost = false;
    for (const id of this.#sentWhenDropped) {
      if (!stillPending.has(id)) continue;
      this.#optimistic.reject(id);
      this.#awaited.delete(id);
      this.#answerCommit(id, null);
      lost = true;
    }
    this.#sentWhenDropped.clear();
    if (lost) this.opts.onIntentsLost?.(false);
  }

  /** Reports the changes a replacement session cannot carry over, through `opts.onIntentsLost`:
   * `false` for changes still waiting in the offline queue (never sent, so not saved), `true` for
   * changes sent and not yet confirmed (the server may have saved them). Says nothing when there are none.
   * Retires the session: it sends nothing more and reports nothing further about its changes.
   * @example
   * ```
   * // called when this session is about to be replaced after a role change
   * this.#reportUnsavedIntents();
   * ```
   */
  #reportUnsavedIntents(): void {
    this.#retired = true;
    const queued = this.#queuedIntentIds();
    const pending = this.#optimistic.pendingIntents();
    for (const id of pending) this.#answerCommit(id, queued.has(id) ? false : null);
    if (pending.some((id) => queued.has(id))) this.opts.onIntentsLost?.(false);
    if (pending.some((id) => !queued.has(id))) this.opts.onIntentsLost?.(true);
  }

  /** Replaces the screen's documents with the server's current state, after a resync whose replay
   * began later than asked. Events that arrive while the snapshot loads are held, then the ones
   * newer than the snapshot are applied in order. Predictions of changes sent on the dropped
   * transport are dropped (the snapshot shows whatever the server kept) and reported through
   * `opts.onIntentsLost(true)`; offline-queued changes are then sent. When the snapshot cannot be
   * loaded nothing is dropped or reported, and the gap mark and the sent-change set stay, so the
   * next completed resync loads again. A new gap that arrives during a load, whether or not that
   * load fails, gets its own pass; a failed load alone does not repeat.
   * @example
   * ```
   * // called from onResyncComplete; not part of the public API
   * void this.#reloadWorldState();
   * ```
   */
  async #reloadWorldState(): Promise<void> {
    if (this.#heldEvents || this.world === null) return;
    try {
      let reloaded = false;
      let failed = false;
      do {
        failed = false;
        this.#replayGap = false;
        this.#heldEvents = [];
        let snapshot: Awaited<ReturnType<typeof getWorldSnapshot>> | undefined;
        try {
          snapshot = await getWorldSnapshot(this.world);
        } catch (e) {
          this.#logger.warn("world snapshot reload failed; keeping the current view", e);
          failed = true;
        }
        const held = this.#heldEvents;
        this.#heldEvents = null;
        if (this.#left || this.#retired) return;
        if (snapshot) {
          this.store.seedDocuments(snapshot.documents);
          this.#optimistic.seedDocuments(snapshot.documents);
          // Events up to the snapshot's seq are already in it; the watermark skips any still in flight.
          this.#ws?.seedWatermark(snapshot.seq);
          reloaded = true;
        }
        for (const { cmd, intentId } of held) {
          if (snapshot && cmd.seq <= snapshot.seq) {
            // Already in the snapshot: only its own intent's prediction is left to drop.
            if (intentId !== null) this.#optimistic.reject(intentId);
            this.#noteCommand(cmd, intentId);
            continue;
          }
          this.#applyCommand(cmd, intentId);
        }
      } while (this.#replayGap);
      // Events were missed and the snapshot is not in hand: the next completed resync must reload.
      if (failed) this.#replayGap = true;
      if (reloaded) {
        // The snapshot is the truth. A prediction not waiting in the offline queue was sent, and its
        // event may have been skipped by the replay gap, so it can never be confirmed.
        const queued = this.#queuedIntentIds();
        let dropped = false;
        for (const id of this.#optimistic.pendingIntents()) {
          if (queued.has(id)) continue;
          this.#optimistic.reject(id);
          this.#awaited.delete(id);
          this.#answerCommit(id, null);
          if (this.#sentWhenDropped.has(id)) dropped = true;
        }
        if (dropped) this.opts.onIntentsLost?.(true);
      }
      if (!failed) this.#sentWhenDropped.clear();
    } finally {
      this.#flushOfflineQueue();
    }
  }

  /** The ids of the edits waiting in `#offlineQueue`; queued moves carry none.
   * @returns The ids as a set.
   * @example
   * ```
   * // internal helper; not part of the public API
   * const queued = this.#queuedIntentIds();
   * ```
   */
  #queuedIntentIds(): Set<string> {
    const ids = new Set<string>();
    for (const q of this.#offlineQueue) if (q.kind === "intent") ids.add(q.intentId);
    return ids;
  }

  /** Marks the session synced (when the socket is open) and sends everything in `#offlineQueue` in
   * the order it was made: each queued edit goes out as an intent frame, each queued token move
   * as a move request. A move's reply time limit starts when it is sent here. `dispatchIntent`
   * sends at once only while the session is synced, so every resync path ends here, in a
   * `finally` where a step before it can throw. Called after a resync
   * completes (authoritative state is current and the optimistic view has rebased),
   * so the already-predicted intents converge as their echoes confirm them.
   * @example
   * ```
   * // called from onResyncComplete; not part of the public API
   * this.#flushOfflineQueue();
   * ```
   */
  #flushOfflineQueue(): void {
    if (this.#retired || !this.#ws?.connected) return;
    this.#synced = true;
    const queued = this.#offlineQueue;
    this.#offlineQueue = [];
    for (const q of queued) {
      if (q.kind === "move") {
        q.run();
        continue;
      }
      // Prediction was applied at dispatch; only transmit, preserving order.
      this.#ws.send({ type: "intent", intent_id: q.intentId, ops: q.ops });
    }
    // The replay is over: an undo whose event it did not bring got no answer.
    for (const putBack of [...this.#putBacks.values()]) {
      if (putBack.dropped) putBack.settle({ ok: false, reason: "lost", detail: null });
    }
    this.#checkSettled();
  }

  /** Subscribe to asset replace/delete notices; returns an unsubscribe.
   * @param cb Called with the changed asset's id and the change kind.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const resolver: AssetResolver;
   * const off = session.onAssetChanged((msg) => resolver.onAssetChanged(msg));
   * off();
   * ```
   */
  onAssetChanged(cb: (msg: AssetChangedNotice) => void): () => void {
    this.#assetListeners.add(cb);
    return () => this.#assetListeners.delete(cb);
  }

  /** Subscribe to relayed location pings (incl. our own echo); returns an unsubscribe.
   * @param cb Called with the scene, coordinates, and originating user of each ping.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function renderPing(scene: string, x: number, y: number, user: string): void;
   * const off = session.onPing(({ scene, x, y, user }) => renderPing(scene, x, y, user));
   * off();
   * ```
   */
  onPing(
    cb: (msg: {
      /** The scene the ping was placed on. */
      scene: string;
      /** Scene-space x coordinate. */
      x: number;
      /** Scene-space y coordinate. */
      y: number;
      /** The user who placed the ping. */
      user: string;
    }) => void,
  ): () => void {
    this.#pingListeners.add(cb);
    return () => this.#pingListeners.delete(cb);
  }

  /** Subscribe to relayed emotes (incl. our own echo); returns an unsubscribe.
   * @param cb Called with the scene, token, originating user, and glyph(s) of each emote.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function renderEmote(token: string, emote: string): void;
   * const off = session.onEmote(({ token, emote }) => renderEmote(token, emote));
   * off();
   * ```
   */
  onEmote(
    cb: (msg: {
      /** The scene the token stands on. */
      scene: string;
      /** The token the emote plays over. */
      token: string;
      /** The user who emoted. */
      user: string;
      /** The emote glyph(s). */
      emote: string;
    }) => void,
  ): () => void {
    this.#emoteListeners.add(cb);
    return () => this.#emoteListeners.delete(cb);
  }

  /** Subscribe to relayed shared rulers; returns an unsubscribe. The server relays every ruler
   * to every connection, so a frame this connection itself sent is dropped here (it draws its
   * own local preview) while the same user's frames from another connection are delivered. Only
   * frames for the scene this client is viewing (`viewedSceneId`) reach the callback, with
   * `points` unclipped.
   * @param cb Called with the measuring user, scene, vertices, active flag, and sending
   * connection's origin token of each update.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function showRuler(user: string, points: [number, number][]): void;
   * const off = session.onRuler(({ from, points, active }) => active && showRuler(from, points));
   * off();
   * ```
   */
  onRuler(cb: (msg: RulerNotice) => void): () => void {
    this.#rulerListeners.add(cb);
    return () => this.#rulerListeners.delete(cb);
  }

  /** Subscribe to region-triggered scrolling-text overlays; returns an unsubscribe. Fired only
   * by the server (a region's own `TriggerEffect::ScrollingText`) — there is no client `send`
   * counterpart, unlike `onEmote`/`sendEmote`.
   * @param cb Called with the token and text of each overlay.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function renderScrollingText(token: string, text: string): void;
   * const off = session.onScrollingText(({ token, text }) => renderScrollingText(token, text));
   * off();
   * ```
   */
  onScrollingText(
    cb: (msg: {
      /** The token the overlay plays over. */
      token: string;
      /** The overlay text. */
      text: string;
    }) => void,
  ): () => void {
    this.#scrollingTextListeners.add(cb);
    return () => this.#scrollingTextListeners.delete(cb);
  }

  /** Subscribe to portal offers the server addressed to this connection; returns an
   * unsubscribe. No scene filter: the server decides who receives an offer, and a token's
   * owner must see it whichever scene they are viewing.
   * @param cb Called with each offer.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * const off = session.onPortalOffer(({ offerId, options }) => console.log(offerId, options.length));
   * off();
   * ```
   */
  onPortalOffer(cb: (msg: PortalOfferNotice) => void): () => void {
    this.#portalOfferListeners.add(cb);
    return () => this.#portalOfferListeners.delete(cb);
  }

  /** Answer a portal offer: pick destination `choice` or decline with `null`. Thin delegate to
   * `WsClient.choosePortal`; rejects immediately when there is no live transport.
   * @param offerId The offer being answered.
   * @param choice The chosen option's `index`, or `null` to decline.
   * @returns Resolves (void) once the answer is accepted; rejects with the server's reason
   * otherwise.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.choosePortal("offer-1", 0);
   * ```
   */
  choosePortal(offerId: string, choice: number | null): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    const ws = this.#ws;
    const token = this.#offerTokens.get(offerId);
    // A declined offer changes nothing.
    if (choice === null || token === undefined) return ws.choosePortal(offerId, choice);
    const id = randomUuid();
    return this.#track(id, { label: "move" }, () => ws.choosePortal(offerId, choice, id));
  }

  /** Ask the server to re-issue the portal offer for `token`. Thin delegate to
   * `WsClient.openPortal`; rejects immediately when there is no live transport.
   * @param token The token standing in a portal-choice region.
   * @returns Resolves (void) once no refusal arrives; rejects with the server's reason otherwise.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.openPortal("token-1");
   * ```
   */
  openPortal(token: string): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.openPortal(token);
  }

  /** Broadcast a transient location ping at scene coords on the currently-viewed scene
   * (`viewedSceneId`: a GM's local roam override, else the followed `activeScene`). No-op when
   * disconnected or no scene exists; the server relays it back to all members (incl. us).
   * @param x Scene-space x coordinate to ping.
   * @param y Scene-space y coordinate to ping.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const cellX: number;
   * declare const cellY: number;
   * session.sendPing(cellX, cellY);
   * ```
   */
  sendPing(x: number, y: number): void {
    const sceneId = this.viewedSceneId;
    if (!sceneId) return;
    this.#ws?.send({ type: "scene_ping", scene: sceneId, x, y });
  }

  /** Broadcast a transient emote over `token` on the currently-viewed scene
   * (`viewedSceneId`, same target `sendPing` uses). No-op when disconnected or no scene
   * exists; the server relays it back to all members (incl. us) after re-authorizing
   * effective ownership, so an over-reaching send drops silently.
   * @param token The token document id to emote over.
   * @param emote The emote glyph(s); the server bounds this to 1..=16 bytes.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const tokenId: string;
   * session.sendEmote(tokenId, "😀");
   * ```
   */
  sendEmote(token: string, emote: string): void {
    const sceneId = this.viewedSceneId;
    if (!sceneId) return;
    this.#ws?.send({ type: "emote", scene: sceneId, token, emote });
  }

  /** Broadcast this user's live ruler on `scene` to the other members. Takes an explicit
   * `scene` (unlike `sendPing`/`sendEmote`'s auto-derived target) so a stop frame reaches the
   * scene the ruler was started on even after the view has moved. No-op when disconnected. The
   * server re-authorizes scene READ and bounds the point count, the coordinates and the send
   * rate. A list over `RULER_LIMITS.maxPoints` vertices, or a non-finite coordinate (JSON
   * carries `NaN` and `Infinity` as `null`, which the server rejects as malformed), is answered
   * with a generic `error` to this connection; a finite coordinate beyond
   * `RULER_LIMITS.maxCoord`, an unreadable scene, an over-budget rate or an over-long `origin`
   * is dropped silently. Every connection in the room receives `points` unclipped.
   * @param scene The scene the ruler is measured on.
   * @param points The route preview's vertices in scene coordinates, start through goal.
   * @param active `false` ends this user's ruler for observers.
   * @example
   * ```
   * declare const session: WorldSession;
   * session.sendRulerUpdate("scene-1", [[0, 0], [70, 70]], true);
   * session.sendRulerUpdate("scene-1", [], false);
   * ```
   */
  sendRulerUpdate(scene: string, points: [number, number][], active: boolean): void {
    this.#ws?.sendRulerUpdate(scene, points, active);
  }

  /** GM-only: purge explored-fog memory for `scene`, optionally narrowed to one `user`
   * and/or one `level`. No-op when disconnected. The server re-authorizes `WorldRole.Gm`
   * and refuses a non-GM sender or a scene outside this world generically, so this is
   * client-advisory only — every connection's next `"vision"` push (this one included)
   * reflects the cleared memory once the server's `explored_fog_reset` broadcast arrives.
   * @param scene The scene whose explored memory is reset.
   * @param opts Optionally narrow the reset to one `user` and/or one `level`.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const sceneId: string;
   * session.resetExploredFog(sceneId);
   * ```
   */
  resetExploredFog(scene: string, opts?: ResetExploredFogOptions): void {
    this.#ws?.resetExploredFog(scene, opts);
  }

  /** Subscribe to relayed VFX one-shots (incl. our own echo); returns an unsubscribe.
   * @param cb Called with each one-shot's scene, position, asset, sending user, and id.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function playVfxLocally(msg: VfxNotice): void;
   * const off = session.onVfx(playVfxLocally);
   * off();
   * ```
   */
  onVfx(cb: (msg: VfxNotice) => void): () => void {
    this.#vfxListeners.add(cb);
    return () => this.#vfxListeners.delete(cb);
  }

  /** Subscribe to relayed "the GM is presenting this note" signals (incl. our own echo);
   * returns an unsubscribe.
   * @param cb Called with each presented note id and the presenting GM.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * const off = session.onPresentNote((m) => console.log(m.noteId));
   * off();
   * ```
   */
  onPresentNote(cb: (msg: PresentNoteNotice) => void): () => void {
    this.#presentNoteListeners.add(cb);
    return () => this.#presentNoteListeners.delete(cb);
  }

  /** GM-only: ask the server to present a shared note to every connected client. Thin
   * delegate to `WsClient.presentNote`; rejects immediately when there is no live transport.
   * @param noteId The `note` document to present.
   * @returns Resolves once accepted; rejects with the server's reason otherwise.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.presentNote("note-1");
   * ```
   */
  presentNote(noteId: string): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.presentNote(noteId);
  }

  /** Broadcast a one-shot VFX playback request. No-op when disconnected. The server
   * re-authorizes scene readability and world role (spectator refused) and drops an
   * over-reaching send silently, so callers may offer this client-advisory only. The request
   * carries an explicit `scene` (unlike `sendPing`/`sendEmote`'s auto-derived target): a
   * caller may legitimately need to name a scene other than its own currently-viewed one (a
   * portal effect plays at both ends of a teleport), so the caller supplies it, matching
   * `pathfind`/`moveRequest`'s explicit-scene convention.
   * @param req The one-shot request.
   * @example
   * ```
   * declare const session: WorldSession;
   * session.playVfx({ scene: "s1", asset: "a1", x: 0, y: 0 });
   * ```
   */
  playVfx(req: VfxPlayRequest): void {
    this.#ws?.playVfx(req);
  }

  /** Request a grid A* path on the server. Thin delegate to `WsClient.pathfind`;
   * rejects immediately when there is no live transport.
   * @param scene The scene to path on.
   * @param start The mover's current position.
   * @param waypoints Ordered points the path must visit, in order.
   * @param footprintRadius Hypothetical mover footprint radius; ignored server-side when
   * `token` is given (the server derives the footprint from the token instead).
   * @param token Optional token id the route is for; when present, overrides `footprintRadius`.
   * @returns The computed path.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const sceneId: string;
   * declare const tokenId: string;
   * // hypothetical preview (no token): footprintRadius is honored
   * const preview = await session.pathfind(sceneId, [0, 0], [[5, 5]], 0.5);
   * // for a real token: the server derives the footprint from it; footprintRadius is ignored
   * const forToken = await session.pathfind(sceneId, [0, 0], [[5, 5]], 0.5, tokenId);
   * ```
   */
  pathfind(
    scene: string,
    start: [number, number],
    waypoints: [number, number][],
    footprintRadius: number,
    token?: string,
  ): Promise<PathResult> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.pathfind(scene, start, waypoints, footprintRadius, token);
  }

  /** Request server-authoritative movement of one or more tokens on `scene`, which the server
   * writes as one change. Resolves once every token has its answer; rejects when every token is
   * refused, or at once when there is no live transport. While the transport is open but still
   * catching up after a reconnect, the request waits and is sent after the saved edits; a close
   * during the wait rejects it. Animation is broadcast-driven via `onMoveStream` for all scene
   * viewers; the resolve value signals success only.
   * @param scene The scene the tokens move on.
   * @param moves The tokens, each once, with the way each is to go.
   * @param gesture Optional identity of the user gesture the request belongs to; echoed on each
   * published outcome so the single consumer raises one notice for it.
   * @returns The streams of the tokens that moved and the refused tokens (see `onMoveOutcome` for
   * a derived executed/truncated/rejected signal per token).
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const sceneId: string;
   * declare const tokenId: string;
   * const reply = await session.moveRequest(sceneId, [{ tokenId, path: [[1, 1], [2, 2]] }]);
   * ```
   */
  moveRequest(scene: string, moves: TokenPath[], gesture?: object): Promise<MoveReply> {
    const publish = (tokenId: string, outcome: "executed" | "truncated" | "rejected", reason?: unknown) => {
      const paused = reason instanceof SessionPausedError;
      for (const cb of this.#moveOutcomeListeners) cb({ tokenId, gesture, outcome, ...(paused ? { paused } : {}) });
    };
    if (!this.#ws) {
      for (const { tokenId } of moves) publish(tokenId, "rejected");
      return Promise.reject(new NotConnectedError());
    }
    const ws = this.#ws;
    const id = randomUuid();
    // While the transport is open but not synced, queued edits are still unsent: the move waits
    // for them. Its reply time limit starts when it is sent, not while it waits.
    const p: Promise<MoveReply> = this.#track(id, { label: "move" }, () =>
      ws.connected && !this.#synced
        ? new Promise<MoveReply>((resolve, reject) => {
            this.#offlineQueue.push({
              kind: "move",
              run: () => ws.moveRequest(scene, moves, {}, id).then(resolve, reject),
              refuse: reject,
            });
          })
        : ws.moveRequest(scene, moves, {}, id),
    );
    // An observability signal derived from THIS SAME promise without altering its
    // resolution for the caller. Derived from geometry, NOT from the frame's `truncated`
    // flag, because the two answer different questions: `stream.stop` is the mover's own
    // exact, unclipped resting position, compared against the requested goal.
    // "executed" = stop reached the requested goal POSITION. Note this is reached-goal, not
    // "not truncated": a region ARREST landing exactly on the final cell also sets the
    // server's `MoveOutcome.truncated = true` while `stop` still equals the goal (`execute_move`:
    // arrest stops AT cell entry, so `stop_index == path.len()-1` on a final-step arrest) — the
    // token DID reach the goal, only further movement from there is barred, so this reads
    // "executed" by design (see the dedicated regression test below for this exact case).
    // A consumer wanting "was the traversal cut short", arrest-at-goal INCLUDED, must read
    // `MoveStream.truncated` instead — the authoritative flag, which no geometry can
    // reconstruct. It is `null` for a clipped observer and populated only for the mover/GM.
    // "truncated" = stop landed SHORT of the goal — a wall/mask/impassable-region gate cut the
    // move off before it arrived.
    // "rejected" covers every way a token can end up with no MoveStream: the server refusing it,
    // the 10s correlated-request timeout, or a transport disconnect. Fail-safe by construction:
    // a legal move whose confirmation is merely lost/delayed surfaces as "rejected", never
    // as a false "executed".
    p.then(
      ({ streams, refused }) => {
        // A request that moved nothing stores nothing.
        if (streams.every((s) => s.durationMs === 0)) this.#awaited.delete(id);
        for (const stream of streams) {
          const goal = moves.find((m) => m.tokenId === stream.tokenId)?.path.at(-1) ?? null;
          const executed = goal !== null && stream.stop[0] === goal[0] && stream.stop[1] === goal[1];
          publish(stream.tokenId, executed ? "executed" : "truncated");
        }
        for (const tokenId of refused?.tokens ?? []) publish(tokenId, "rejected", refused?.error);
      },
      (reason: unknown) => {
        for (const { tokenId } of moves) publish(tokenId, "rejected", reason);
      },
    );
    return p;
  }

  /** Subscribe to THIS client's own `moveRequest` outcomes (executed/truncated/rejected) —
   * a read-only observability signal, not a broadcast of every scene viewer's moves (that's
   * `onMoveStream`, consumed internally for animation). The `Stage` module is the single
   * consumer that raises the player-visible notice from a `rejected` outcome. Returns an
   * unsubscribe.
   * @param cb Called with the moved token and its derived outcome.
   * @returns A function that removes this listener.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function log(tokenId: string, outcome: "executed" | "truncated" | "rejected"): void;
   * const off = session.onMoveOutcome(({ tokenId, outcome }) => log(tokenId, outcome));
   * off();
   * ```
   */
  onMoveOutcome(
    cb: (msg: {
      /** The token that moved. */
      tokenId: string;
      /** The `gesture` the request was issued with, when it had one. */
      gesture?: object;
      /** The derived outcome — see `moveRequest`'s doc for how `executed`/
       * `truncated` are derived and how they differ from `MoveStream.truncated`. */
      outcome: "executed" | "truncated" | "rejected";
      /** `true` on a `rejected` outcome the whole-session pause caused. */
      paused?: boolean;
    }) => void,
  ): () => void {
    this.#moveOutcomeListeners.add(cb);
    return () => this.#moveOutcomeListeners.delete(cb);
  }

  /** Send a chat message. Resolves/rejects with the correlated outcome; rejects
   * immediately when there is no live transport (the caller surfaces it).
   * @param opts The message to send; see {@link ChatSendOptions}.
   * @returns Resolves when `CHAT_ERROR_WINDOW_MS` elapses with no correlated `chat_error` —
   * success is ASSUMED from silence, not acknowledged: the server sends no ack frame and the
   * broadcast Event carries no correlation back to this promise. Rejects with the server's
   * player-presentable reason on a correlated `chat_error`, or on disconnect (the op's fate is
   * unknown, so it rejects rather than resolving silently).
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.sendChatMessage({ channel: "main", content: "Hello!" });
   * ```
   */
  sendChatMessage(opts: ChatSendOptions): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.sendChatMessage(opts);
  }

  /** Edit an existing chat message. Resolves/rejects with the correlated outcome.
   * @param messageId The message to edit.
   * @param content The new raw (unsanitized) message text.
   * @returns Same silence-based resolution as `sendChatMessage` — resolves when the error window
   * elapses with no correlated `chat_error`, rejects on one or on disconnect.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const messageId: string;
   * await session.editChatMessage(messageId, "Updated text");
   * ```
   */
  editChatMessage(messageId: string, content: string): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.editChatMessage(messageId, content);
  }

  /** Delete an existing chat message. Resolves/rejects with the correlated outcome.
   * @param messageId The message to delete.
   * @returns Same silence-based resolution as `sendChatMessage` — resolves when the error window
   * elapses with no correlated `chat_error`, rejects on one or on disconnect.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const messageId: string;
   * await session.deleteChatMessage(messageId);
   * ```
   */
  deleteChatMessage(messageId: string): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.deleteChatMessage(messageId);
  }

  /** Request a door toggle on the named wall. Thin delegate to `WsClient.toggleDoor`; rejects
   * immediately when there is no live transport. Resolution is silence-based like the chat
   * ops (the server confirms via the broadcast Event echo of the wall's update; only a
   * rejection replies, as a correlated `door_toggle_error`).
   * @param sceneId The scene the wall is on (checked server-side against the wall's own
   * parent, never trusted to select).
   * @param wallId The wall whose door state flips.
   * @param to The target state (`closed`/`open`; `locked` is GM-only).
   * @returns Resolves (void) once the toggle is accepted; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.toggleDoor("s1", "wall-1", "open");
   * ```
   */
  toggleDoor(sceneId: string, wallId: string, to: DoorState): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    const ws = this.#ws;
    const id = randomUuid();
    const awaited = { label: this.#requestLabel("changed", [wallId]) };
    return this.#track(id, awaited, () => ws.toggleDoor(sceneId, wallId, to, id));
  }

  /** Request a module-placed effect over an area. Thin delegate to `WsClient.placeEffect`;
   * rejects immediately when there is no live transport. Resolution is silence-based like
   * `toggleDoor`: the broadcast Event of the region create confirms success and only a
   * rejection replies (`place_effect_error`).
   * @param module The installed module's folder id that declares the placement.
   * @param placement The placement declaration id within that module.
   * @param sceneId The scene the region is created on.
   * @param shape The area the player chose, scene units.
   * @param caster The caster token id, required when the declaration's `who` is `caster_owner`.
   * @returns Resolves (void) once the placement is accepted; rejects with the server's
   * player-presentable reason otherwise.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.placeEffect("spells", "fireball", "s1", { kind: "circle", points: [0, 0, 3] }, "tok-1");
   * ```
   */
  placeEffect(module: string, placement: string, sceneId: string, shape: RegionShape, caster?: string): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    const ws = this.#ws;
    const id = randomUuid();
    const label: UndoLabel = { verb: "added", docType: "region", name: null, count: 1 };
    return this.#track(id, { label }, () => ws.placeEffect(module, placement, sceneId, shape, caster, id));
  }

  /** GM-only roll correction. Resolves/rejects with the correlated outcome.
   * @param messageId The message carrying the targeted roll.
   * @param rollId The targeted roll's stable id.
   * @param ops The targeted mutation(s) to apply.
   * @returns Same silence-based resolution as `sendChatMessage` -- resolves when the error window
   * elapses with no correlated `chat_error`, rejects on one or on disconnect.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.recalcRoll("msg-1", "roll-1", [{ kind: "remove_dice", ids: [2] }]);
   * ```
   */
  recalcRoll(messageId: string, rollId: string, ops: WireRecalcOp[]): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.recalcRoll(messageId, rollId, ops);
  }

  /** GM-only reveal or conceal of a stored message. Resolves/rejects with the correlated outcome.
   * @param messageId The message whose audience changes.
   * @param audience The replacement readership.
   * @returns Same silence-based resolution as `sendChatMessage` -- resolves when the error window
   * elapses with no correlated `chat_error`, rejects on one or on disconnect.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.reviseAudience("msg-1", { kind: "gm_only" });
   * ```
   */
  reviseAudience(messageId: string, audience: WireAudience): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.reviseAudience(messageId, audience);
  }

  /** Send a merge intent (`merge_pull`/`merge_push`/`merge_revert`). Thin delegate to
   * `WsClient.merge`; rejects immediately when there is no live transport.
   * @param msg The merge frame to send, already carrying its own `request_id`.
   * @param opts Request options; `timeoutMs` bounds the wait for the correlated reply (the
   * caller sizes it to the request — a push reads every instance before replying).
   * @returns The correlated `WireMergeOutcome`; rejects with a `MergeIntentError` on a
   * correlated `merge_error`, or a plain `Error` on timeout/disconnect.
   *
   * What a pull, a revert or a push writes is one item of the undo history; a push's holds every
   * instance it wrote.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare const childId: string;
   * await session.mergeIntent({ type: "merge_revert", request_id: randomUuid(), child_id: childId });
   * ```
   */
  mergeIntent(
    msg: Extract<
      ClientMsg,
      {
        /** Merge frame discriminant literal (`merge_pull`/`merge_push`/`merge_revert`). */
        type: "merge_pull" | "merge_push" | "merge_revert";
      }
    >,
    opts: WsTimeoutOptions = {},
  ): Promise<WireMergeOutcome> {
    const ws = this.#ws;
    if (!ws) return Promise.reject(new NotConnectedError());
    const label = msg.type === "merge_push" ? "push" : this.#requestLabel("changed", [msg.child_id]);
    return this.#track(msg.request_id, { label }, () => ws.merge(msg, opts));
  }

  /** Draw one or more rows from a `table` document, posted as one chat message.
   * @param opts Draw options.
   * @returns Same silence-based resolution as `sendChatMessage`.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.drawTable({ tableId: "t1", channel: "general" });
   * ```
   */
  drawTable(opts: DrawTableOptions): Promise<void> {
    if (!this.#ws) return Promise.reject(new NotConnectedError());
    return this.#ws.drawTable(opts);
  }

  /** Subscribe to a SceneDerived channel. Returns a synchronous handle; the
   * underlying WS subscription is (re)established on every Welcome so derived state
   * survives a reconnect.
   * @param channel The SceneDerived channel name (e.g. a vision/lighting derivation).
   * @param onUpdate Called with each new frame on that channel.
   * @param opts Subscription options; see {@link SubscribeSceneOpts}.
   * @returns A synchronous handle; call `unsubscribe()` on it to stop receiving frames.
   * @example
   * ```
   * declare const session: WorldSession;
   * declare function render(payload: unknown): void;
   * const sub = session.subscribeScene("vision", (frame) => render(frame.payload));
   * sub.unsubscribe();
   * ```
   */
  subscribeScene(
    channel: string,
    onUpdate: (f: SceneFrame) => void,
    opts: SubscribeSceneOpts = {},
  ): SceneSubscription {
    const id = randomUuid();
    const rec = { channel, onUpdate, asUser: opts.asUser, level: opts.level, handle: null as SceneSubscription | null, gen: 0 };
    this.#sceneSubs.set(id, rec);
    this.#establishScene(id, rec);
    return {
      unsubscribe: () => {
        this.#sceneSubs.delete(id);
        rec.gen++; // invalidate any in-flight establish for this record
        rec.handle?.unsubscribe();
        rec.handle = null;
      },
    };
  }

  /** Establish (or re-establish) the live WS subscription for one `subscribeScene` record.
   * Called on first subscribe and again on every (re)connect Welcome. Generation-guarded:
   * a superseded attempt (unsubscribed, or a newer establish for the same record) self-disposes
   * its resolved handle instead of leaking a duplicate server subscription.
   * @param id The record's key in `#sceneSubs`.
   * @param rec The subscription record to (re)establish; see `SceneSubRecord`'s own field docs.
   * @example
   * ```
   * declare const id: string;
   * declare const rec: SceneSubRecord;
   * // called from subscribeScene and from #onWelcome; not part of the public API
   * this.#establishScene(id, rec);
   * ```
   */
  #establishScene(id: string, rec: SceneSubRecord): void {
    const ws = this.#ws;
    if (!ws) return;
    const gen = ++rec.gen; // this attempt's generation
    void ws
      .subscribeScene(rec.channel, rec.onUpdate, { asUser: rec.asUser, level: rec.level })
      .then((h) => {
        // Keep the handle only if this record is still active AND this is still the
        // latest establish attempt; a superseded attempt (re-establish on a new
        // Welcome, or an unsubscribe) self-disposes so no duplicate sub leaks.
        if (this.#sceneSubs.get(id) === rec && rec.gen === gen) rec.handle = h;
        else h.unsubscribe();
      })
      .catch(() => {
        // Dropped (e.g. disconnect during connect); re-established on the next Welcome.
      });
  }

  /** Open the WS connection to `worldId` and wire the broadcast-driven move/ping animation
   * listeners. Resolves once the connect ATTEMPT settles — `WsClient.open` catches a failed
   * `connect` and schedules a reconnect rather than rejecting, so resolution does NOT imply
   * the transport is up. It certainly does not imply the world is usable: the server's
   * Welcome, module activation, member fetch, and external-module loading all happen
   * asynchronously afterward inside `#onWelcome` and are NOT awaited by this call.
   *
   * Before opening the socket, fetches a current-state snapshot (`getWorldSnapshot`) and seeds
   * both `store` and `documents` from it, then pre-seeds the `WsClient`'s sequence watermark
   * (`WsClient.seedWatermark`) so a genuine cold start bootstraps from current state instead of
   * replaying the world's full history — the first `Welcome`'s existing gap-check only resyncs
   * whatever committed after the snapshot was read. A snapshot-fetch failure degrades
   * gracefully: it is logged and `enter` falls through to today's full-replay behavior (the
   * watermark stays unseeded, so the Welcome-triggered resync catches up from scratch), mirroring
   * `#reconcileModules`'s own "a broken pipeline must never brick a world" pattern.
   * @param worldId The world to connect to.
   * @example
   * ```
   * declare const selfId: string;
   * declare const connect: Connect;
   * declare const layoutModule: Module;
   * declare const worldId: string;
   * const session = new WorldSession({ selfId, connect, modules: [layoutModule] });
   * await session.enter(worldId);
   * ```
   */
  async enter(worldId: string): Promise<void> {
    if (this.#left) {
      this.#logger.warn("enter ignored: this session has been left; construct a new WorldSession");
      return;
    }
    this.world = worldId;
    this.worldName = worldId;
    this.state = "connecting";
    let snapshot: Awaited<ReturnType<typeof getWorldSnapshot>> | undefined;
    try {
      snapshot = await getWorldSnapshot(worldId);
    } catch (e) {
      this.#logger.warn("world snapshot bootstrap failed; falling back to full replay", e);
    }
    // `leave()` ran during the snapshot fetch: build no socket or subscription and seed no store.
    if (this.#left) return;
    let snapshotSeq: number | null = null;
    if (snapshot) {
      try {
        this.store.seedDocuments(snapshot.documents);
        this.#optimistic.seedDocuments(snapshot.documents);
        snapshotSeq = snapshot.seq;
      } catch (e) {
        this.#logger.warn("world snapshot bootstrap failed; falling back to full replay", e);
      }
    }
    this.#ws = new WsClient({
      world: worldId,
      connect: this.opts.connect,
      handlers: {
        // Feed both mirrors: the authoritative DocumentStore (exposed via
        // AppContext for document-reading panels) and the optimistic client
        // (base + pending view, given to modules as ctx.client).
        onCommand: (cmd, intentId) => {
          if (this.#heldEvents) this.#heldEvents.push({ cmd, intentId });
          else this.#applyCommand(cmd, intentId);
        },
        onReplayGap: () => {
          this.#replayGap = true;
        },
        onReject: (id, reason, detail) => {
          this.#optimistic.reject(id);
          this.#awaited.delete(id);
          this.#answerCommit(id, false);
          this.#checkSettled();
          this.opts.onReject?.(reason, detail);
        },
        onWelcome: (w) => {
          // The server keeps a tab's list only as long as its connection, so every Welcome
          // sends it.
          this.#registerTab();
          this.opts.onWelcome?.();
          void this.#onWelcome(w);
        },
        // After resync, authoritative state is current and the optimistic view has
        // rebased; replay any intents queued while offline so they converge.
        onResyncComplete: () => {
          // A replay gap (or a reload still in flight) means current state is reloaded instead;
          // that pass decides what happened to the changes sent on the dropped transport.
          if (this.#replayGap || this.#heldEvents) {
            void this.#reloadWorldState();
            return;
          }
          try {
            this.#undoLostIntents();
          } finally {
            this.#flushOfflineQueue();
          }
        },
        // A change sent on the closed transport may never have reached the server. The ids
        // are collected here, not at Welcome: a change sent between socket open and Welcome
        // is on the new transport and still alive. Intents queued offline are not yet sent.
        onDisconnected: () => {
          this.#synced = false;
          // A queued move is refused, never kept for later; queued edits stay.
          for (const q of this.#offlineQueue) if (q.kind === "move") q.refuse(new NotConnectedError());
          this.#offlineQueue = this.#offlineQueue.filter((q) => q.kind === "intent");
          const queued = this.#queuedIntentIds();
          for (const id of this.#optimistic.pendingIntents()) {
            if (!queued.has(id)) this.#sentWhenDropped.add(id);
          }
          this.#checkSettled();
        },
        onError: (e) => this.#logger.error("world session ws error", e),
        onEvicted: (reason) => {
          if (reason === "role_changed") this.#reportUnsavedIntents();
          this.opts.onEvicted?.(reason);
        },
        onJoinRefused: (code) => this.opts.onJoinRefused?.(code),
        onAssetChanged: (msg) => {
          // A replaced, reconverted or newly measured sound has a new loudness correction.
          this.#assetMeta.invalidate(msg.uuid);
          this.#audioEngine.forgetLoudness(msg.uuid);
          // A stored correction changes nothing else a client shows, so listings and the stage
          // are not told.
          if (msg.op === "measured") return;
          // Bump the resolver first so a notified panel re-resolves the new URL.
          this.assets.onAssetChanged(msg);
          for (const cb of this.#assetListeners) cb(msg);
        },
        onScenePing: (msg) => {
          // Cross-scene guard: a scene_ping broadcasts room-wide and must render only for
          // recipients currently viewing that scene (a GM roaming scene B must not surface a
          // ping for scene A superimposed on B's grid, and vice versa). Mirrors the onMoveStream
          // scene filter above.
          if (msg.scene !== this.viewedSceneId) return;
          for (const cb of this.#pingListeners) cb(msg);
        },
        onEmote: (msg) => {
          // Cross-scene guard, same shape as the onScenePing filter above: an emote
          // broadcasts room-wide and must render only for recipients currently viewing
          // that scene.
          if (msg.scene !== this.viewedSceneId) return;
          for (const cb of this.#emoteListeners) cb(msg);
        },
        onPortalOffer: (msg) => {
          this.#offerTokens.set(msg.offerId, msg.token);
          for (const cb of this.#portalOfferListeners) cb(msg);
        },
        onScrollingText: (msg) => {
          // Cross-scene guard, same shape as the onScenePing/onEmote filters above: a
          // scrolling-text overlay broadcasts room-wide (or GM-only) and must render only for
          // recipients currently viewing that scene.
          if (msg.scene !== this.viewedSceneId) return;
          for (const cb of this.#scrollingTextListeners) cb(msg);
        },
        onRuler: (msg) => {
          // Cross-scene guard, same shape as the onScenePing/onEmote filters above: a ruler
          // broadcasts room-wide and must render only for recipients currently viewing that
          // scene (a GM roaming scene B must not surface scene A's ruler on B's grid).
          if (msg.scene !== this.viewedSceneId) return;
          // The drop keys on the origin token, not on `msg.from`: the originating connection
          // draws its own local preview, while another connection of the same user has none and
          // must render the relayed ruler.
          if (msg.origin === this.#ws?.rulerOrigin) return;
          for (const cb of this.#rulerListeners) cb(msg);
        },
        // Every connection, the saving GM's own included, re-runs the same reconcile the save
        // path calls directly; `reconcileInstalledModules`'s diff against the loaded set makes
        // the repeat a no-op.
        onModulesChanged: () => {
          void this.reconcileInstalledModules();
        },
        onPresence: (user, online) => this.presence.set(user, online),
        onAgentPresence: (user, connected) => {
          if (connected) this.agents.add(user);
          else this.agents.delete(user);
        },
        // The frame carries the roster's own projection, so it lands in `members` and
        // `memberProfiles` exactly as a roster read does: a member with nothing set has no
        // profile entry. A member seated mid-session is new to `members`; its presence is
        // offline until its own `presence` frame says otherwise, and an existing entry is kept.
        // The version query busts the image cache, as the avatar URL is the same after a
        // replacement.
        onMemberProfile: (p) => {
          this.members.set(p.user, p.username);
          if (!this.presence.has(p.user)) this.presence.set(p.user, false);
          const avatar = avatarUrl(this.world ?? "", p.user, p.hasAvatar, ++this.#profileVersion);
          if (p.colour || p.pronouns || avatar) {
            this.memberProfiles.set(p.user, { colour: p.colour, pronouns: p.pronouns, avatar });
          } else {
            this.memberProfiles.delete(p.user);
          }
        },
        onExploredFogReset: (msg) => {
          // The broadcast reaches every connection; only a player whose own memory was cleared
          // (the reset names no user, or names this user) and who can read the scene is told.
          if (this.role !== "player") return;
          if (msg.user !== null && msg.user !== this.opts.selfId) return;
          if (!this.#optimistic.query("scene").some((s) => s.id === msg.scene)) return;
          this.opts.onExploredFogReset?.();
        },
        onAudioError: (reason) => this.opts.onAudioError?.(reason),
        onConnectFailure: (n) => this.opts.onConnectFailure?.(n),
        onVfx: (msg) => {
          // Cross-scene guard, same shape as the onScenePing/onEmote filters above: a vfx
          // one-shot broadcasts room-wide and must render only for recipients currently
          // viewing that scene.
          if (msg.scene !== this.viewedSceneId) return;
          for (const cb of this.#vfxListeners) cb(msg);
        },
        onPresentNote: (msg) => {
          for (const cb of this.#presentNoteListeners) cb(msg);
        },
        onTabCall: ({ callId, tool, input }) => {
          // Answered on the connection that asked: the server has given up on a call once its
          // connection closed.
          const asked = this.#ws;
          void this.tabTools.call(tool, input).then((result) => asked?.answerTabCall(callId, result));
        },
      },
    });
    // Pre-seed the watermark BEFORE start()/open() sends the first Hello — a call after open()
    // would move it backward instead (see WsClient.seedWatermark's own doc).
    if (snapshotSeq !== null) this.#ws.seedWatermark(snapshotSeq);
    // Broadcast-driven animation: drive all scene viewers (mover + observers) from the
    // MoveStream frame. serverNow() aligns startServerMs to local time for catch-up.
    // Coupling: sceneInteraction.animateSamples no-ops until Stage attaches the engine.
    const ws = this.#ws;
    // Unsub return discarded: the listener's lifetime equals this WsClient instance
    // (a fresh WsClient is created per enter() and discarded on leave()).
    this.#ws.onMoveStream((stream) => {
      // Cross-scene guard: a MoveStream broadcasts room-wide and is animated only if it targets the
      // scene THIS client is viewing (a GM roaming scene B must not animate scene A's move, and must
      // animate B's). `viewedSceneId` is the GM's local view when roaming, else the followed
      // `activeScene`. Fail-closed: a stream for any other scene is dropped (latent cross-scene
      // fog/animation leak, mirrors `RenderEngine.toVisibility`'s scene filter).
      if (stream.scene !== this.viewedSceneId) return;
      this.sceneInteraction.animateSamples(
        stream.tokenId,
        stream.samples,
        stream.durationMs,
        stream.startServerMs,
        () => ws.serverNow(),
        stream.moverVision,
        stream.moverLight,
      );
    });
    // Session-owned, not engine-owned: the resolved footprints feed the canvas, the hit-test and
    // the place tool, so they belong beside the document view every one of
    // those reads rather than inside the render engine one of them happens to live in. The first
    // attempt runs before the socket is up and is dropped; `#onWelcome` re-establishes it.
    this.#footprintsSub = this.subscribeScene("footprints", (f) => {
      this.#footprints = parseFootprints(f.payload);
    });
    // Same lifecycle as `#footprintsSub`: the per-recipient redacted nameplates and bars.
    this.#barsSub = this.subscribeScene("bars", (f) => {
      this.#bars = parseBars(f.payload);
    });
    // Same lifecycle as `#footprintsSub`: server-resolved per-recipient combat numbers, never
    // client-derived.
    this.#combatSub = this.subscribeScene("combat", (f) => {
      this.#combat.setResolved(parseCombats(f.payload, this.#logger));
    });
    // Same lifecycle as `#combatSub`: server-resolved spatial audio, never client-derived
    // geometry — `AudioEngine.applyAudibility` performs no falloff/occlusion math of its own.
    this.#audibilitySub = this.subscribeScene("audibility", (f) => {
      this.#audibilityPayload = parseAudibility(f.payload);
      this.#audioEngine.applyAudibility(sceneAudibility(this.#audibilityPayload, this.viewedSceneId));
    });
    // The audio-state singleton drives the device mixer: every authoritative change (this
    // world's own transport echoes included) reconciles the live TrackPlayer set. Plain
    // store-level subscription (this class is not a Svelte component), applied once
    // immediately for the state already in the snapshot.
    this.#audioUnsub = this.documents.subscribe(() => {
      const doc = this.documents.query(AUDIO_STATE_DOC_TYPE)[0];
      if (doc?.engine) {
        this.#audioEngine.applyState(doc.engine as AudioStateEngine);
        this.#preloadNextTracks(doc.engine as AudioStateEngine);
      }
    });
    {
      const doc = this.documents.query(AUDIO_STATE_DOC_TYPE)[0];
      if (doc?.engine) {
        this.#audioEngine.applyState(doc.engine as AudioStateEngine);
        this.#preloadNextTracks(doc.engine as AudioStateEngine);
      }
    }
    if (document.hasFocus()) this.#frontAt = performance.now();
    const front = (): void => {
      this.#frontAt = performance.now();
      this.#ws?.focusTab();
    };
    // The tab was in front until this moment.
    const left = (): void => {
      this.#frontAt = performance.now();
    };
    const shown = (): void => {
      if (document.visibilityState === "visible") front();
    };
    window.addEventListener("focus", front);
    window.addEventListener("blur", left);
    document.addEventListener("visibilitychange", shown);
    this.#tabFocusUnsub = () => {
      window.removeEventListener("focus", front);
      window.removeEventListener("blur", left);
      document.removeEventListener("visibilitychange", shown);
    };
    await this.#ws.start();
    // `leave()` ran during `start()` and already stopped the client; it owns the final state.
    if (this.#left) return;
    this.state = "open";
  }

  /** Preloads each currently-playing streaming entry's resolvable next track
   * (`resolveNextTrackAsset`), so a sequential advance has no audible gap. Looks up
   * each entry's source playlist document locally (no network round trip) — an entry with no
   * playlist, or whose playlist has since been deleted, is skipped. `AudioEngine.preload` is
   * itself bounded to one in-flight preload, so only the LAST entry processed here actually
   * stays preloaded when several tracks play across different channels simultaneously; this is
   * an accepted narrowing (typical worlds run one music track at a time) rather than a queue.
   * @param engineState The world's current `AudioStateEngine`.
   * @example
   * ```
   * // private helper; exercised through `worldSession.test.ts`'s preload cases
   * ```
   */
  #preloadNextTracks(engineState: AudioStateEngine): void {
    for (const entry of engineState.playing) {
      if (!entry.playlist) continue;
      const doc = this.documents.query(PLAYLIST_DOC_TYPE).find((d) => d.id === entry.playlist);
      if (!doc?.engine) continue;
      const next = resolveNextTrackAsset(doc.engine as PlaylistEngine, entry.trackIndex);
      if (next) this.#audioEngine.preload(next);
    }
  }

  /** Handle a `welcome` frame (first connect or a reconnect): sets `role`/`#worldGrants`/
   * `#requirements`, activates modules exactly once per session (see `#modulesAdded`/
   * `#activated`), loads external modules, fetches member usernames, reconciles contract
   * topology, re-establishes scene subscriptions, and (GM only) seeds the world's first scene.
   * Config singletons (`system-defaults` included) are server-seeded at world creation and
   * world join — this handler writes none of them. The member fetch has its own inner
   * try/catch: a failure there is logged as a
   * warning and does not block the remaining steps. Module activation's inner catch instead
   * reverts `#activated` (so the next Welcome retries it) and logs at the point of failure —
   * it does not rethrow, so every later step in this call (member fetch, `reconcileTopology`,
   * scene resubscription, the GM first-scene seed) still runs even
   * when activation fails; the whole method is also wrapped in one outer try/catch that logs
   * and swallows any other failure, so this promise never rejects.
   * @param w The Welcome frame.
   * @example
   * ```
   * declare const w: WireWelcome;
   * // wired as handlers.onWelcome in enter(); not part of the public API
   * void this.#onWelcome(w);
   * ```
   */
  async #onWelcome(w: WireWelcome): Promise<void> {
    try {
      // A Welcome that seats this session with another role than it held (the role changed while
      // the connection was down, or the `evicted` frame never arrived) is a role change: the
      // screens, the modules and the documents this role may see belong to a new session.
      if (this.#retired) return;
      if (this.role !== null && this.role !== w.user_role) {
        this.#reportUnsavedIntents();
        this.opts.onEvicted?.("role_changed");
        return;
      }
      this.role = w.user_role;
      this.#worldGrants = w.world_default_grants;
      this.#requirements = w.capability_requirements;
      this.#roleCaps = w.role_capabilities;
      this.#serverVersion = w.server_version;
      this.#keepsDeletedFiles = w.keeps_deleted_files;
      // Replace the presence map with this Welcome's snapshot, synchronously and before any
      // await: a `presence` transition frame arrives after this Welcome in socket order, so it
      // applies on top of the snapshot, and a reconnect drops entries the old connection left.
      this.presence.clear();
      for (const user of w.online_users) this.presence.set(user, true);
      this.agents.clear();
      for (const user of w.agent_users) this.agents.add(user);
      // Snapshot BEFORE any await below: a scene subscription added while this
      // Welcome's async chain is still in flight (module activation / external-module
      // load / member fetch) already self-establishes via `subscribeScene`'s own
      // `#establishScene` call — reconciling it again here too would double-send
      // `scene_subscribe` for the very sub this Welcome never actually dropped.
      const subsAtWelcome = [...this.#sceneSubs];
      // Activate modules BEFORE any await below (the member fetch) so the
      // layout module contributes Layout into the `root` surface the host renders
      // — the table chrome paints immediately on mount, never a blank frame during
      // the member-fetch round-trip. `#modulesAdded` and `#activated` are both set
      // synchronously BEFORE the `activate()` await: Welcome frames delivered back
      // to back in the same tick (e.g. a `Connect` that replays a burst on
      // reconnect) invoke `#onWelcome` re-entrantly while the first call is still
      // suspended at that await, and only a synchronous guard closes that window —
      // setting `#activated` in a `.then()`/after-await would let the second
      // in-flight call see it still `false` and double-activate every module. A
      // GENUINELY failed activation (thrown, e.g. a contract cycle) reverts
      // `#activated` to `false` in the catch below so a later, sequential Welcome
      // retries it — it is not cached for the session's life.
      if (!this.#activated) {
        if (!this.#modulesAdded) {
          this.#modulesAdded = true;
          for (const m of this.opts.modules) this.#modules.add(m);
        }
        this.#activated = true;
        try {
          // Queued before any `await`, so a `modules_changed` that arrives during the first load
          // waits its turn behind it.
          await this.#queueModuleChange(async () => {
            this.#reportModuleStatus((await this.#modules.activate()).outcomes, [], []);
            await this.#reconcileModules();
          });
        } catch (e) {
          this.#activated = false;
          this.#logger.error(
            "module activation failed; Surfaces degrade until a later Welcome retries",
            e,
          );
        }
      }
      // The world name read is started without being awaited, so a slow world list never
      // delays the member fetch, topology reconcile or scene re-subscribe below. A failed
      // read keeps the id as the name; a read that lands after `leave()` is dropped.
      void listWorlds()
        .then((worlds) => {
          const entry = worlds.find((x) => x.id === w.world);
          if (entry && !this.#left) this.worldName = entry.name;
        })
        .catch((e: unknown) => {
          this.#logger.warn("world name fetch failed", e);
        });
      // Fetch member usernames: every role needs these to resolve chat author
      // names and whisper recipient labels; the GM additionally uses them for
      // see-as labels. Best-effort: a failure leaves those UIs on short-id
      // fallback. The members SvelteMap is mutated in place, so consumers
      // (already rendered after activation) populate reactively when this
      // resolves.
      try {
        const list = await listWorldMembers(w.world);
        // Mutate in place (not reassign) so the AppContext-captured reference
        // stays valid; reconnect re-populates the same Map.
        this.members.clear();
        this.memberProfiles.clear();
        for (const m of list) {
          this.members.set(m.user, m.username);
          const avatar = avatarUrl(w.world, m.user, m.has_avatar);
          if (m.colour || m.pronouns || avatar) {
            this.memberProfiles.set(m.user, {
              colour: m.colour ?? null,
              pronouns: m.pronouns ?? null,
              avatar,
            });
          }
          // The snapshot is complete, so a member it did not list is offline. A `presence`
          // frame that landed during the roster await already has an entry and is kept.
          if (!this.presence.has(m.user)) this.presence.set(m.user, false);
        }
      } catch (e) {
        this.#logger.warn("member list fetch failed", e);
      }
      reconcileTopology(this.#modules.declarations(), w.contract_declarations, this.#logger);
      // Scene subscriptions are dropped by the WS on disconnect; re-establish each
      // on every (re)connect so derived state (vision) survives a reconnect. No-op
      // on the first Welcome (none registered until the render engine subscribes).
      // Iterates the PRE-await snapshot (`subsAtWelcome`), not the live map, so a sub
      // added mid-flight (see snapshot comment above) is left to its own establish.
      for (const [id, rec] of subsAtWelcome) {
        // Liveness check: `subsAtWelcome` holds `[id, rec]` by reference, so a caller
        // that unsubscribes during this Welcome's (now-widened) await window has
        // already removed `id` from the live `#sceneSubs` map. Skip a torn-down entry
        // instead of resurrecting it with a spurious `scene_subscribe`.
        if (this.#sceneSubs.get(id) !== rec) continue;
        // Tear down a live handle from a prior connect before re-subscribing; the
        // gen bump inside #establishScene invalidates any still-in-flight attempt,
        // so a flapping reconnect can't leak a duplicate server subscription.
        rec.handle?.unsubscribe();
        rec.handle = null;
        this.#establishScene(id, rec);
      }
      // Ensure an active scene exists so the place tool has a parent to
      // attach tokens to. GM-only (players can't author the world's first scene);
      // guard on the optimistic view (includes the pending create) so a reconnect
      // Welcome — or a scene from another GM — does not double-create. The rare
      // multi-GM simultaneous-first-entry double-create is accepted.
      if (this.role === "gm" && this.world && this.#optimistic.query("scene").length === 0) {
        this.#sendIntent([{ op: "create", doc: buildSceneDoc(this.world) }], randomUuid());
      }
    } catch (e) {
      this.#logger.error("world session welcome handling failed", e);
    }
  }

  /** Folds one load/activation pass into `moduleStatus` and forwards each problem to
   * `opts.onModuleStatus`. Both failure classes (a load failure and an activation skip or
   * failure) go through this one function so the persistent map and the toast callback cannot
   * disagree. An `"activated"` outcome clears that module's earlier entry. An external module is
   * keyed on its install folder id (`#externalModuleIds`' key space, the one the module manager
   * lists by); a first-party module has no folder id and keeps its registry id.
   * @param outcomes The pass's `ModuleActivationOutcome`s, keyed by registry (manifest) id.
   * @param failed The pass's `ModuleLoadResult.failed` entries, keyed by manifest id.
   * @param resolved The entries handed to `loadModules`, used to map a failed manifest id back
   * to its folder id; empty for a first-party pass.
   * @example
   * ```
   * declare const session: WorldSession;
   * // called after every ModuleRegistry.activate() and loadModules() pass; not part of the public API
   * session.#reportModuleStatus([{ id: "example", status: "activated" }], [], []);
   * ```
   */
  #reportModuleStatus(
    outcomes: ModuleActivationOutcome[],
    failed: ModuleLoadFailure[],
    resolved: ResolvedModuleEntry[],
  ): void {
    const folderByManifestId = new Map<string, string>();
    for (const [folderId, manifestId] of this.#externalModuleIds) {
      folderByManifestId.set(manifestId, folderId);
    }
    for (const r of resolved) folderByManifestId.set(r.manifest.id, r.folderId);
    const record = (entry: ModuleStatusEntry): void => {
      const key = folderByManifestId.get(entry.id) ?? entry.id;
      const prior = this.moduleStatus.get(key);
      this.moduleStatus.set(key, { ...entry, id: key });
      // `ModuleRegistry.activate` re-reports every module that stays inactive on each pass, so
      // only a change in a module's problem is announced. Only the GM can act on a module
      // failure; a player's map still fills for readers of `moduleStatus`.
      if (prior?.status === entry.status && prior.error === entry.error) return;
      if (this.role !== "gm") return;
      this.opts.onModuleStatus?.(key, entry.status, entry.error ?? null);
    };
    for (const f of failed) record({ id: f.id, status: "load-failed", error: f.error });
    for (const o of outcomes) {
      if (o.status === "activated") {
        this.moduleStatus.delete(folderByManifestId.get(o.id) ?? o.id);
      } else {
        record({ id: o.id, status: o.status, ...(o.error === undefined ? {} : { error: o.error }) });
      }
    }
  }

  /** Resolves an enabled-id list against the installed catalog, keyed on the canonical install
   * folder id (`info.id`) — matching the server's own enabled-set key space, NOT `manifest.id`,
   * which is an opaque, author-declared value the folder id may legitimately differ from (or
   * collide with another module's). An enabled id absent from `installed` is logged and skipped.
   * Returns the folder id alongside each entry (not just the bare
   * `ModuleEntry` `loadModules` consumes) because `#recordLoaded` needs it to map a load result's
   * manifest id back to the folder id `#externalModuleIds` is keyed on.
   * @param ids The enabled module (folder) ids to resolve.
   * @param installed The full installed-module catalog to resolve `ids` against.
   * @param logger Diagnostics sink for a skipped (not-installed) id.
   * @returns The resolved folder id + `(manifest, entry)` triples, in `ids` order.
   * @example
   * ```
   * declare const ids: string[];
   * declare const installed: InstalledModuleInfo[];
   * declare const logger: Logger;
   * // called from #reconcileModules; not part of the public API
   * WorldSession.#buildEntries(ids, installed, logger);
   * ```
   */
  static #buildEntries(
    ids: string[],
    installed: InstalledModuleInfo[],
    logger: Logger,
  ): ResolvedModuleEntry[] {
    const byId = new Map<string, InstalledModuleInfo>();
    for (const info of installed) byId.set(info.id, info);
    const resolved: ResolvedModuleEntry[] = [];
    for (const id of ids) {
      const info = byId.get(id);
      if (!info) {
        logger.warn(`enabled module ${id} is not installed; skipping`);
        continue;
      }
      resolved.push({
        folderId: id,
        manifest: info.manifest as ModuleManifest,
        // The server sends the entry as a root-relative `/modules/<id>/...`; the import must carry
        // the route prefix like every other same-origin request.
        entry: apiPath(info.entry_url),
      });
    }
    return resolved;
  }

  /** Records every successfully loaded module from a `loadModules` result into `into`, mapping
   * each loaded manifest id back to the folder id `#buildEntries` resolved it from — `loaded`
   * carries only manifest ids (`loadModules`' own `ModuleLoadResult.loaded` doc), which is not
   * the key space `#externalModuleIds` is diffed against (see that field's own doc for why both
   * id spaces are load-bearing).
   * @param into The map to record into (mutated in place); folder id → manifest id.
   * @param resolved The same triples passed to `loadModules` (via `#buildEntries`), used to
   * recover each loaded manifest id's folder id.
   * @param loaded The manifest ids `loadModules` reports as successfully loaded.
   * @example
   * ```
   * declare const into: Map<string, string>;
   * declare const resolved: ResolvedModuleEntry[];
   * declare const loaded: string[];
   * // called from #reconcileModules; not part of the public API
   * WorldSession.#recordLoaded(into, resolved, loaded);
   * ```
   */
  static #recordLoaded(
    into: Map<string, string>,
    resolved: ResolvedModuleEntry[],
    loaded: string[],
  ): void {
    const folderIdByManifestId = new Map(resolved.map((r) => [r.manifest.id, r.folderId]));
    for (const manifestId of loaded) {
      const folderId = folderIdByManifestId.get(manifestId);
      if (folderId !== undefined) into.set(folderId, manifestId);
    }
  }

  /** Injects the declared stylesheet (`ModuleManifest.style`) of every newly
   * loaded module as a `<link>` into the document head, resolved against the
   * module's own entry URL (so the href stays inside the module's served
   * folder). Follows `#recordLoaded`'s manifest-id↔folder-id mapping; per-
   * module contained like the loader itself — a module whose link cannot be
   * created never affects the others.
   * @param into The link map to record into (mutated in place), manifest id →
   * link element.
   * @param resolved The same triples passed to `loadModules`.
   * @param loaded The manifest ids `loadModules` reports as successfully
   * loaded.
   * @example
   * ```
   * declare const into: Map<string, HTMLLinkElement>;
   * declare const resolved: ResolvedModuleEntry[];
   * declare const loaded: string[];
   * // called from #reconcileModules; not part of the public API
   * WorldSession.#applyModuleStyles(into, resolved, loaded);
   * ```
   */
  static #applyModuleStyles(
    into: Map<string, HTMLLinkElement>,
    resolved: ResolvedModuleEntry[],
    loaded: string[],
  ): void {
    if (typeof document === "undefined") return;
    const byManifestId = new Map(resolved.map((r) => [r.manifest.id, r]));
    for (const manifestId of loaded) {
      const style = byManifestId.get(manifestId)?.manifest.style;
      const entry = byManifestId.get(manifestId)?.entry;
      if (!style || !entry || into.has(manifestId)) continue;
      const link = document.createElement("link");
      link.rel = "stylesheet";
      // The manifest schema already rejects absolute/traversal paths; the
      // entry URL's own directory is the module's served root.
      link.href = new URL(style, new URL(entry, document.baseURI)).pathname;
      link.dataset.shadowcatModuleStyle = manifestId;
      document.head.appendChild(link);
      into.set(manifestId, link);
    }
  }

  /** Removes one module's injected stylesheet link, if any.
   * @param manifestId The unloaded module's manifest id.
   * @example
   * ```
   * // private method; not part of the public API — invoked from
   * // reconcileInstalledModules' unload loop and leave()
   * declare const session: WorldSession;
   * session.leave();
   * ```
   */
  #removeModuleStyle(manifestId: string): void {
    this.#moduleStyleLinks.get(manifestId)?.remove();
    this.#moduleStyleLinks.delete(manifestId);
  }

  /** The manifests of every module active in this session, first-party and external.
   * @returns One manifest per active module, from `ModuleRegistry.activeManifests`.
   * @example
   * ```
   * declare const session: WorldSession;
   * const manifests = session.activeModuleManifests();
   * ```
   */
  activeModuleManifests(): ModuleManifest[] {
    return this.#modules.activeManifests();
  }

  /** Runs `change` after every module change queued before it. Two passes over the module set at
   * once would both find the same module missing and load it twice.
   * @param change The load, unload or activation work.
   * @returns Settles as `change` does; a rejection does not stop the changes queued after it.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.#queueModuleChange(() => this.#reconcileModules());
   * ```
   */
  #queueModuleChange(change: () => Promise<void>): Promise<void> {
    const run = this.#moduleChanges.then(change);
    this.#moduleChanges = run.catch(() => {});
    return run;
  }

  /** Re-fetches this world's enabled external-module set and reconciles the running session
   * against it: unloads (cascade) any currently-loaded external module no longer enabled, and
   * loads + activates any newly-enabled one. First-party modules (`opts.modules`) are never
   * touched — this is deliberately scoped to external/community modules only, mirroring the
   * `ModuleManager.svelte` GM UI's own scope. Per-entry contained: one module's load/unload
   * failure is logged and does not abort the others. A no-op if called before `#onWelcome` has
   * ever run (`world`/`#serverVersion` unset). Safe to repeat: a second pass over an unchanged
   * enabled set finds nothing to diff. A call made while another module change is being carried
   * out runs after it, against the enabled set as it is then.
   * @returns Resolves once every diffed module has been attempted; never rejects.
   * @example
   * ```
   * declare const session: WorldSession;
   * await session.reconcileInstalledModules();
   * ```
   */
  reconcileInstalledModules(): Promise<void> {
    return this.#queueModuleChange(() => this.#reconcileModules());
  }

  /** The work of `reconcileInstalledModules`, and the session's first external-module load. Runs
   * only inside `#queueModuleChange`.
   * @returns Resolves once every diffed module has been attempted; never rejects.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.#queueModuleChange(() => this.#reconcileModules());
   * ```
   */
  async #reconcileModules(): Promise<void> {
    if (!this.world || this.#serverVersion === undefined) return;
    try {
      const [enabledEntries, installed] = await Promise.all([
        getEnabledModules(this.world),
        listInstalledModules(),
      ]);
      const enabledIds = enabledEntries.map((e) => e.id);
      const enabledSet = new Set(enabledIds);
      const toUnload = [...this.#externalModuleIds].filter(([folderId]) => !enabledSet.has(folderId));
      for (const [folderId, manifestId] of toUnload) {
        try {
          await this.#modules.unload(manifestId, { cascade: true, drop: true });
          this.#externalModuleIds.delete(folderId);
          this.moduleStatus.delete(folderId);
          this.#removeModuleStyle(manifestId);
        } catch (e) {
          this.#logger.warn(`external module ${manifestId} failed to unload during reconcile`, e);
        }
      }
      const toLoadIds = enabledIds.filter((id) => !this.#externalModuleIds.has(id));
      if (toLoadIds.length === 0) return;
      const resolved = WorldSession.#buildEntries(toLoadIds, installed, this.#logger);
      if (resolved.length === 0) return;
      const result = await loadModules({
        entries: resolved.map(({ manifest, entry }) => ({ manifest, entry })),
        importFn: this.opts.importModule ?? ((url) => import(/* @vite-ignore */ url)),
        registry: this.#modules,
        shadowcatVersion: this.#serverVersion,
      });
      for (const f of result.failed) {
        this.#logger.warn(`external module ${f.id} (${f.entry}) failed to load: ${f.error}`);
      }
      WorldSession.#recordLoaded(this.#externalModuleIds, resolved, result.loaded);
      const outcomes =
        result.loaded.length > 0 ? (await this.#modules.activate()).outcomes : [];
      this.#reportModuleStatus(outcomes, result.failed, resolved);
      // Styles follow activation, never precede it, and only a module that
      // actually activated gets a link: a per-module activation failure logs
      // and skips without rejecting (see `ModuleRegistry.activate`), so
      // `result.loaded` can name a module that never activated.
      WorldSession.#applyModuleStyles(
        this.#moduleStyleLinks,
        resolved,
        result.loaded.filter((id) =>
          this.#modules.list().some((m) => m.id === id && m.active),
        ),
      );
    } catch (e) {
      this.#logger.warn("external module discovery failed", e);
    }
  }

  /** Tear down the current world connection: stops and drops the `WsClient`, resets
   * `state`/`role`/`world`/`#gmViewedScene`. Does not clear `store`/`documents`, module
   * registrations, or the `#activated`/`#modulesAdded` latches — the shell's own usage
   * (`App`'s `leaveWorld`) discards this instance and constructs a fresh
   * `WorldSession` for the next `enter()` rather than reusing this one. Safe at any time: an
   * `enter()` still awaiting its snapshot or its socket start returns without building or
   * opening anything, and a later `enter()` is a logged no-op.
   * @example
   * ```
   * declare const session: WorldSession;
   * session.leave();
   * ```
   */
  leave(): void {
    this.#left = true;
    this.#footprintsSub?.unsubscribe();
    this.#footprintsSub = null;
    this.#footprints = EMPTY_FOOTPRINTS;
    this.#barsSub?.unsubscribe();
    this.#barsSub = null;
    this.#bars = EMPTY_BARS;
    this.#combatSub?.unsubscribe();
    this.#combatSub = null;
    this.#combat.setResolved(EMPTY_COMBATS);
    this.#audibilitySub?.unsubscribe();
    this.#audibilitySub = null;
    this.#audibilityPayload = EMPTY_AUDIBILITY;
    this.#audioUnsub?.();
    this.#audioUnsub = null;
    this.#audioEngine.dispose();
    this.#tabFocusUnsub?.();
    this.#tabFocusUnsub = null;
    this.#keybindingsUnsub();
    this.#keybindings.dispose();
    for (const manifestId of [...this.#moduleStyleLinks.keys()]) {
      this.#removeModuleStyle(manifestId);
    }
    this.#ws?.stop();
    this.#ws = null;
    this.#awaited.clear();
    for (const id of [...this.#commits.keys()]) this.#answerCommit(id, null);
    for (const putBack of [...this.#putBacks.values()]) putBack.settle({ ok: false, reason: "lost", detail: null });
    this.#checkSettled();
    this.state = "closed";
    this.role = null;
    this.world = null;
    this.#gmViewedScene = null;
    this.worldName = "";
  }
}
