<script lang="ts">
  import type { Snippet } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { SYSTEM_CONTRACT } from "@shadowcat/core";
  import { getAppContext, groupSections, sceneDisplayName, SettingsLayout, type SettingsCategory } from "@shadowcat/ui-kit";
  import {
    resolveSettingProvenance,
    buildUpdate,
    listAssets, queryScenesInCreationOrder,
    SETTINGS_SECTION_CONTRACT,
    type WorldSettingsEngine,
    type SceneEngine, type WireDocument, type DiceSettingsEngine,
    type ChatSettingsEngine, type ChannelRegistryEngine,
    type SettingPath,
    type AudioOverlay,
  } from "@shadowcat/core";
  import type { Asset } from "@shadowcat/types";
  import { createWorldSettingsTransfer } from "./worldSettingsTransfer";
  import CombatSettings from "./CombatSettings.svelte";
  import ResourceRegistryEditor from "./ResourceRegistryEditor.svelte";
  import DiceSettings from "./DiceSettings.svelte";
  import ChatSettings from "./ChatSettings.svelte";
  import AudioSettings from "./AudioSettings.svelte";
  import SceneSettings from "./SceneSettings.svelte";
  import MovementSettings from "./MovementSettings.svelte";
  import TokenSettings from "./TokenSettings.svelte";
  import VisionSettings from "./VisionSettings.svelte";
  import LightingSettings from "./LightingSettings.svelte";
  import type { WorldDefaultsPath } from "./worldDefaults";

  /** This panel's contribution id; the key `AppContext.settingsNav` holds category requests under. */
  const PANEL_ID = "game-settings:panel";

  const ctx = getAppContext();

  /** The export, import and reset adapter for the world settings; only a GM has settings to transfer. */
  const transfer = ctx.role === "gm" ? createWorldSettingsTransfer(ctx, () => scene?.id) : undefined;

  // Reactive subscription: calling subscribe() inside a $derived/$effect registers a reactive
  // dependency on the document store so reads re-evaluate after the resync stream populates it
  // post-mount. This panel only EDITS config singletons — the server seeds every one of them at
  // world creation and world join, so no client-side create path exists here.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** Whether the layout shows its "Saved" note; set by `set` once a write is dispatched. */
  let saved = $state(false);

  let soundAssets = $state<Asset[]>([]);

  /**
   * Refetches the world's audio assets for the dice-clatter sound picker — same load/reconcile
   * pattern as `EmissionEditor.refreshAssets`.
   * @returns Nothing; assigns the component's own `$state` list.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the $effect below
   * refreshSoundAssets();
   * ```
   */
  function refreshSoundAssets(): void {
    void listAssets(ctx.world).then((a) => {
      soundAssets = a.filter((x) => x.content_type.startsWith("audio/"));
      ctx.assets.reconcile(a);
    });
  }
  $effect(() => {
    refreshSoundAssets();
    return ctx.onAssetChanged(refreshSoundAssets);
  });

  // Derived reads — each calls subscribe() so they re-resolve when the doc store updates
  // (reactive subscription pattern; matches FactionsPanel's registry/$factionEntries deriveds).
  const ws = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("world-settings")[0];
  });
  const wsys = $derived.by((): WorldSettingsEngine | undefined => ws?.engine as WorldSettingsEngine | undefined);

  /**
   * Resolve a world-defaults setting's provenance (which layer supplies its effective value).
   * `scene` is always `undefined` here: this panel's world-defaults section shows the
   * WORLD-scoped resolution (engine < system < world), never a per-scene override.
   * Calls `subscribe()` before reading the document store: `resolveSettingProvenance` reads
   * `ctx.documents` directly, and a plain method call establishes no reactive dependency in
   * Svelte 5's runes system — every other document-store read in this component goes through
   * this same bridge (see `ws` above), and this is the one call site that read the store
   * without it.
   * @param path The setting to resolve; see `SettingPath`.
   * @returns The resolved value, the layer that supplied it, and the `systemOrEngine`
   * reset-to-system baseline.
   * @example
   * ```
   * // private helper; not part of the public API
   * prov("pathfinding.diagonalRule").source; // "world" | "system" | "engine"
   * ```
   */
  function prov(path: SettingPath): {
    /** The resolved value. */
    value: unknown;
    /** The layer that supplied it. */
    source: "engine" | "system" | "world" | "scene";
    /** The reset-to-system write target (system overlay, else the built-in engine default). */
    systemOrEngine: {
      /** The resolved value. */
      value: unknown;
      /** The layer that supplied it. */
      source: "engine" | "system";
    };
  } {
    subscribe();
    return resolveSettingProvenance(ctx.documents, undefined, path);
  }

  /**
   * Clear a world-defaults overlay leaf: writes `null` at the leaf pointer so
   * resolution falls through to the system-or-engine baseline. `old` is the
   * field's real current stored value on the world-settings doc (the OCC
   * pre-image).
   * @param path The world-defaults setting to clear.
   * @param old The field's real current stored value on the world-settings doc.
   * @example
   * ```
   * // private function; not part of the public API — wired to each reset button's onclick
   * if (ws) resetToSystem("scene.fog", wsys?.scene?.fog);
   * ```
   */
  function resetToSystem(path: WorldDefaultsPath, old: unknown): void {
    if (!ws) return;
    set(ws.id, "/engine/" + path.replace(".", "/"), old, null);
  }

  const diceDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("dice-settings")[0];
  });
  const dicesys = $derived.by((): DiceSettingsEngine | undefined => diceDoc?.engine as DiceSettingsEngine | undefined);

  /** One `channel-registry` entry — `ChannelRegistryEngine.channels`'s value type, named here
   * since `@shadowcat/core` doesn't re-export the generated `Channel` type on its own. */
  type ChannelEntry = ChannelRegistryEngine["channels"][string];

  // Read-only: this panel enumerates channel-registry's channels for the
  // per-channel dice editor below but never creates/edits the registry
  // itself (the chat module owns that seed/CRUD).
  const channelRegDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("channel-registry")[0];
  });
  const channelEntries = $derived.by((): [string, ChannelEntry][] => {
    const sys = channelRegDoc?.engine as ChannelRegistryEngine | undefined;
    return Object.entries(sys?.channels ?? {});
  });

  const chatDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("chat-settings")[0];
  });
  const chatsys = $derived.by((): ChatSettingsEngine | undefined => chatDoc?.engine as ChatSettingsEngine | undefined);

  /**
   * Single-field JSON-pointer update against a config doc.
   * INVARIANT: doc must be defined; callers guard with the {#if} block.
   * `old` must be the field's REAL current value (or null when genuinely absent): the server's
   * apply_intent enforces field-level OCC (actual != change.old -> Conflict), so a hardcoded
   * `old: null` is only valid once and is rejected+rolled-back on every subsequent edit once the
   * field holds a non-null value. Callers pass the value read from the panel's reactive derived
   * system object (`sys.field ?? null`), mirroring scene-tools' snap-toggle fix.
   * @param docId The config document's id to update.
   * @param path The field's JSON-pointer path within the document.
   * @param old The field's real current value (OCC pre-image), or `null`/`undefined` when
   * genuinely absent.
   * @param value The new value to write.
   * @example
   * ```
   * // private function; not part of the public API — wired to each control's
   * // onchange below
   * if (ws && wsys) set(ws.id, "/engine/scene/movementRestriction", wsys.scene?.movementRestriction, "visible");
   * ```
   */
  function set(docId: string, path: string, old: unknown, value: unknown): void {
    ctx.dispatchIntent([buildUpdate(docId, [{ path, old, value }])]);
    saved = true;
  }

  /**
   * Whole-object write to the world audio overlay: `set_pointer` cannot create a missing
   * `/engine/audio` parent from a sub-path (same constraint `setBounds` documents for
   * `/engine/bounds`), so every edit dispatches the full overlay object. A `null` value in
   * `patch` clears that leaf back to its engine-literal default (explicit JSON `null`
   * deserializes to `Option::None`); an omitted key preserves the leaf's current value.
   * @param patch The overlay leaves to change; unspecified leaves keep their current value.
   * @example
   * ```
   * // private function; not part of the public API — wired to each Audio fieldset control
   * setAudio({ spatial: false });
   * ```
   */
  function setAudio(patch: Partial<AudioOverlay>): void {
    if (!ws) return;
    // Partial is the correct write shape: the server's `AudioOverlay` has serde defaults on
    // every leaf, so an omitted leaf deserializes to absent (its engine-literal default).
    const cur: Partial<AudioOverlay> = wsys?.audio ?? {};
    set(ws.id, "/engine/audio", wsys?.audio ?? null, { ...cur, ...patch });
  }

  /**
   * Writes the whole world `session` block with `pauseAudio` set to `on`, keeping `paused` and
   * `message`. A world with no session block yet gets `{ paused: false, pauseAudio: on }`: a path
   * write below `/engine/session` fails while the optional block is absent.
   * @param on Whether a pause also pauses the world's audio.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Pause audio row
   * setPauseAudio(true);
   * ```
   */
  function setPauseAudio(on: boolean): void {
    if (!ws) return;
    const cur = wsys?.session;
    const next = { paused: cur?.paused ?? false, pauseAudio: on, ...(cur?.message != null ? { message: cur.message } : {}) };
    set(ws.id, "/engine/session", cur ?? null, next);
  }

  // Per-scene overrides: scene list + selection + resolved system body.
  // subscribe() is called inside each $derived.by so they re-resolve when the doc store
  // updates after the resync stream lands (same reactive pattern as ws/lgDoc/vmDoc above).
  const scenes = $derived.by((): WireDocument[] => {
    subscribe();
    return queryScenesInCreationOrder(ctx.documents);
  });
  let selectedSceneId = $state<string | null>(null);

  // Deep-link from the scene browser's "Configure": adopt its focused scene. Only reacts to
  // a non-null change, so a manual picker change afterward is preserved until the browser re-focuses.
  $effect(() => {
    const focus = ctx.sceneSelection.configureSceneId;
    if (focus) selectedSceneId = focus;
  });

  const scene = $derived.by((): WireDocument | undefined =>
    scenes.find((s) => s.id === (selectedSceneId ?? scenes[0]?.id)));
  const ssys = $derived.by((): SceneEngine | undefined => scene?.engine as SceneEngine | undefined);

  // The contribution registry is not a Svelte store; this bridge re-runs `worldSections` when a module
  // registers or unregisters a section, and not on a document change (a rebuilt list remounts a
  // section and drops the focus and uncommitted text of a module's field).
  const subscribeContributions = createSubscriber((update) => ctx.contributions.subscribe(update));

  /** The `scope: "world"` sections modules contribute, with their registering module ids. */
  const worldSections = $derived.by(() => {
    subscribeContributions();
    return ctx.contributions
      .entriesFor(SETTINGS_SECTION_CONTRACT)
      .filter(({ contribution }) => contribution.settingsSection?.scope === "world");
  });

  /** The group headings of the category list. */
  const groups = $derived([
    { id: "core", label: ctx.t("settings.group.core") },
    { id: "system", label: ctx.t("gameSettings.group.system") },
    { id: "modules", label: ctx.t("settings.group.modules") },
  ]);

  /** Whether the world-settings document exists. A boolean derived on its own, so a document edit
   * that leaves it true does not rebuild `categories` (the layout remounts a page whose section
   * object changed, which would drop a focused control mid-edit). */
  const ready = $derived(ws !== undefined && wsys !== undefined);

  /** Whether each optional document exists; booleans, for the same reason as `ready`. */
  const hasDice = $derived(diceDoc !== undefined && dicesys !== undefined);
  /** Whether the resource registry document exists. */
  const hasRegistry = $derived.by(() => {
    subscribe();
    return ctx.documents.query("resource-registry").length > 0;
  });
  /** Whether the chat-settings document exists. */
  const hasChat = $derived(chatDoc !== undefined && chatsys !== undefined);
  /** Whether a scene exists to edit. */
  const hasScene = $derived(scene !== undefined && ssys !== undefined);

  /** The heading of the per-scene section: names the scene it edits (its name, else its place in
   * the scene list). A string, so a document edit that leaves it unchanged does not rebuild `categories`. */
  const sceneSectionTitle = $derived.by((): string => {
    const index = scenes.findIndex((s) => s.id === scene?.id);
    return ctx.t("gameSettings.scene.sectionTitle", { name: sceneDisplayName(scene?.name, index, ctx.t) });
  });

  /** The built-in pages, in display order. A page with no section is absent for a viewer who cannot
   * edit the world settings. */
  const builtins: SettingsCategory[] = $derived.by(() => {
    if (ctx.role !== "gm") return [];
    const page = (
      id: string,
      sections: {
        /** The section id. */
        id: string;
        /** The section heading. */
        label: string;
        /** Draws the section body. */
        render: Snippet;
        /** Whether the section's data exists. */
        present: boolean;
      }[],
    ): SettingsCategory => ({
      id,
      label: ctx.t("gameSettings.category." + id),
      description: ctx.t("gameSettings.category." + id + "Description"),
      group: "core",
      sections: sections.filter((section) => section.present).map(({ id: sectionId, label, render }) => ({ id: sectionId, label, render })),
    });
    return [
      page("movement", [{ id: "movement", label: ctx.t("gameSettings.category.movement"), render: movementBody, present: ready }]),
      page("tokens", [{ id: "tokens", label: ctx.t("gameSettings.category.tokens"), render: tokensBody, present: ready }]),
      page("vision", [{ id: "vision", label: ctx.t("gameSettings.category.vision"), render: visionBody, present: ready }]),
      page("lighting", [{ id: "lighting", label: ctx.t("gameSettings.category.lighting"), render: lightingBody, present: ready }]),
      page("combat", [
        { id: "combat", label: ctx.t("gameSettings.combat.title"), render: combatBody, present: ready },
        { id: "resources", label: ctx.t("gameSettings.resources.title"), render: resourcesBody, present: hasRegistry },
      ]),
      page("dice", [{ id: "dice", label: ctx.t("gameSettings.dice.title"), render: diceBody, present: hasDice }]),
      page("chat", [{ id: "chat", label: ctx.t("gameSettings.chat.title"), render: chatBody, present: hasChat }]),
      page("audio", [{ id: "audio", label: ctx.t("gameSettings.audio.title"), render: audioBody, present: ready }]),
      page("scene", [{ id: "scene", label: sceneSectionTitle, render: sceneBody, present: hasScene }]),
    ];
  });

  /** The pages: the built-in ones, then the game system's contributed sections in one page, then one
   * page per other module. Only a GM sees any of them. */
  const categories: SettingsCategory[] = $derived.by(() => {
    if (ctx.role !== "gm") return [];
    // Read at each rebuild: the manifest list is not reactive, and a rebuild already follows every module
    // contribution change, which is when a module is enabled or disabled.
    const manifests = ctx.activeModuleManifests();
    const systemModuleId = manifests.find((manifest) => (manifest.provides ?? []).some((p) => p.contract === SYSTEM_CONTRACT))?.id;
    const moduleName = (moduleId: string): string => manifests.find((manifest) => manifest.id === moduleId)?.name ?? moduleId;
    return groupSections(worldSections, builtins, moduleName, (key) => ctx.t(key))
      .map((category) => (category.id === "module:" + systemModuleId ? { ...category, group: "system" } : category))
      .filter((category) => category.sections.length > 0);
  });

  /** The category another module asked this panel to open, once the pages exist. */
  const requestedCategory = $derived(ready ? ctx.settingsNav.pending(PANEL_ID) : null);
</script>

{#snippet movementBody()}
  {#if ws && wsys}<MovementSettings {ws} {wsys} {set} {prov} {resetToSystem} />{/if}
{/snippet}
{#snippet tokensBody()}
  {#if ws && wsys}<TokenSettings {ws} {wsys} {set} {prov} {resetToSystem} />{/if}
{/snippet}
{#snippet visionBody()}
  {#if ws && wsys}<VisionSettings {ws} {wsys} {set} {prov} {resetToSystem} />{/if}
{/snippet}
{#snippet lightingBody()}
  {#if ws && wsys}<LightingSettings {ws} {wsys} {set} {prov} {resetToSystem} />{/if}
{/snippet}
{#snippet combatBody()}
  {#if ws && wsys}<CombatSettings {ws} {wsys} {set} {prov} {scene} />{/if}
{/snippet}
{#snippet resourcesBody()}
  <ResourceRegistryEditor />
{/snippet}
{#snippet diceBody()}
  {#if diceDoc && dicesys}<DiceSettings {diceDoc} {dicesys} {channelEntries} {soundAssets} {set} />{/if}
{/snippet}
{#snippet chatBody()}
  {#if chatDoc && chatsys}<ChatSettings {chatDoc} {chatsys} {set} />{/if}
{/snippet}
{#snippet audioBody()}
  {#if ws && wsys}<AudioSettings target={ws.id} {wsys} {setAudio} {setPauseAudio} />{/if}
{/snippet}
{#snippet sceneBody()}
  {#if scene && ssys}<SceneSettings {scenes} {scene} {ssys} onpick={(id) => (selectedSceneId = id)} />{/if}
{/snippet}

<SettingsLayout
  title={ctx.t("gameSettings.title")}
  {groups}
  {categories}
  {requestedCategory}
  onCategoryShown={() => ctx.settingsNav.consume(PANEL_ID)}
  {transfer}
  bind:saved
/>
