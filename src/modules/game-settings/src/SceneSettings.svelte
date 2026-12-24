<script lang="ts">
  import { getContext } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, confirmDialog, sceneDisplayName, Select, SettingsRow, saveOnLeave, SETTINGS_SAVED_KEY, type SelectOption, type SettingsSaved } from "@shadowcat/ui-kit";
  import {
    BACKGROUND_SOUND_START_GAIN, DEFAULT_WORLD_SETTINGS, DEFAULT_SCENE_BOUNDS, MAX_SCENE_PADDING_CELLS, PLAYLIST_DOC_TYPE, buildUpdate, drawnPictureBounds, listAssets, resolveSettingProvenance,
    type FieldEdit, type SettingPath, type BackgroundAudioItem, type SceneEngine, type SubscriptionHandle, type WireDocument, type WireSearchHit,
  } from "@shadowcat/core";
  import CombatSceneOverrides from "./CombatSceneOverrides.svelte";
  import {
    FACING_TURN_RULE, FOG_POOLING, GRID_KIND, GRID_KIND_LABEL, LIGHTMODE, LIGHTMODE_LABEL, MOVEMENT, MOVEMENT_LABEL,
    MOVEMENT_MODEL, MOVEMENT_MODEL_LABEL,
  } from "./worldDefaults";

  /** SceneSettings props. */
  interface Props {
    /** Every scene of the world, in creation order. */
    scenes: WireDocument[];
    /** The scene the overrides below edit. */
    scene: WireDocument;
    /** `scene.engine`, cast. */
    ssys: SceneEngine;
    /** Called with the scene id the picker chose. */
    onpick: (sceneId: string) => void;
  }
  const { scenes, scene, ssys, onpick }: Props = $props();
  const ctx = getAppContext();
  // Present inside a `SettingsLayout`; a dispatched write shows its "Saved" note.
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  const INHERIT: SelectOption = { value: "", label: ctx.t("gameSettings.inherit") };

  // Re-resolves the inherited layer's name when a world or system default changes: the resolver reads
  // the document store directly, which registers no reactive dependency on its own.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /**
   * The helper line under an inherit row: the row's own hint, then, while the scene does not override
   * the setting, which layer (engine default, system default or world setting) supplies the value.
   * @param hintKey The row's optional hint i18n key.
   * @param setting The setting whose inherited layer is named.
   * @param current The scene's own value for the setting, `null` or absent when it inherits.
   * @returns The joined helper text, or `undefined` when there is nothing to say.
   * @example
   * ```
   * // private function; not part of the public API
   * describe(undefined, "scene.fog", null); // "gameSettings.inheritedFrom" translated, naming the engine default
   * ```
   */
  function describe(hintKey: string | undefined, setting: SettingPath, current: unknown): string | undefined {
    const parts: string[] = [];
    if (hintKey) parts.push(ctx.t(hintKey));
    if (current == null) {
      subscribe();
      const { source } = resolveSettingProvenance(ctx.documents, scene, setting);
      parts.push(ctx.t("gameSettings.inheritedFrom", { source: ctx.t("gameSettings.source." + source) }));
    }
    return parts.length > 0 ? parts.join(" ") : undefined;
  }

  /**
   * The body of the scene an edit was made for: the scene in view, else the stored one, for text
   * typed before another scene was picked.
   * @param target The scene document id.
   * @returns The body, or `undefined` when the scene is gone.
   * @example
   * ```
   * // private function; not part of the public API
   * bodyOf("s1")?.padding;
   * ```
   */
  function bodyOf(target: string): SceneEngine | undefined {
    return target === scene.id ? ssys : (ctx.documents.get(target)?.engine as SceneEngine | undefined);
  }

  /**
   * Single-field JSON-pointer update against a scene document. `old` must be the field's
   * real current value: the server enforces field-level OCC.
   * @param path The field's JSON-pointer path within the scene document.
   * @param old The field's real current value (OCC pre-image), or `null` when absent.
   * @param value The new value to write.
   * @param target The scene to write; the scene in view by default.
   * @example
   * ```
   * // private function; not part of the public API
   * setScene("/engine/grid/kind", "square", "hex");
   * ```
   */
  function setScene(path: string, old: unknown, value: unknown, target: string = scene.id): void {
    ctx.dispatchIntent([buildUpdate(target, [{ path, old, value }])]);
    saved?.mark();
  }

  /**
   * Writes the grid's kind or cell size. While the scene has a background picture, the same update
   * rewrites `engine.bounds` to cover that picture on the NEW grid (`drawnPictureBounds`: the picture's pixel size times the stored
   * background scale, plus the stored offset, as the grid tool's Keep sizes it), so the map keeps the
   * picture's size. The picture's pixel size comes from the asset list; a picture of unknown
   * size, or a failed lookup, leaves the bounds alone and the grid edit still applies. The grid and the
   * stored pre-images are read after the lookup, so an edit that landed while it ran is the base of
   * this one.
   * @param field Which grid field this edit changes.
   * @param value The new value for `field`.
   * @param target The scene to write; the scene in view by default.
   * @returns Resolves once the update is dispatched.
   * @example
   * ```
   * // private function; not part of the public API
   * await setGrid("size", 70);
   * ```
   */
  async function setGrid(field: "kind" | "size", value: string | number, target: string = scene.id): Promise<void> {
    const background = bodyOf(target)?.background;
    const picture = background ? await listAssets(ctx.world).then((all) => all.find((a) => a.id === background), () => undefined) : undefined;
    const body = bodyOf(target);
    if (!body) return;
    const grid = { kind: body.grid?.kind ?? "square", size: body.grid?.size ?? 100 };
    const edits: FieldEdit[] = [{ path: `/engine/grid/${field}`, old: grid[field], value }];
    const bounds =
      picture?.width && picture.height
        ? drawnPictureBounds(
            picture.width,
            picture.height,
            { offsetX: body.backgroundOffset?.x ?? 0, offsetY: body.backgroundOffset?.y ?? 0, scale: body.backgroundScale ?? 1 },
            { ...grid, [field]: value },
          )
        : null;
    if (bounds) edits.push({ path: "/engine/bounds", old: body.bounds ?? null, value: bounds });
    ctx.dispatchIntent([buildUpdate(target, edits)]);
    saved?.mark();
  }

  /**
   * Whole-object write to the scene bounds: `set_pointer` cannot create a missing `/engine/bounds`
   * parent from a sub-path, so the full `{ width, height }` is written. The unedited axis keeps its
   * current value, else `DEFAULT_SCENE_BOUNDS`.
   * @param axis Which axis this edit changes.
   * @param value The new value for `axis`.
   * @param target The scene the value was typed for.
   * @example
   * ```
   * // private function; not part of the public API
   * setBounds("width", 4000, "s1");
   * ```
   */
  function setBounds(axis: "width" | "height", value: number, target: string): void {
    const body = bodyOf(target);
    if (!body) return;
    setScene("/engine/bounds", body.bounds ?? null, { ...(body.bounds ?? DEFAULT_SCENE_BOUNDS), [axis]: value }, target);
  }

  /**
   * Whole-object write to the background offset: `set_pointer` cannot create a missing
   * `/engine/backgroundOffset` parent from a sub-path, so the full `{ x, y }` is written. The unedited
   * axis keeps its current value, else 0.
   * @param axis Which axis this edit changes.
   * @param value The new value for `axis`.
   * @param target The scene the value was typed for; the scene in view by default.
   * @example
   * ```
   * // private function; not part of the public API
   * setOffset("x", 20);
   * ```
   */
  function setOffset(axis: "x" | "y", value: number, target: string = scene.id): void {
    const body = bodyOf(target);
    if (!body) return;
    const cur = body.backgroundOffset ?? { x: 0, y: 0 };
    setScene("/engine/backgroundOffset", body.backgroundOffset ?? null, { ...cur, [axis]: value }, target);
  }

  /**
   * Writes the typed environment light intensity of a scene that overrides the environment.
   * @param target The scene the value was typed for.
   * @param raw The number field's text.
   * @example
   * ```
   * // private function; wired to the intensity field
   * setEnvIntensity("s1", "0.4");
   * ```
   */
  function setEnvIntensity(target: string, raw: string): void {
    const environment = bodyOf(target)?.lighting?.environment;
    if (!environment) return;
    setScene("/engine/lighting/environment", { ...environment }, { color: environment.color, intensity: Number(raw) }, target);
  }

  /**
   * Writes the typed distance of one grid cell, keeping the unit.
   * @param target The scene the value was typed for.
   * @param raw The number field's text.
   * @example
   * ```
   * // private function; wired to the distance field
   * setDistancePerCell("s1", "5");
   * ```
   */
  function setDistancePerCell(target: string, raw: string): void {
    const distance = bodyOf(target)?.grid?.distance;
    setScene("/engine/grid/distance", distance ?? null, { perCell: Number(raw), unit: distance?.unit ?? "ft" }, target);
  }

  /** The scene's background audio list, empty while none is set. */
  const backgroundAudio = $derived<BackgroundAudioItem[]>(ssys.backgroundAudio ?? []);

  /**
   * Whole-list write to the scene's background audio list: the server decides from the saved scene
   * what starts, stops or changes volume, so every edit is one write of the full list.
   * @param next The new list.
   * @example
   * ```
   * // private function; not part of the public API
   * setBackgroundAudio([{ kind: "playlist", playlist: "pl1", gain: 0.6 }]);
   * ```
   */
  function setBackgroundAudio(next: BackgroundAudioItem[]): void {
    setScene("/engine/backgroundAudio", ssys.backgroundAudio ?? null, next);
  }

  /**
   * Asks the asset browser for audio files and appends each one not already on the list as a single
   * sound at full volume.
   * @returns Resolves once the picked sounds are written, or at once when the pick is cancelled.
   * @example
   * ```
   * // private function; wired to the add-sound button
   * void addSounds();
   * ```
   */
  async function addSounds(): Promise<void> {
    const picked = await ctx.pickAsset({ kind: "audio", multiple: true });
    if (!picked) return;
    const fresh = picked.filter((id) => !backgroundAudio.some((i) => i.kind === "sound" && i.asset === id));
    if (fresh.length === 0) return;
    setBackgroundAudio([...backgroundAudio, ...fresh.map((asset): BackgroundAudioItem => ({ kind: "sound", asset, gain: BACKGROUND_SOUND_START_GAIN }))]);
  }

  /**
   * Appends a playlist at full volume unless it is on the list already.
   * @param playlist The playlist document id.
   * @example
   * ```
   * // private function; wired to a playlist search hit
   * addPlaylist("pl1");
   * ```
   */
  function addPlaylist(playlist: string): void {
    if (backgroundAudio.some((i) => i.kind === "playlist" && i.playlist === playlist)) return;
    setBackgroundAudio([...backgroundAudio, { kind: "playlist", playlist, gain: 1 }]);
  }

  /**
   * Sets one item's volume.
   * @param index The item's position on the list.
   * @param gain The new volume, `0..=1`.
   * @example
   * ```
   * // private function; wired to an item's volume slider
   * setItemGain(0, 0.4);
   * ```
   */
  function setItemGain(index: number, gain: number): void {
    setBackgroundAudio(backgroundAudio.map((item, i) => (i === index ? { ...item, gain } : item)));
  }

  /**
   * Removes one item from the list.
   * @param index The item's position on the list.
   * @example
   * ```
   * // private function; wired to an item's remove button
   * removeItem(0);
   * ```
   */
  function removeItem(index: number): void {
    setBackgroundAudio(backgroundAudio.filter((_, i) => i !== index));
  }

  // Sound names come from the world's asset list, fetched again when the list changes so a freshly
  // picked sound is named too.
  // `assetNames` is `null` until a load succeeds. `askedFor` holds the sounds that were on the list
  // when the load behind `assetNames` started: only those can be reported missing, so a sound added
  // since (its load still running or failed) is never reported missing from a list that did not
  // include it.
  let assetNames = $state<Record<string, string> | null>(null);
  let askedFor = $state<ReadonlySet<string>>(new Set());
  $effect(() => {
    void backgroundAudio.length;
    const asked = new Set(backgroundAudio.flatMap((i) => (i.kind === "sound" ? [i.asset] : [])));
    // With no sound on the list there is no name to show, so the asset list is not fetched.
    if (asked.size === 0) return;
    void listAssets(ctx.world).then(
      (all) => {
        assetNames = Object.fromEntries(all.map((a) => [a.id, a.original_name]));
        askedFor = asked;
      },
      () => undefined,
    );
  });

  /**
   * The name shown for a list item: the sound's file name or the playlist's name, or the translated
   * "missing" text when the asset or playlist no longer exists. A sound's name is empty until the
   * asset list that includes it has loaded.
   * @param item The list item.
   * @returns The display name.
   * @example
   * ```
   * // private function; not part of the public API
   * itemName({ kind: "playlist", playlist: "pl1", gain: 1 }); // "Tavern Loop"
   * ```
   */
  function itemName(item: BackgroundAudioItem): string {
    subscribe();
    const name = item.kind === "sound" ? assetNames?.[item.asset] : ctx.documents.get(item.playlist)?.name;
    if (name === undefined && item.kind === "sound" && !askedFor.has(item.asset)) return "";
    return name ?? ctx.t("gameSettings.scene.backgroundAudioMissing");
  }

  /**
   * Asks the GM to confirm, then wipes the scene's explored fog for every player; the wipe cannot be
   * undone, so a stray click must not trigger it.
   * @returns Resolves once the dialog is answered and, when confirmed, the reset is sent.
   * @example
   * ```
   * // private function; wired to the reset-explored-fog button
   * void confirmResetExploredFog();
   * ```
   */
  async function confirmResetExploredFog(): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "gameSettings.scene.resetExploredFogTitle",
      messageKey: "gameSettings.scene.resetExploredFogConfirm",
      confirmLabelKey: "gameSettings.scene.resetExploredFog",
      cancelLabelKey: "gameSettings.scene.resetExploredFogCancel",
      danger: true,
    });
    if (confirmed) ctx.resetExploredFog(scene.id);
  }

  // Background playlist search: a live search scoped to the playlist doc type.
  let playlistQuery = $state("");
  let playlistHits = $state<WireDocument[]>([]);
  $effect(() => {
    const q = playlistQuery.trim();
    if (!q) {
      playlistHits = [];
      return;
    }
    let handle: SubscriptionHandle | null = null;
    let cancelled = false;
    void ctx
      .searchDocuments(q, { limit: 10, docTypes: [PLAYLIST_DOC_TYPE] }, (hits: WireSearchHit[]) => {
        if (cancelled) return;
        playlistHits = hits.map((h) => h.document);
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

  const ON_OFF: SelectOption[] = [INHERIT, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }];
  const env = $derived(ssys.lighting?.environment ?? null);
</script>

<!-- One inherit row: an empty value means "not overridden"; its reset arrow writes null so the field
     falls back to the world default (resolveSceneSettings reads each field with ??). -->
{#snippet inheritRow(labelKey: string, path: string, setting: SettingPath, current: unknown, options: SelectOption[], shown: string, parse: (picked: string) => unknown, hintKey?: string)}
  <SettingsRow label={ctx.t(labelKey)} description={describe(hintKey, setting, current)} changed={current != null} onreset={() => setScene(path, current ?? null, null)}>
    <Select label={ctx.t(labelKey)} {options} value={shown} onchange={(picked) => setScene(path, current ?? null, picked === "" ? null : parse(picked))} />
  </SettingsRow>
{/snippet}
{#snippet boolRow(labelKey: string, path: string, setting: SettingPath, current: boolean | null | undefined)}
  {@render inheritRow(labelKey, path, setting, current, ON_OFF, current == null ? "" : current ? "true" : "false", (picked) => picked === "true")}
{/snippet}
{#snippet enumRow(labelKey: string, path: string, setting: SettingPath, current: string | null | undefined, options: SelectOption[], hintKey?: string)}
  {@render inheritRow(labelKey, path, setting, current, [INHERIT, ...options], current ?? "", (picked) => picked, hintKey)}
{/snippet}

{#if scenes.length > 1}
  <SettingsRow label={ctx.t("gameSettings.scene.pick")}>
    <Select
      label={ctx.t("gameSettings.scene.pick")}
      options={scenes.map((s, i) => ({ value: s.id, label: sceneDisplayName(s.name, i, ctx.t) }))}
      value={scene.id}
      onchange={(picked) => onpick(picked)}
    />
  </SettingsRow>
{/if}

{@render enumRow("gameSettings.scene.movementRestriction", "/engine/vision/movementRestriction", "scene.movementRestriction", ssys.vision?.movementRestriction, MOVEMENT.map((m) => ({ value: m, label: ctx.t(MOVEMENT_LABEL[m]) })), "gameSettings.movementRestrictionHint")}
{@render enumRow("gameSettings.scene.movementModel", "/engine/vision/movementModel", "scene.movementModel", ssys.vision?.movementModel, MOVEMENT_MODEL.map((m) => ({ value: m, label: ctx.t(MOVEMENT_MODEL_LABEL[m]) })))}
{@render enumRow("gameSettings.scene.fogPooling", "/engine/vision/fogPooling", "scene.fogPooling", ssys.vision?.fogPooling, FOG_POOLING.map((f) => ({ value: f, label: f === "individual" ? ctx.t("gameSettings.fogPoolingIndividual") : ctx.t("gameSettings.fogPoolingShared") })))}
{@render boolRow("gameSettings.scene.autoRotateTokens", "/engine/vision/autoRotateTokens", "scene.autoRotateTokens", ssys.vision?.autoRotateTokens)}
{@render boolRow("gameSettings.scene.facingVision", "/engine/vision/facingVision", "scene.facingVision", ssys.vision?.facingVision)}
{@render enumRow("gameSettings.scene.facingTurnRule", "/engine/vision/facingTurnRule", "scene.facingTurnRule", ssys.vision?.facingTurnRule, FACING_TURN_RULE.map((r) => ({ value: r, label: r === "free" ? ctx.t("gameSettings.facingTurnRuleFree") : ctx.t("gameSettings.facingTurnRuleOwnTurn") })))}
{@render boolRow("gameSettings.scene.losRestriction", "/engine/vision/losRestriction", "scene.losRestriction", ssys.vision?.losRestriction)}
{@render boolRow("gameSettings.scene.fog", "/engine/vision/fog", "scene.fog", ssys.vision?.fog)}

<SettingsRow label={ctx.t("gameSettings.scene.exploredFog")}>
  <button type="button" data-testid="reset-explored-fog" onclick={() => void confirmResetExploredFog()}>
    {ctx.t("gameSettings.scene.resetExploredFog")}
  </button>
</SettingsRow>

{@render boolRow("gameSettings.scene.observerVision", "/engine/vision/observerVision", "scene.observerVision", ssys.vision?.observerVision)}
{@render boolRow("gameSettings.scene.lightingEnabled", "/engine/lighting/enabled", "scene.lightingEnabled", ssys.lighting?.enabled)}
{@render enumRow("gameSettings.scene.lightMode", "/engine/lighting/mode", "scene.lightMode", ssys.lighting?.mode, LIGHTMODE.map((m) => ({ value: m, label: ctx.t(LIGHTMODE_LABEL[m]) })))}

<!-- Environment light: a select gates the colour and intensity rows. Choosing override seeds the
     built-in default (cloned: DEFAULT_WORLD_SETTINGS is deep-frozen); inherit writes null. -->
<SettingsRow
  label={ctx.t("gameSettings.scene.environment")}
  description={describe(undefined, "scene.environment", env)}
  changed={env != null}
  onreset={() => setScene("/engine/lighting/environment", env === null ? null : { ...env }, null)}
>
  <Select
    label={ctx.t("gameSettings.scene.environment")}
    options={[INHERIT, { value: "override", label: ctx.t("gameSettings.enabled") }]}
    value={env != null ? "override" : ""}
    onchange={(picked) => {
      const cur = env === null ? null : { ...env };
      setScene("/engine/lighting/environment", cur, picked === "" ? null : (cur ?? { ...DEFAULT_WORLD_SETTINGS.scene.environment }));
    }}
  />
</SettingsRow>
{#if env != null}
  <SettingsRow label={ctx.t("gameSettings.scene.envColor")}>
    <input
      type="color"
      aria-label={ctx.t("gameSettings.scene.envColor")}
      value={env.color}
      onchange={(e) => setScene("/engine/lighting/environment", { ...env }, { color: (e.currentTarget as HTMLInputElement).value, intensity: env.intensity })}
    />
  </SettingsRow>
  <SettingsRow label={ctx.t("gameSettings.scene.envIntensity")}>
    <input
      type="number" min="0" max="1" step="0.05"
      aria-label={ctx.t("gameSettings.scene.envIntensity")}
      use:saveOnLeave={{ target: scene.id, value: String(env.intensity), save: setEnvIntensity }}
    />
  </SettingsRow>
{/if}

<!-- Grid kind and size are per-scene intrinsic values (there is no world-level grid kind), so they
     are plain values with no inherit state. -->
<SettingsRow label={ctx.t("gameSettings.scene.gridKind")}>
  <Select
    label={ctx.t("gameSettings.scene.gridKind")}
    options={GRID_KIND.map((k) => ({ value: k, label: ctx.t(GRID_KIND_LABEL[k]) }))}
    value={ssys.grid?.kind ?? "square"}
    onchange={(picked) => void setGrid("kind", picked)}
  />
</SettingsRow>
<SettingsRow label={ctx.t("gameSettings.scene.gridSize")}>
  <input
    type="number" min="1" step="1"
    aria-label={ctx.t("gameSettings.scene.gridSize")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.grid?.size ?? 100), save: (id, typed) => void setGrid("size", Number(typed), id) }}
  />
</SettingsRow>
<!-- The picture moves under the fixed grid: offset and scale shift only the background. -->
<SettingsRow
  label={ctx.t("gameSettings.scene.mapOffsetX")}
  changed={(ssys.backgroundOffset?.x ?? 0) !== 0}
  onreset={() => setOffset("x", 0)}
>
  <input
    type="number" step="1"
    aria-label={ctx.t("gameSettings.scene.mapOffsetX")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.backgroundOffset?.x ?? 0), save: (id, typed) => setOffset("x", Number(typed), id) }}
  />
</SettingsRow>
<SettingsRow
  label={ctx.t("gameSettings.scene.mapOffsetY")}
  changed={(ssys.backgroundOffset?.y ?? 0) !== 0}
  onreset={() => setOffset("y", 0)}
>
  <input
    type="number" step="1"
    aria-label={ctx.t("gameSettings.scene.mapOffsetY")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.backgroundOffset?.y ?? 0), save: (id, typed) => setOffset("y", Number(typed), id) }}
  />
</SettingsRow>
<SettingsRow
  label={ctx.t("gameSettings.scene.mapScale")}
  changed={ssys.backgroundScale != null}
  onreset={() => setScene("/engine/backgroundScale", ssys.backgroundScale ?? null, null)}
>
  <input
    type="number" min="0.1" max="10" step="0.05"
    aria-label={ctx.t("gameSettings.scene.mapScale")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.backgroundScale ?? 1), save: (id, typed) => setScene("/engine/backgroundScale", bodyOf(id)?.backgroundScale ?? null, Number(typed), id) }}
  />
</SettingsRow>
<SettingsRow
  label={ctx.t("gameSettings.scene.gridOpacity")}
  changed={ssys.grid?.opacity != null}
  onreset={() => setScene("/engine/grid/opacity", ssys.grid?.opacity ?? null, null)}
>
  <input
    type="range" min="0" max="1" step="0.05"
    aria-label={ctx.t("gameSettings.scene.gridOpacity")}
    value={ssys.grid?.opacity ?? 0.5}
    onchange={(e) => setScene("/engine/grid/opacity", ssys.grid?.opacity ?? null, Number((e.currentTarget as HTMLInputElement).value))}
  />
</SettingsRow>
<SettingsRow label={ctx.t("gameSettings.scene.editGrid")}>
  <!-- The button drops focus after starting the mode: Enter on a focused button activates it, so the mode's Enter (keep) would otherwise re-press this button. -->
  <button
    type="button"
    onclick={(e) => {
      ctx.scene.requestTool("grid");
      (e.currentTarget as HTMLButtonElement).blur();
    }}
  >{ctx.t("gameSettings.scene.editGrid")}</button>
</SettingsRow>
<SettingsRow
  label={ctx.t("gameSettings.scene.distancePerCell")}
  changed={ssys.grid?.distance != null}
  onreset={() => setScene("/engine/grid/distance", ssys.grid?.distance ?? null, null)}
>
  <input
    type="number" min="0" step="0.5"
    aria-label={ctx.t("gameSettings.scene.distancePerCell")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.grid?.distance?.perCell ?? ""), save: setDistancePerCell }}
  />
</SettingsRow>
<SettingsRow label={ctx.t("gameSettings.scene.distanceUnit")}>
  <input
    type="text"
    aria-label={ctx.t("gameSettings.scene.distanceUnit")}
    value={ssys.grid?.distance?.unit ?? ""}
    onchange={(e) => setScene("/engine/grid/distance", ssys.grid?.distance ?? null, {
      perCell: ssys.grid?.distance?.perCell ?? 5,
      unit: (e.currentTarget as HTMLInputElement).value,
    })}
  />
</SettingsRow>

<CombatSceneOverrides {scene} {ssys} {setScene} />

<SettingsRow label={ctx.t("gameSettings.scene.boundsWidth")}>
  <input
    type="number" min="1" step="1"
    aria-label={ctx.t("gameSettings.scene.boundsWidth")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.bounds?.width ?? DEFAULT_SCENE_BOUNDS.width), save: (id, typed) => setBounds("width", Number(typed), id) }}
  />
</SettingsRow>
<SettingsRow label={ctx.t("gameSettings.scene.boundsHeight")}>
  <input
    type="number" min="1" step="1"
    aria-label={ctx.t("gameSettings.scene.boundsHeight")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.bounds?.height ?? DEFAULT_SCENE_BOUNDS.height), save: (id, typed) => setBounds("height", Number(typed), id) }}
  />
</SettingsRow>
<!-- Scene margin: grid cells added on every side of the authored rectangle; 0 = none. -->
<SettingsRow label={ctx.t("gameSettings.scene.padding")}>
  <input
    type="number" min="0" max={MAX_SCENE_PADDING_CELLS} step="1"
    aria-label={ctx.t("gameSettings.scene.padding")}
    use:saveOnLeave={{ target: scene.id, value: String(ssys.padding ?? 0), save: (id, typed) => setScene("/engine/padding", bodyOf(id)?.padding ?? null, Number(typed), id) }}
  />
</SettingsRow>
<!-- Whether players see this scene's wall lines; off by default. -->
<SettingsRow label={ctx.t("gameSettings.scene.walls")}>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.scene.walls")}
    checked={ssys.wallsVisible === true}
    onchange={(e) => setScene("/engine/wallsVisible", ssys.wallsVisible ?? null, (e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<div class="background-audio">
  <h4 class="group-title">{ctx.t("gameSettings.scene.backgroundAudioTitle")}</h4>
  <ul class="items">
    {#each backgroundAudio as item, index (item.kind === "sound" ? "s" + item.asset : "p" + item.playlist)}
      {@const name = itemName(item)}
      <li class="item">
        <span class="kind">{ctx.t(item.kind === "sound" ? "gameSettings.scene.backgroundAudioSound" : "gameSettings.scene.backgroundAudioPlaylist")}</span>
        <span class="name" title={name}>{name}</span>
        <input
          type="range" min="0" max="1" step="0.05"
          aria-label={ctx.t("gameSettings.scene.backgroundAudioGain", { name })}
          value={item.gain}
          onchange={(e) => setItemGain(index, Number((e.currentTarget as HTMLInputElement).value))}
        />
        <output>{Math.round(item.gain * 100)}%</output>
        <button type="button" aria-label={ctx.t("gameSettings.scene.backgroundAudioRemove", { name })} onclick={() => removeItem(index)}>
          {ctx.t("gameSettings.scene.backgroundAudioRemoveShort")}
        </button>
      </li>
    {/each}
  </ul>
  <button type="button" onclick={() => void addSounds()}>{ctx.t("gameSettings.scene.backgroundAudioAddSound")}</button>
  <input
    type="search"
    aria-label={ctx.t("gameSettings.scene.backgroundAudioSearch")}
    placeholder={ctx.t("gameSettings.scene.backgroundAudioSearch")}
    bind:value={playlistQuery}
  />
  <ul>
    {#each playlistHits as hit (hit.id)}
      <li>
        <button type="button" onclick={() => { addPlaylist(hit.id); playlistQuery = ""; }}>
          {hit.name ?? hit.id}
        </button>
      </li>
    {/each}
  </ul>
</div>

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])),
  button {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  .background-audio {
    display: grid;
    gap: var(--gap-row);
    justify-items: start;
  }
  .background-audio :where(h4, ul) {
    margin: 0;
  }
  ul {
    padding: 0;
    list-style: none;
  }
  .items {
    display: grid;
    gap: var(--gap-row);
    width: 100%;
  }
  // Each item wraps onto a second line on a narrow panel: the name takes a full line, the volume
  // and the remove button share the next.
  .item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .kind {
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
  .name {
    flex: 1 1 8rem;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item input[type="range"] {
    flex: 1 1 8rem;
  }
  .group-title {
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
</style>
