<script lang="ts">
  import { untrack } from "svelte";
  import { ContributionRegistry, DocumentStore, AssetResolver, silentLogger, EMPTY_FOOTPRINTS, EMPTY_BARS, CombatController } from "@shadowcat/core";
  import { setAppContext } from "../appContext";
  import { SceneInteractionBridge } from "../sceneInteraction";
  import { Dice3DBridge } from "../dice3dInteraction";
  import { ToursBridge } from "../toursBridge.svelte";
  import { ActorSelection } from "../actorSelection.svelte";
  import { TokenSelection } from "../tokenSelection.svelte";
  import { PanelsBridge } from "../panelsBridge.svelte";
  import { SceneSelection } from "../sceneSelection.svelte";
  import { SettingsNav } from "../settingsNav.svelte";
  import { BackupNav } from "../backupNav.svelte";
  import { SpeakAs } from "../speakAs.svelte";
  import { SpeakAsToken } from "../speakAsToken.svelte";
  import { SnapModePreference } from "../snapModePreference.svelte";
  import { ShareRulerPreference } from "../shareRulerPreference.svelte";
  import { AssetPickController } from "../assetPickController.svelte";
  import { PerformanceController } from "../performance.svelte";
  import { StageView } from "../stageView.svelte";
  import type { AppContext } from "../appContext";
  import { t, plural, compare } from "../i18n.svelte";
  import Surface from "../Surface.svelte";

  // Exercises <Surface> against a caller-controlled registry, so a test can assert
  // rendering reacts to contributions added/removed after mount.
  let { registry, contract }: {
    /** The registry to seed the harness's AppContext with. */
    registry: ContributionRegistry;
    /** The contract id forwarded to `<Surface>`. */
    contract: string;
  } = $props();
  // The registry is a fixed instance per render; capturing it once is intended.
  // store/world/role/t/assets are unused by <Surface> but required by the AppContext shape.
  setAppContext({ contributions: untrack(() => registry), store: new DocumentStore(), documents: new DocumentStore(), combat: new CombatController({ documents: new DocumentStore(), dispatchIntent: () => true, sendCombat: () => Promise.reject(new Error("not connected")), selfId: "u1", role: () => "gm", canEdit: () => true, world: () => "test", logger: silentLogger }), world: "test", worldName: "test", role: "gm", serverRole: "user", tls: null, selfId: "u1", canEdit: () => true, canCreate: () => true, canDelete: () => true, openDocument: () => {}, notify: () => ({ dismiss() {} }), notifyProgress: () => ({ id: "progress", update: () => {}, dismiss: () => {} }), members: new Map(), memberProfiles: new Map(), presence: new Map(), agents: new Set(), undo: { history: { items: [], current: 0 }, canUndo: false, canRedo: false, undo: () => Promise.reject(new Error("not connected")), redo: () => Promise.reject(new Error("not connected")), jump: () => Promise.reject(new Error("not connected")) }, t, plural, compare, assets: new AssetResolver(), assetPick: new AssetPickController(), pickAsset: (async () => null) as AppContext["pickAsset"], onAssetChanged: () => () => {}, keepsDeletedFiles: () => true, deleteAssets: () => Promise.resolve(), deleteAssetFolder: () => Promise.resolve(), subscribeScene: () => ({ unsubscribe() {} }), dispatchIntent: () => {}, commitIntent: () => Promise.resolve(true), scene: new SceneInteractionBridge(), actorSelection: new ActorSelection(), tokenSelection: new TokenSelection(), sendPing: () => {}, sendEmote: () => {}, sendRulerUpdate: () => {}, shareRuler: new ShareRulerPreference("u1"), resetExploredFog: () => {}, pathfind: () => Promise.reject(new Error("not connected")), moveRequest: () => Promise.reject(new Error("not connected")), toggleDoor: () => Promise.reject(new Error("not connected")), placeEffect: () => Promise.reject(new Error("not connected")), onPing: () => () => {}, onEmote: () => () => {}, onRuler: () => () => {}, onScrollingText: () => () => {}, onMoveOutcome: () => () => {}, chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() }, reconcileInstalledModules: () => Promise.resolve(), moduleStatus: new Map(), activeModuleManifests: () => [], leaveWorld: () => {}, logout: async () => {}, uiState: { getPanelLayout: () => null, setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {}, getChatRead: () => null, setChatRead: () => {}, getChatHistory: () => [], pushChatHistory: () => {} }, defaultActor: { get: () => null, set: () => {} }, panels: new PanelsBridge(silentLogger), tours: new ToursBridge(), dice3d: new Dice3DBridge(), viewedLevel: null, setViewedLevel: () => {}, audio: { channels: { master: { gain: 1, muted: false }, music: { gain: 1, muted: false }, ambience: { gain: 1, muted: false }, sfx: { gain: 1, muted: false }, ui: { gain: 1, muted: false } }, setChannel: () => {}, sounds: {}, setSound: () => {}, recent: [], recentSize: 5, setRecentSize: () => {}, unlock: async () => {}, needsGesture: false, context: () => null, duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} }, playOneShot: () => {}, serverNow: () => 0, transport: () => {}, listenAs: () => {}, listeningAs: null, preload: () => {} }, hooks: { emitMutate: (_name, payload) => Promise.resolve(payload) }, performance: new PerformanceController(), vfx: { play: () => {}, onVfx: () => () => {} }, notes: { present: () => Promise.resolve() }, portal: { onOffer: () => () => {}, choose: () => Promise.resolve(), decline: () => Promise.resolve(), open: () => Promise.resolve() }, viewedSceneId: null, setGmViewedScene: () => {}, searchDocuments: () => Promise.reject(new Error("not connected")), sceneSelection: new SceneSelection(), settingsNav: new SettingsNav(), backupNav: new BackupNav(), speakAsToken: new SpeakAsToken(), speakAs: new SpeakAs(), snapModePreference: new SnapModePreference(), footprints: EMPTY_FOOTPRINTS, bars: EMPTY_BARS, stageView: new StageView(), templates: { stampInstance: (s) => s, pull: () => {}, push: () => {}, revert: () => {}, findInstances: () => [], syncState: () => "none", canPull: () => false, canPush: () => false } });
</script>

<Surface {contract} />
