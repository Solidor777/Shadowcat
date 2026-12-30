import type { AppContext } from "../appContext";
import { __APP_CONTEXT_KEY__ } from "../appContext";
import { DocumentStore, AssetResolver, ContributionRegistry, silentLogger, EMPTY_FOOTPRINTS, EMPTY_BARS, CombatController, NotConnectedError, resolveViewedScene } from "@shadowcat/core";
import { SceneInteractionBridge } from "../sceneInteraction";
import { Dice3DBridge } from "../dice3dInteraction";
import { ActorSelection } from "../actorSelection.svelte";
import { TokenSelection } from "../tokenSelection.svelte";
import { SettingsNav } from "../settingsNav.svelte";
import { BackupNav } from "../backupNav.svelte";
import { PanelsBridge } from "../panelsBridge.svelte";
import { ToursBridge } from "../toursBridge.svelte";
import { SceneSelection } from "../sceneSelection.svelte";
import { SpeakAs } from "../speakAs.svelte";
import { SpeakAsToken } from "../speakAsToken.svelte";
import { SnapModePreference } from "../snapModePreference.svelte";
import { StageView } from "../stageView.svelte";
import { ShareRulerPreference } from "../shareRulerPreference.svelte";
import { AssetPickController, type PickAssetOptions } from "../assetPickController.svelte";
import { PerformanceController } from "../performance.svelte";

/**
 * Build a Map for @testing-library/svelte's `context` option holding a minimal
 * AppContext (overridable per field), seeded under the real private key.
 *
 * Fidelity gap: in production, `documents` (the optimistic view) and `store` (the authoritative
 * `DocumentStore`) are INDEPENDENT siblings — `OptimisticClient` is constructed from
 * `(selfId, logger)` and never receives `store`; each is fed the same `applyCommand` separately
 * (see `WorldSession`). Here, `documents` defaults to `over.documents ?? over.store
 * ?? new DocumentStore()`: if a test overrides only `store`, `documents` is that SAME
 * plain `DocumentStore` instance, not an `OptimisticClient` over it. Optimistic-specific
 * behavior (predicted-op overlay, rollback on reject) is therefore NOT emulated unless
 * the test supplies its own `documents` override — reads through `documents` in the
 * default case are plain authoritative-store reads.
 * @param over - Per-field overrides; every field not given falls back to a
 * harmless no-op/empty default (see the field list in the body).
 * @returns A context Map suitable for @testing-library/svelte's `context` render option.
 * @example
 * render(MyPanel, { context: setAppContextForTest({ role: "gm" }) });
 */
export function setAppContextForTest(over: Partial<AppContext> = {}): Map<unknown, unknown> {
  const documents = over.documents ?? over.store ?? new DocumentStore();
  // One shared controller so an overridden-free `pickAsset` and `assetPick`
  // observe the same pending state, exactly as the shell wires them.
  const assetPick = over.assetPick ?? new AssetPickController();
  const defaultPickAsset = ((opts?: PickAssetOptions) =>
    assetPick
      .request(opts ?? {})
      .then((ids) => (opts?.multiple ? ids : (ids?.[0] ?? null)))) as AppContext["pickAsset"];
  const ctx: AppContext = {
    contributions: over.contributions ?? new ContributionRegistry(),
    assetPick,
    pickAsset: over.pickAsset ?? defaultPickAsset,
    store: over.store ?? new DocumentStore(),
    documents,
    combat:
      over.combat ??
      new CombatController({
        documents,
        // `AppContext.dispatchIntent` is fire-and-forget; the controller's dep reports whether
        // the host transmitted, which a fixture host always does.
        dispatchIntent: (ops) => {
          over.dispatchIntent?.(ops);
          return true;
        },
        sendCombat: () => Promise.reject(new Error("not connected")),
        selfId: over.selfId ?? "u-self",
        role: () => ((over.role ?? "gm") === "gm" ? "gm" : "player"),
        canEdit: over.canEdit ?? (() => true),
        world: () => over.world ?? "w1",
        logger: silentLogger,
      }),
    assets: over.assets ?? new AssetResolver(),
    world: over.world ?? "w1",
    worldName: over.worldName ?? over.world ?? "w1",
    role: over.role ?? "gm",
    // Defaults to a plain user: a world GM is not a server admin, so
    // admin-only surfaces stay hidden unless a test opts in explicitly.
    serverRole: over.serverRole ?? "user",
    tls: over.tls ?? null,
    selfId: over.selfId ?? "u-self",
    canEdit: over.canEdit ?? (() => true),
    canCreate: over.canCreate ?? (() => (over.role ?? "gm") === "gm"),
    canDelete: over.canDelete ?? (() => (over.role ?? "gm") === "gm"),
    openDocument: over.openDocument ?? (() => {}),
    notify: over.notify ?? (() => ({ dismiss() {} })),
    notifyProgress:
      over.notifyProgress ?? (() => ({ id: "progress", update: () => {}, dismiss: () => {} })),
    members: over.members ?? new Map(),
    memberProfiles: over.memberProfiles ?? new Map(),
    presence: over.presence ?? new Map(),
    agents: over.agents ?? new Set(),
    undo: over.undo ?? {
      history: { items: [], current: 0 },
      canUndo: false,
      canRedo: false,
      undo: () => Promise.resolve({ ok: false, reason: "empty", detail: null, item: null, warnings: [] }),
      redo: () => Promise.resolve({ ok: false, reason: "empty", detail: null, item: null, warnings: [] }),
      jump: () => Promise.resolve({ ok: false, reason: "empty", detail: null, item: null, warnings: [] }),
    },
    t: over.t ?? ((k: string) => k),
    plural: over.plural ?? ((k: string) => k),
    compare: over.compare ?? ((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)),
    onAssetChanged: over.onAssetChanged ?? (() => () => {}),
    keepsDeletedFiles: over.keepsDeletedFiles ?? (() => true),
    deleteAssets: over.deleteAssets ?? (() => Promise.resolve()),
    deleteAssetFolder: over.deleteAssetFolder ?? (() => Promise.resolve()),
    subscribeScene: over.subscribeScene ?? (() => ({ unsubscribe() {} })),
    dispatchIntent: over.dispatchIntent ?? (() => {}),
    commitIntent: over.commitIntent ?? (() => Promise.resolve(true)),
    scene: over.scene ?? new SceneInteractionBridge(),
    actorSelection: over.actorSelection ?? new ActorSelection(),
    tokenSelection: over.tokenSelection ?? new TokenSelection(),
    settingsNav: over.settingsNav ?? new SettingsNav(),
    backupNav: over.backupNav ?? new BackupNav(),
    sendPing: over.sendPing ?? (() => {}),
    sendEmote: over.sendEmote ?? (() => {}),
    sendRulerUpdate: over.sendRulerUpdate ?? (() => {}),
    shareRuler: over.shareRuler ?? new ShareRulerPreference("u1"),
    resetExploredFog: over.resetExploredFog ?? (() => {}),
    pathfind: over.pathfind ?? (() => Promise.reject(new NotConnectedError())),
    moveRequest: over.moveRequest ?? (() => Promise.reject(new NotConnectedError())),
    toggleDoor: over.toggleDoor ?? (() => Promise.reject(new Error("not connected"))),
    placeEffect: over.placeEffect ?? (() => Promise.reject(new Error("not connected"))),
    onPing: over.onPing ?? (() => () => {}),
    onEmote: over.onEmote ?? (() => () => {}),
    onRuler: over.onRuler ?? (() => () => {}),
    onScrollingText: over.onScrollingText ?? (() => () => {}),
    onMoveOutcome: over.onMoveOutcome ?? (() => () => {}),
    chat: over.chat ?? {
      send: () => Promise.resolve(),
      edit: () => Promise.resolve(),
      delete: () => Promise.resolve(),
      recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(),
      drawTable: () => Promise.resolve(),
    },
    leaveWorld: over.leaveWorld ?? (() => {}),
    logout: over.logout ?? (async () => {}),
    uiState: over.uiState ?? {
      getPanelLayout: () => null,
      setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
      getChatRead: () => null,
      setChatRead: () => {},
      getChatHistory: () => [],
      pushChatHistory: () => {},
    },
    defaultActor: over.defaultActor ?? { get: () => null, set: () => {} },
    panels: over.panels ?? new PanelsBridge(silentLogger),
    tours: over.tours ?? new ToursBridge(),
    dice3d: over.dice3d ?? new Dice3DBridge(),
    viewedLevel: over.viewedLevel ?? null,
    setViewedLevel: over.setViewedLevel ?? (() => {}),
    audio: over.audio ?? {
      channels: {
        master: { gain: 1, muted: false },
        music: { gain: 1, muted: false },
        ambience: { gain: 1, muted: false },
        sfx: { gain: 1, muted: false },
        ui: { gain: 1, muted: false },
      },
      setChannel: () => {},
      sounds: {},
      setSound: () => {},
      recent: [],
      recentSize: 5,
      setRecentSize: () => {},
      unlock: async () => {},
      needsGesture: false,
      context: () => null,
      duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} },
      playOneShot: () => {},
      serverNow: () => 0,
      transport: () => {},
      listenAs: () => {}, listeningAs: null,
      preload: () => {},
    },
    vfx: over.vfx ?? { play: () => {}, onVfx: () => () => {} },
    notes: over.notes ?? { present: () => Promise.resolve() },
    portal: over.portal ?? {
      onOffer: () => () => {},
      choose: () => Promise.resolve(),
      decline: () => Promise.resolve(),
      open: () => Promise.resolve(),
    },
    // Identity passthrough (no listener, no cancellation): a test opting into pre-send
    // interception overrides this with its own emitter.
    hooks: over.hooks ?? { emitMutate: (_name, payload) => Promise.resolve(payload) },
    reconcileInstalledModules: over.reconcileInstalledModules ?? (async () => {}),
    moduleStatus: over.moduleStatus ?? new Map(),
    activeModuleManifests: over.activeModuleManifests ?? (() => []),
    // Mirrors `WorldSession.viewedSceneId`: null only when no scene exists, otherwise the
    // `resolveViewedScene` answer (snapshotted at construction).
    viewedSceneId: over.viewedSceneId !== undefined ? over.viewedSceneId : resolveViewedScene(documents),
    footprints: over.footprints ?? EMPTY_FOOTPRINTS,
    bars: over.bars ?? EMPTY_BARS,
    setGmViewedScene: over.setGmViewedScene ?? (() => {}),
    searchDocuments: over.searchDocuments ?? (() => Promise.reject(new Error("not connected"))),
    sceneSelection: over.sceneSelection ?? new SceneSelection(),
    speakAsToken: over.speakAsToken ?? new SpeakAsToken(),
    speakAs: over.speakAs ?? new SpeakAs(),
    snapModePreference: over.snapModePreference ?? new SnapModePreference(),
    stageView: over.stageView ?? new StageView(),
    templates: over.templates ?? {
      stampInstance: (s) => s,
      pull: () => {},
      push: () => {},
      revert: () => {},
      findInstances: () => [],
      syncState: () => "none",
      canPull: () => false,
      canPush: () => false,
    },
    performance: over.performance ?? new PerformanceController(),
  };
  return new Map([[__APP_CONTEXT_KEY__, ctx]]);
}
