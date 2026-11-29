<script lang="ts">
  import type { Snippet } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, confirmDialog, Select, SettingsLayout, type SettingsCategory } from "@shadowcat/ui-kit";
  import {
    DEFAULT_WORLD_SETTINGS,
    resolveSettingProvenance,
    buildUpdate,
    listAssets, queryScenesInCreationOrder,
    type WorldSettingsEngine,
    type SceneEngine, type WireDocument, DEFAULT_SCENE_BOUNDS, MAX_SCENE_PADDING_CELLS, type DiceSettingsEngine,
    type ChatSettingsEngine, type ChannelRegistryEngine,
    type SettingPath,
    type AudioOverlay, type Occlusion, type SceneAmbience, PLAYLIST_DOC_TYPE,
    type WireSearchHit, type SubscriptionHandle,
  } from "@shadowcat/core";
  import type { Asset } from "@shadowcat/types";
  import CombatSettings from "./CombatSettings.svelte";
  import CombatSceneOverrides from "./CombatSceneOverrides.svelte";
  import ResourceRegistryEditor from "./ResourceRegistryEditor.svelte";
  import MovementSettings from "./MovementSettings.svelte";
  import TokenSettings from "./TokenSettings.svelte";
  import VisionSettings from "./VisionSettings.svelte";
  import LightingSettings from "./LightingSettings.svelte";
  import {
    FACING_TURN_RULE, FOG_POOLING, GRID_KIND, GRID_KIND_LABEL, LIGHTMODE, LIGHTMODE_LABEL, MOVEMENT, MOVEMENT_LABEL,
    MOVEMENT_MODEL, MOVEMENT_MODEL_LABEL, type WorldDefaultsPath,
  } from "./worldDefaults";

  const ctx = getAppContext();

  // Reactive subscription: calling subscribe() inside a $derived/$effect registers a reactive
  // dependency on the document store so reads re-evaluate after the resync stream populates it
  // post-mount. This panel only EDITS config singletons — the server seeds every one of them at
  // world creation and world join, so no client-side create path exists here.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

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

  const DICE_MODE = ["total", "success_count"] as const;
  const DICE_DIRECTION = ["high_wins", "low_wins"] as const;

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

  // Ambience playlist search: mirrors the ActorsPanel live-search $effect exactly (same
  // non-reconnect-resilient contract) but scoped to docTypes: ["playlist"].
  let ambienceQuery = $state("");
  let ambienceHits = $state<WireDocument[]>([]);
  $effect(() => {
    const q = ambienceQuery.trim();
    if (!q) {
      ambienceHits = [];
      return;
    }
    let handle: SubscriptionHandle | null = null;
    let cancelled = false;
    void ctx
      .searchDocuments(q, { limit: 10, docTypes: [PLAYLIST_DOC_TYPE] }, (hits: WireSearchHit[]) => {
        if (cancelled) return;
        ambienceHits = hits.map((h) => h.document);
      })
      .then((h) => {
        if (cancelled) h.unsubscribe();
        else handle = h;
      })
      .catch(() => {
        /* no transport: leave last hits, re-subscribe on next keystroke */
      });
    return () => {
      cancelled = true;
      handle?.unsubscribe();
    };
  });

  /**
   * Whole-object write to the selected scene's ambience override (same `set_pointer`
   * whole-object constraint `setBounds`/`setAudio` document). `null` clears the override.
   * @param next The new ambience override, or `null` to clear it.
   * @example
   * ```
   * // private function; wired to each ambience control's onclick/onchange below
   * setAmbience({ playlist: "pl1", gain: 0.6 });
   * ```
   */
  function setAmbience(next: SceneAmbience | null): void {
    if (!scene) return;
    setScene("/engine/ambience", ssys?.ambience ?? null, next);
  }

  /**
   * Single-field JSON-pointer update against the SELECTED scene doc.
   * INVARIANT: scene must be defined; callers guard with the {#if} block.
   * `old` must be the field's real current value (see `set` above for the OCC rationale).
   * @param path The field's JSON-pointer path within the selected scene document.
   * @param old The field's real current value (OCC pre-image), or `null`/`undefined` when
   * genuinely absent.
   * @param value The new value to write.
   * @example
   * ```
   * // private function; not part of the public API — wired to each per-scene
   * // control's onchange below
   * if (ssys) setScene("/engine/grid/kind", ssys.grid?.kind ?? "square", "hex");
   * ```
   */
  function setScene(path: string, old: unknown, value: unknown): void {
    if (!scene) return;
    ctx.dispatchIntent([buildUpdate(scene.id, [{ path, old, value }])]);
  }

  /**
   * Whole-object write: set_pointer cannot create a missing /engine/bounds parent from a
   * sub-path, so we always dispatch the full { width, height } (mirrors the environment editor).
   * The unedited axis falls back to the current authored value, else DEFAULT_SCENE_BOUNDS.
   * @param axis Which bounds axis this edit changes; the other axis is carried
   * forward unchanged.
   * @param value The new value for `axis`.
   * @example
   * ```
   * // private function; not part of the public API — wired to the bounds
   * // width/height inputs below
   * setBounds("width", 4000);
   * ```
   */
  function setBounds(axis: "width" | "height", value: number): void {
    const cur = ssys?.bounds ?? DEFAULT_SCENE_BOUNDS;
    setScene("/engine/bounds", ssys?.bounds ?? null, { ...cur, [axis]: value });
  }

  /** Asks the GM to confirm, then wipes the scene's explored fog for every player (the wipe cannot
   * be undone, so a stray click must not trigger it).
   * @param sceneId The scene whose explored fog to reset.
   * @returns Resolves once the dialog is answered and, when confirmed, the reset is sent.
   * @example
   * ```
   * // private helper; wired to the reset-explored-fog button
   * void confirmResetExploredFog("scene1");
   * ```
   */
  async function confirmResetExploredFog(sceneId: string): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "gameSettings.scene.resetExploredFogTitle",
      messageKey: "gameSettings.scene.resetExploredFogConfirm",
      confirmLabelKey: "gameSettings.scene.resetExploredFog",
      cancelLabelKey: "gameSettings.scene.resetExploredFogCancel",
      danger: true,
    });
    if (confirmed) ctx.resetExploredFog(sceneId);
  }

  /** The group headings of the category list. */
  const groups = $derived([{ id: "core", label: ctx.t("settings.group.core") }]);

  /** Whether the world-settings document exists. A boolean derived on its own, so a document edit
   * that leaves it true does not rebuild `categories` (the layout remounts a page whose section
   * object changed, which would drop a focused control mid-edit). */
  const ready = $derived(ws !== undefined && wsys !== undefined);

  /** The pages, in display order. A page with no section is absent for a viewer who cannot edit
   * the world defaults. */
  const categories: SettingsCategory[] = $derived.by(() => {
    if (ctx.role !== "gm") return [];
    const page = (id: string, render: Snippet, sections: boolean): SettingsCategory => ({
      id,
      label: ctx.t("gameSettings.category." + id),
      description: ctx.t("gameSettings.category." + id + "Description"),
      group: "core",
      sections: sections ? [{ id, label: ctx.t("gameSettings.category." + id), render }] : [],
    });
    return [
      page("movement", movementBody, ready),
      page("tokens", tokensBody, ready),
      page("vision", visionBody, ready),
      page("lighting", lightingBody, ready),
      page("more", moreBody, true),
    ].filter((category) => category.sections.length > 0);
  });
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
{#snippet moreBody()}
  <div class="more">
    {#if ctx.role === "gm" && wsys && ws}
      <CombatSettings {ws} {wsys} {set} {prov} {scene} />
    {/if}

  {#if ctx.role === "gm" && dicesys && diceDoc}
    <!-- Ambient dice-notation context: world-default mode (Total/Success count) and
         direction (High/Low wins) at /engine/mode, /engine/direction, plus a per-channel
         override editor below writing /engine/channel_overrides/<id> (or a whole-map
         replace at /engine/channel_overrides to remove one). Matches the server body shape
         (`DiceSettingsEngine`) exactly: mode "total"|"success_count", direction
         "high_wins"|"low_wins", channel_overrides a map of channel id to a full-replacement
         {mode, direction} pair. -->
    <fieldset>
      <legend>{ctx.t("gameSettings.dice.title")}</legend>
      <label>
        {ctx.t("gameSettings.dice.mode")}
        <Select
          label={ctx.t("gameSettings.dice.mode")}
          options={[...DICE_MODE.map((m) => ({ value: m, label: m === "total" ? ctx.t("gameSettings.dice.modeTotal") : ctx.t("gameSettings.dice.modeSuccess") }))]}
          value={dicesys.mode}
          onchange={(picked) => set(diceDoc.id, "/engine/mode", dicesys.mode, picked)}
        />
      </label>

      <label>
        {ctx.t("gameSettings.dice.direction")}
        <Select
          label={ctx.t("gameSettings.dice.direction")}
          options={[...DICE_DIRECTION.map((d) => ({ value: d, label: d === "high_wins" ? ctx.t("gameSettings.dice.directionHigh") : ctx.t("gameSettings.dice.directionLow") }))]}
          value={dicesys.direction}
          onchange={(picked) => set(diceDoc.id, "/engine/direction", dicesys.direction, picked)}
        />
      </label>

      <label>
        {ctx.t("gameSettings.dice.sound")}
        <Select
          label={ctx.t("gameSettings.dice.sound")}
          options={[{ value: "", label: ctx.t("gameSettings.dice.soundNone") }, ...soundAssets.map((a) => ({ value: a.id, label: a.original_name }))]}
          value={dicesys.sound ?? ""}
          onchange={(picked) => set(diceDoc.id, "/engine/sound", dicesys.sound ?? null, picked || null)}
        />
      </label>

      {#if channelEntries.length > 0}
        {@const overrides = dicesys.channel_overrides ?? {}}
        <div>
          <span>{ctx.t("gameSettings.dice.channelOverrides")}</span>
          {#each channelEntries as [id, channel] (id)}
            {@const override = overrides[id]}
            <div>
              <span>{channel.name}</span>
              <label>
                {ctx.t("gameSettings.dice.channelOverride")}
                <Select
                  label={ctx.t("gameSettings.dice.channelOverrideFor", { channel: id })}
                  options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "override", label: ctx.t("gameSettings.dice.channelOverrideCustom") }]}
                  value={override != null ? "override" : ""}
                  onchange={(picked) => {
                  const v = picked;
                  if (v === "") {
                  const next = { ...overrides };
                  delete next[id];
                  set(diceDoc.id, "/engine/channel_overrides", overrides, next);
                  } else {
                  set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: dicesys.mode, direction: dicesys.direction });
                  }
                  }}
                />
              </label>
              {#if override != null}
                <label>
                  {ctx.t("gameSettings.dice.mode")}
                  <Select
                    label={ctx.t("gameSettings.dice.channelModeFor", { channel: id })}
                    options={[...DICE_MODE.map((m) => ({ value: m, label: m === "total" ? ctx.t("gameSettings.dice.modeTotal") : ctx.t("gameSettings.dice.modeSuccess") }))]}
                    value={override.mode}
                    onchange={(picked) => set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: picked, direction: override.direction })}
                  />
                </label>
                <label>
                  {ctx.t("gameSettings.dice.direction")}
                  <Select
                    label={ctx.t("gameSettings.dice.channelDirectionFor", { channel: id })}
                    options={[...DICE_DIRECTION.map((d) => ({ value: d, label: d === "high_wins" ? ctx.t("gameSettings.dice.directionHigh") : ctx.t("gameSettings.dice.directionLow") }))]}
                    value={override.direction}
                    onchange={(picked) => set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: override.mode, direction: picked })}
                  />
                </label>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </fieldset>
  {/if}

  {#if ctx.role === "gm" && chatsys && chatDoc}
    <!-- Chat content policy: hyperlinks toggle + link-preview tri-state.
         JSON-pointer paths: /engine/hyperlinks, /engine/link_previews.
         Both fields are `boolean | null` on the wire (`ChatSettingsEngine`,
         aliased as `ChatContentPolicy`) — but they differ in what null MEANS, and each
         control's DISPLAY expression mirrors its server-side accessor. That
         mirroring is scoped to the read path only: the accessors resolve a
         stored value for reading, and nothing server-side ever normalizes a
         stored null to false, so an OCC `old` pre-image must still carry the
         RAW value — every control here, including hyperlinks, passes `?? null`
         as its `old` argument. hyperlinks has no inherit
         concept: `ChatContentPolicy::hyperlinks` resolves absent to false
         (`unwrap_or(false)`), so this
         panel exposes it as a plain two-state checkbox coalescing null the same
         way for DISPLAY. link_previews is genuinely TRI-STATE: `ChatContentPolicy::previews_enabled`
         is `self.hyperlinks() && self.link_previews.unwrap_or(true)`
         — absent defaults ON but only within hyperlinks-on, and true/false is
         an explicit override. That third state is why it gets a select rather
         than a checkbox; the "" option writes null, mirroring the scene-override
         inherit pattern above. -->
    <fieldset>
      <legend>{ctx.t("gameSettings.chat.title")}</legend>
      <label>
        {ctx.t("gameSettings.chat.hyperlinks")}
        <input type="checkbox" aria-label={ctx.t("gameSettings.chat.hyperlinks")} checked={chatsys.hyperlinks ?? false}
          onchange={(e) => set(chatDoc.id, "/engine/hyperlinks", chatsys.hyperlinks ?? null, (e.currentTarget as HTMLInputElement).checked)} />
      </label>

      <label>
        {ctx.t("gameSettings.chat.linkPreviews")}
        <Select
          label={ctx.t("gameSettings.chat.linkPreviews")}
          options={[{ value: "", label: ctx.t("gameSettings.chat.linkPreviewsDefault") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={chatsys.link_previews == null ? "" : chatsys.link_previews ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          set(chatDoc.id, "/engine/link_previews", chatsys.link_previews ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.chat.images")}
        <input type="checkbox" aria-label={ctx.t("gameSettings.chat.images")} checked={chatsys.images ?? false}
          onchange={(e) => set(chatDoc.id, "/engine/images", chatsys.images ?? null, (e.currentTarget as HTMLInputElement).checked)} />
      </label>

      <!-- Blind-roll readership. Both are plain two-state checkboxes: the server resolves an
           absent value to false (`ChatContentPolicy::blind_visible_to_players` and
           `blind_visible_to_actor_owner`), and the OCC pre-image carries the raw stored value. -->
      <label>
        {ctx.t("gameSettings.chat.blindVisibleToPlayers")}
        <input type="checkbox" aria-label={ctx.t("gameSettings.chat.blindVisibleToPlayers")} checked={chatsys.blind_visible_to_players ?? false}
          onchange={(e) => set(chatDoc.id, "/engine/blind_visible_to_players", chatsys.blind_visible_to_players ?? null, (e.currentTarget as HTMLInputElement).checked)} />
      </label>

      <label>
        {ctx.t("gameSettings.chat.blindVisibleToActorOwner")}
        <input type="checkbox" aria-label={ctx.t("gameSettings.chat.blindVisibleToActorOwner")} checked={chatsys.blind_visible_to_actor_owner ?? false}
          onchange={(e) => set(chatDoc.id, "/engine/blind_visible_to_actor_owner", chatsys.blind_visible_to_actor_owner ?? null, (e.currentTarget as HTMLInputElement).checked)} />
      </label>
    </fieldset>
  {/if}

  {#if ctx.role === "gm" && ws && wsys}
    <!-- The world audio overlay: a flat doc-level overlay exactly like the chat settings
         above (no scene/system inheritance chain — `audio` is never resolved through
         resolveSettingProvenance). Every leaf absent = the engine-literal default. -->
    <fieldset>
      <legend>{ctx.t("gameSettings.audio.title")}</legend>

      <label>
        {ctx.t("gameSettings.audio.spatial")}
        <Select
          label={ctx.t("gameSettings.audio.spatial")}
          options={[{ value: "", label: ctx.t("gameSettings.audio.spatialDefault") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={wsys.audio?.spatial == null ? "" : wsys.audio.spatial ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setAudio({ spatial: v === "" ? null : v === "true" });
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.audio.occlusion")}
        <Select
          label={ctx.t("gameSettings.audio.occlusion")}
          options={[{ value: "", label: ctx.t("gameSettings.audio.occlusionDefault") }, { value: "walls", label: ctx.t("gameSettings.audio.occlusionWalls") }, { value: "none", label: ctx.t("gameSettings.audio.occlusionNone") }]}
          value={wsys.audio?.occlusion ?? ""}
          onchange={(picked) => {
          const v = picked;
          setAudio({ occlusion: v === "" ? null : (v as Occlusion) });
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.audio.throughWallGain")}
        <input type="number" min="0" max="1" step="0.05"
          aria-label={ctx.t("gameSettings.audio.throughWallGain")}
          value={wsys.audio?.throughWallGain ?? ""}
          onchange={(e) => {
            const raw = (e.currentTarget as HTMLInputElement).value;
            setAudio({ throughWallGain: raw === "" ? null : Number(raw) });
          }} />
      </label>
    </fieldset>
  {/if}

  <ResourceRegistryEditor />

  {#if ctx.role === "gm" && scene && ssys}
    <!-- Per-scene overrides: vision, lighting, and grid.distance.
         Writing null to a field is equivalent to "inherit": resolveSceneSettings reads each
         field via nullish-coalescing (v.field ?? d.scene.field), so null falls through to the
         world default. set_pointer removal is deferred; null is the correct mechanism here.
         JSON-pointer paths written to the selected scene doc (not the world-settings doc).
         INVARIANT: setScene guards scene != null; this block only renders when scene is defined. -->
    <fieldset>
      <legend>{ctx.t("gameSettings.scene.title")}</legend>

      {#if scenes.length > 1}
        <!-- Scene picker — only shown when >1 scene exists in this world. -->
        <label>
          {ctx.t("gameSettings.scene.pick")}
          <Select
            label={ctx.t("gameSettings.scene.pick")}
            options={[...scenes.map((s) => ({ value: s.id, label: s.name ?? s.id }))]}
            value={scene.id}
            onchange={(picked) => (selectedSceneId = picked)}
          />
        </label>
      {/if}

      <!-- Vision overrides: selecting the inherit option writes null so the field is cleared
           back to the world default (null ?? default → default in resolveSceneSettings). -->
      <label>
        {ctx.t("gameSettings.scene.movementRestriction")}
        <Select
          label={ctx.t("gameSettings.scene.movementRestriction")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, ...MOVEMENT.map((m) => ({ value: m, label: ctx.t(MOVEMENT_LABEL[m]) }))]}
          value={ssys.vision?.movementRestriction ?? ""}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/movementRestriction", ssys.vision?.movementRestriction ?? null, v === "" ? null : v);
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.movementModel")}
        <Select
          label={ctx.t("gameSettings.scene.movementModel")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, ...MOVEMENT_MODEL.map((m) => ({ value: m, label: ctx.t(MOVEMENT_MODEL_LABEL[m]) }))]}
          value={ssys.vision?.movementModel ?? ""}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/movementModel", ssys.vision?.movementModel ?? null, v === "" ? null : v);
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.fogPooling")}
        <Select
          label={ctx.t("gameSettings.scene.fogPooling")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, ...FOG_POOLING.map((f) => ({ value: f, label: f === "individual" ? ctx.t("gameSettings.fogPoolingIndividual") : ctx.t("gameSettings.fogPoolingShared") }))]}
          value={ssys.vision?.fogPooling ?? ""}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/fogPooling", ssys.vision?.fogPooling ?? null, v === "" ? null : v);
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.autoRotateTokens")}
        <Select
          label={ctx.t("gameSettings.scene.autoRotateTokens")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.vision?.autoRotateTokens == null ? "" : ssys.vision.autoRotateTokens ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/autoRotateTokens", ssys.vision?.autoRotateTokens ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.facingVision")}
        <Select
          label={ctx.t("gameSettings.scene.facingVision")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.vision?.facingVision == null ? "" : ssys.vision.facingVision ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/facingVision", ssys.vision?.facingVision ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.facingTurnRule")}
        <Select
          label={ctx.t("gameSettings.scene.facingTurnRule")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, ...FACING_TURN_RULE.map((r) => ({ value: r, label: r === "free" ? ctx.t("gameSettings.facingTurnRuleFree") : ctx.t("gameSettings.facingTurnRuleOwnTurn") }))]}
          value={ssys.vision?.facingTurnRule ?? ""}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/facingTurnRule", ssys.vision?.facingTurnRule ?? null, v === "" ? null : v);
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.losRestriction")}
        <Select
          label={ctx.t("gameSettings.scene.losRestriction")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.vision?.losRestriction == null ? "" : ssys.vision.losRestriction ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/losRestriction", ssys.vision?.losRestriction ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.fog")}
        <Select
          label={ctx.t("gameSettings.scene.fog")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.vision?.fog == null ? "" : ssys.vision.fog ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/fog", ssys.vision?.fog ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <button type="button" data-testid="reset-explored-fog"
        onclick={() => void confirmResetExploredFog(scene.id)}>
        {ctx.t("gameSettings.scene.resetExploredFog")}
      </button>

      <label>
        {ctx.t("gameSettings.scene.observerVision")}
        <Select
          label={ctx.t("gameSettings.scene.observerVision")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.vision?.observerVision == null ? "" : ssys.vision.observerVision ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/vision/observerVision", ssys.vision?.observerVision ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <!-- Lighting overrides -->
      <label>
        {ctx.t("gameSettings.scene.lightingEnabled")}
        <Select
          label={ctx.t("gameSettings.scene.lightingEnabled")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
          value={ssys.lighting?.enabled == null ? "" : ssys.lighting.enabled ? "true" : "false"}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/lighting/enabled", ssys.lighting?.enabled ?? null, v === "" ? null : v === "true");
          }}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.lightMode")}
        <Select
          label={ctx.t("gameSettings.scene.lightMode")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, ...LIGHTMODE.map((m) => ({ value: m, label: ctx.t(LIGHTMODE_LABEL[m]) }))]}
          value={ssys.lighting?.mode ?? ""}
          onchange={(picked) => {
          const v = picked;
          setScene("/engine/lighting/mode", ssys.lighting?.mode ?? null, v === "" ? null : v);
          }}
        />
      </label>

      <!-- Environment lighting override: a tri-state select gates the color+intensity inputs.
           Selecting "inherit" writes null to /engine/lighting/environment so the nullish-coalesce
           in resolveSceneSettings falls back to the world default (null ?? d.scene.environment).
           Selecting "override" seeds with DEFAULT_WORLD_SETTINGS.scene.environment so the initial
           write has a meaningful value, not #000000/0. The object is cloned (not passed by ref)
           because DEFAULT_WORLD_SETTINGS is deep-frozen. -->
      <label>
        {ctx.t("gameSettings.scene.environment")}
        <Select
          label={ctx.t("gameSettings.scene.environment")}
          options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "override", label: ctx.t("gameSettings.enabled") }]}
          value={ssys.lighting?.environment != null ? "override" : ""}
          onchange={(picked) => {
          const v = picked;
          const curEnv = ssys?.lighting?.environment != null ? { ...ssys.lighting.environment } : null;
          if (v === "") {
          setScene("/engine/lighting/environment", curEnv, null);
          } else {
          // Seed from the current override if present; fall back to the built-in default
          // (cloned — DEFAULT_WORLD_SETTINGS is deep-frozen and must not be dispatched by ref).
          setScene("/engine/lighting/environment", curEnv, curEnv ?? { ...DEFAULT_WORLD_SETTINGS.scene.environment });
          }
          }}
        />
      </label>

      {#if ssys.lighting?.environment != null}
        <label>
          {ctx.t("gameSettings.scene.envColor")}
          <input type="color" aria-label={ctx.t("gameSettings.scene.envColor")}
            value={ssys.lighting.environment.color}
            onchange={(e) => {
              // Coupling: reads sibling intensity from the current override (always present in
              // this branch) to avoid overwriting it with a stale value.
              setScene("/engine/lighting/environment", { ...ssys!.lighting!.environment! }, {
                color: (e.currentTarget as HTMLInputElement).value,
                intensity: ssys!.lighting!.environment!.intensity,
              });
            }} />
        </label>

        <label>
          {ctx.t("gameSettings.scene.envIntensity")}
          <!-- Blank ("") intensity means "environment absent / inherit"; intensity 0 is a real value. -->
          <input type="number" min="0" max="1" step="0.05" aria-label={ctx.t("gameSettings.scene.envIntensity")}
            value={ssys.lighting.environment.intensity}
            onchange={(e) => {
              // Coupling: reads sibling color from the current override (always present in
              // this branch) to avoid overwriting it with a stale value.
              setScene("/engine/lighting/environment", { ...ssys!.lighting!.environment! }, {
                color: ssys!.lighting!.environment!.color,
                intensity: Number((e.currentTarget as HTMLInputElement).value),
              });
            }} />
        </label>
      {/if}

      <!-- Grid kind/size: per-scene INTRINSIC values (there is no world-level grid kind), so
           these follow the plain-value pattern (like scene bounds below), not the ""=inherit
           tri-state the vision/lighting overrides above use. -->
      <label>
        {ctx.t("gameSettings.scene.gridKind")}
        <Select
          label={ctx.t("gameSettings.scene.gridKind")}
          options={[...GRID_KIND.map((k) => ({ value: k, label: ctx.t(GRID_KIND_LABEL[k]) }))]}
          value={ssys.grid?.kind ?? "square"}
          onchange={(picked) => setScene("/engine/grid/kind", ssys.grid?.kind ?? "square", picked)}
        />
      </label>

      <label>
        {ctx.t("gameSettings.scene.gridSize")}
        <input type="number" min="1" step="1" aria-label={ctx.t("gameSettings.scene.gridSize")}
          value={ssys.grid?.size ?? 100}
          onchange={(e) => setScene("/engine/grid/size", ssys.grid?.size ?? 100, Number((e.currentTarget as HTMLInputElement).value))} />
      </label>

      <!-- Grid distance override: un-edited sibling is read from the current override when
           present, or falls back to the defaults that resolveSceneSettings uses (5 ft/cell). -->
      <label>
        {ctx.t("gameSettings.scene.distancePerCell")}
        <input type="number" min="0" step="0.5" aria-label={ctx.t("gameSettings.scene.distancePerCell")}
          value={ssys.grid?.distance?.perCell ?? ""}
          onchange={(e) => setScene("/engine/grid/distance", ssys.grid?.distance ?? null, {
            perCell: Number((e.currentTarget as HTMLInputElement).value),
            unit: ssys?.grid?.distance?.unit ?? "ft",
          })} />
      </label>

      <label>
        {ctx.t("gameSettings.scene.distanceUnit")}
        <input type="text" aria-label={ctx.t("gameSettings.scene.distanceUnit")}
          value={ssys.grid?.distance?.unit ?? ""}
          onchange={(e) => setScene("/engine/grid/distance", ssys.grid?.distance ?? null, {
            perCell: ssys?.grid?.distance?.perCell ?? 5,
            unit: (e.currentTarget as HTMLInputElement).value,
          })} />
      </label>

      <CombatSceneOverrides {scene} {ssys} {setScene} />

      <!-- Scene bounds: per-scene only, fixed default (not an inherit-from-world tri-state). -->
      <label>
        {ctx.t("gameSettings.scene.boundsWidth")}
        <input type="number" min="1" step="1" aria-label={ctx.t("gameSettings.scene.boundsWidth")}
          value={ssys?.bounds?.width ?? DEFAULT_SCENE_BOUNDS.width}
          onchange={(e) => setBounds("width", Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      <label>
        {ctx.t("gameSettings.scene.boundsHeight")}
        <input type="number" min="1" step="1" aria-label={ctx.t("gameSettings.scene.boundsHeight")}
          value={ssys?.bounds?.height ?? DEFAULT_SCENE_BOUNDS.height}
          onchange={(e) => setBounds("height", Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      <!-- Scene margin: grid cells added on every side of the authored rectangle; 0 = none. -->
      <label>
        {ctx.t("gameSettings.scene.padding")}
        <input type="number" min="0" max={MAX_SCENE_PADDING_CELLS} step="1"
          aria-label={ctx.t("gameSettings.scene.padding")}
          value={ssys?.padding ?? 0}
          onchange={(e) => setScene("/engine/padding", ssys?.padding ?? null, Number((e.currentTarget as HTMLInputElement).value))} />
      </label>

      <div class="ambience">
        <h3 class="section-title">{ctx.t("gameSettings.scene.ambienceTitle")}</h3>
        {#if ssys?.ambience}
          <p>{ssys.ambience.playlist}</p>
          <label>
            {ctx.t("gameSettings.scene.ambienceGain")}
            <input type="range" min="0" max="1" step="0.05"
              aria-label={ctx.t("gameSettings.scene.ambienceGain")}
              value={ssys.ambience.gain}
              onchange={(e) =>
                ssys.ambience &&
                setAmbience({ playlist: ssys.ambience.playlist, gain: Number((e.currentTarget as HTMLInputElement).value) })} />
          </label>
          <button type="button" onclick={() => setAmbience(null)}>{ctx.t("gameSettings.scene.ambienceClear")}</button>
        {:else}
          <input type="search" aria-label={ctx.t("gameSettings.scene.ambienceSearch")}
            placeholder={ctx.t("gameSettings.scene.ambienceSearch")} bind:value={ambienceQuery} />
          <ul>
            {#each ambienceHits as hit (hit.id)}
              <li>
                <button type="button" onclick={() => { setAmbience({ playlist: hit.id, gain: 1 }); ambienceQuery = ""; }}>
                  {hit.name ?? hit.id}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </fieldset>
  {/if}
  </div>
{/snippet}

<SettingsLayout title={ctx.t("gameSettings.title")} {groups} {categories} />

<style lang="scss">
  input,
  button {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  /* Rows of one list stack with the row gap; a fieldset opens a section, so it sits a section gap
   * below its sibling (the grid's row gap is already counted in the margin). */
  .more,
  fieldset,
  .ambience {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap-row);
    justify-items: start;
  }
  .more > fieldset {
    justify-self: stretch;
    margin-top: calc(var(--gap-section) - var(--gap-row));
  }
  /* The grids above set the gaps, so list and paragraph margins would double them. */
  .more :where(p, ul, h3) {
    margin: 0;
  }
  ul {
    padding: 0;
    list-style: none;
  }
  /* A label's text and its control sit one group gap apart, wrapping when the panel is narrow;
   * a control never grows past the label, so a long option text cannot run off the panel. */
  label {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
    max-width: 100%;
  }
  label :where(:global(.sc-select), input) {
    min-width: 0;
    max-width: 100%;
  }
</style>
