<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, Select, SettingsRow, TextBox, saveOnLeave } from "@shadowcat/ui-kit";
  import {
    resolveGradation,
    VISION_TREATMENT_CONTRACT,
    type LightGradationEngine, type VisionModesEngine, type VisionMode, type RenderHint, type Perception, type SettingPath, type WireDocument,
  } from "@shadowcat/core";
  import { FOG_POOLING, isChanged, type WorldDefaultsProps } from "./worldDefaults";

  const { ws, wsys, set, prov, resetToSystem }: WorldDefaultsProps = $props();
  const ctx = getAppContext();

  // Reactive subscription: calling subscribe() inside a $derived registers a dependency on the
  // document store so reads re-evaluate after the resync stream populates it post-mount.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /**
   * Whether a setting's reset arrow shows.
   * @param path The setting to test.
   * @returns `true` when the world value differs from the default a reset restores.
   * @example
   * ```
   * // private helper; not part of the public API
   * changed("scene.fogPooling");
   * ```
   */
  function changed(path: SettingPath): boolean {
    return isChanged(prov(path));
  }

  const lgDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("light-gradation")[0];
  });
  const lgsys = $derived.by((): LightGradationEngine | undefined => lgDoc?.engine as LightGradationEngine | undefined);

  const vmDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("vision-modes")[0];
  });
  const vmsys = $derived.by((): VisionModesEngine | undefined => vmDoc?.engine as VisionModesEngine | undefined);

  const PERCEPTIONS: Perception[] = ["terrain", "creatures"];

  // The vision-mode floor dropdown derives from the RESOLVED gradation (the same read the
  // server's floor resolution applies), never a hardcoded band list — a band add/remove in the
  // gradation editor below is immediately visible here.
  const floorOptions = $derived.by((): string[] => {
    subscribe();
    return resolveGradation(ctx.documents).map((b) => b.name);
  });

  /**
   * Append a gradation band with a unique default name. Whole-array write at `/engine/bands`
   * (the array is one value; a positional insert would depend on nested-pointer semantics the
   * whole-array replace sidesteps). `old` is the raw stored (unsorted) band array.
   * @example
   * ```
   * // private function; not part of the public API — wired to the gradation add button
   * addBand();
   * ```
   */
  function addBand(): void {
    if (!lgDoc || !lgsys) return;
    let n = 1;
    while (lgsys.bands.some((b) => b.name === `band-${n}`)) n++;
    set(lgDoc.id, "/engine/bands", lgsys.bands, [...lgsys.bands, { name: `band-${n}`, minIllumination: 0.5 }]);
  }

  /**
   * Remove the gradation band at stored-array index `i` (whole-array replace, same rationale
   * as `addBand`). Band NAMES are the reference key for `VisionMode.illuminationFloor`, so
   * bands are deliberately not renamable here — a silent rename would strand every mode floor
   * pointing at the old name; removing a referenced band leaves the floor select showing the
   * raw stored name (fail-visible, never silently retargeted).
   * @param i The band's index in the raw stored (unsorted) array.
   * @example
   * ```
   * // private function; not part of the public API — wired to each band's remove button
   * removeBand(0);
   * ```
   */
  function removeBand(i: number): void {
    if (!lgDoc || !lgsys) return;
    set(lgDoc.id, "/engine/bands", lgsys.bands, lgsys.bands.filter((_, j) => j !== i));
  }

    /**
   * Commit a band's typed floor. The band is found by its name, so a band removed meanwhile takes
   * no write.
   * @param name The band's name.
   * @param raw The number field's text.
   * @example
   * ```
   * // private function; not part of the public API — wired to each band's number field
   * commitBandFloor("dim", "0.4");
   * ```
   */
  function commitBandFloor(name: string, raw: string): void {
    const i = lgsys?.bands.findIndex((b) => b.name === name) ?? -1;
    if (!lgDoc || !lgsys || i < 0) return;
    set(lgDoc.id, `/engine/bands/${i}/minIllumination`, lgsys.bands[i].minIllumination, Number(raw));
  }

  /**
   * Commit a mode's typed default range; a mode removed meanwhile takes no write.
   * @param id The mode's registry id.
   * @param raw The number field's text.
   * @example
   * ```
   * // private function; not part of the public API — wired to each mode's range field
   * commitModeRange("darkvision", "12");
   * ```
   */
  function commitModeRange(id: string, raw: string): void {
    const mode = vmsys?.modes[id];
    if (!vmDoc || !mode) return;
    set(vmDoc.id, `/engine/modes/${id}/defaultRange`, mode.defaultRange, Number(raw));
  }

  /**
   * Commit a colour wash's typed opacity, ignoring text that is not a number.
   * @param id The mode's registry id.
   * @param raw The number field's text.
   * @example
   * ```
   * // private function; not part of the public API — wired to the opacity field
   * commitWashOpacity("darkvision", "0.5");
   * ```
   */
  function commitWashOpacity(id: string, raw: string): void {
    const opacity = Number(raw);
    if (Number.isFinite(opacity)) patchModeRenderHint(id, { opacity });
  }

  /**
   * Add a vision mode under a fresh `custom-N` id (the map key is the stable id that
   * `VisionAssignment.mode` references; the display name starts equal to the id and is
   * editable in the row). The new mode seeds as a terrain sense whose floor is the DARKEST
   * resolved band (`resolveGradation` sorts brightest-first). Written as a single-key create
   * at `/engine/modes/<id>` (`old: null`), the same set_pointer map-creation the dice
   * channel-override editor uses.
   * @example
   * ```
   * // private function; not part of the public API — wired to the vision-mode add button
   * addVisionMode();
   * ```
   */
  function addVisionMode(): void {
    if (!vmDoc || !vmsys) return;
    let n = 1;
    while (vmsys.modes[`custom-${n}`]) n++;
    const id = `custom-${n}`;
    const mode: VisionMode = {
      id,
      name: id,
      illuminationFloor: floorOptions[floorOptions.length - 1] ?? "dark",
      defaultRange: 12,
      perceives: "terrain",
      requiresLos: true,
      renderHint: null,
    };
    set(vmDoc.id, `/engine/modes/${id}`, null, mode);
  }

  /**
   * Remove a vision mode by id: whole-map replace at `/engine/modes` minus the key (the same
   * removal shape the dice channel-override editor uses — set_pointer has no map-key removal).
   * Assignments referencing the removed id dangle harmlessly: the sense resolver ignores an
   * unknown mode id, and the assignment editors show the raw id (fail-visible).
   * @param id The mode's registry id (its `modes` map key).
   * @example
   * ```
   * // private function; not part of the public API — wired to each mode's remove button
   * removeVisionMode("tremorsense");
   * ```
   */
  function removeVisionMode(id: string): void {
    if (!vmDoc || !vmsys) return;
    const next = { ...vmsys.modes };
    delete next[id];
    set(vmDoc.id, "/engine/modes", vmsys.modes, next);
  }

  /**
   * Commit a mode's display name edit; a blank name is ignored (a nameless row would be
   * unidentifiable in every select that lists modes by name).
   * @param id The mode's registry id.
   * @param raw The name input's raw string value.
   * @example
   * ```
   * // private function; not part of the public API — wired to each mode's name input
   * commitModeName("darkvision", "Darkvision (60 ft)");
   * ```
   */
  function commitModeName(id: string, raw: string): void {
    const mode = vmsys?.modes[id];
    if (!vmDoc || !mode) return;
    const name = raw.trim();
    if (name === "" || name === mode.name) return;
    set(vmDoc.id, `/engine/modes/${id}/name`, mode.name, name);
  }

  // `ContributionRegistry` is not a Svelte store: reading `subscribeContributions()` inside the
  // `$derived` re-runs it when a module registers or unregisters a treatment while the panel is
  // mounted (a live module enable), the same bridge `Surface` uses.
  const subscribeContributions = createSubscriber((update) => ctx.contributions.subscribe(update));

  /** The treatment names modules registered under `VISION_TREATMENT_CONTRACT`, in contribution
   * order: the names a `custom` render hint can resolve. */
  const treatmentKinds = $derived.by(() => {
    subscribeContributions();
    return ctx.contributions.contributionsFor(VISION_TREATMENT_CONTRACT).flatMap((c) => (c.visionTreatment ? [c.visionTreatment.kind] : []));
  });

  /** Mode ids whose params JSON textarea currently holds text that does not parse. */
  let paramsInvalid = $state<Record<string, boolean>>({});

  /**
   * The select value a render hint shows: a stored `none` hint and an absent hint both read as
   * the empty "no treatment" option.
   * @param hint The mode's stored render hint.
   * @returns The hint's kind, or `""` for none.
   * @example
   * ```
   * // private function; not part of the public API — drives each mode's render-hint select
   * hintKind({ kind: "desaturate" }); // "desaturate"
   * ```
   */
  function hintKind(hint: RenderHint | null | undefined): RenderHint["kind"] | "" {
    return !hint || hint.kind === "none" ? "" : hint.kind;
  }

  /**
   * Switch a mode's render hint to another kind, writing the whole hint at
   * `/engine/modes/<id>/renderHint` with that kind's defaults (`""` writes `null`). A `custom`
   * hint starts on the first registered treatment, since the server refuses an empty name.
   * @param id The mode's registry id.
   * @param kind The chosen kind, or `""` for no treatment.
   * @example
   * ```
   * // private function; not part of the public API — wired to each mode's render-hint select
   * commitModeRenderHintKind("darkvision", "outline");
   * ```
   */
  function commitModeRenderHintKind(id: string, kind: string): void {
    const mode = vmsys?.modes[id];
    if (!vmDoc || !mode || kind === hintKind(mode.renderHint)) return;
    let next: RenderHint | null;
    switch (kind) {
      case "desaturate": next = { kind: "desaturate" }; break;
      case "colorWash": next = { kind: "colorWash", color: "#808080", opacity: 0.25 }; break;
      case "outline": next = { kind: "outline", color: "#ffffff" }; break;
      case "custom": next = { kind: "custom", treatment: treatmentKinds[0] ?? "", params: null }; break;
      default: next = null;
    }
    paramsInvalid[id] = false;
    set(vmDoc.id, `/engine/modes/${id}/renderHint`, mode.renderHint ?? null, next);
  }

  /**
   * Write one field of a mode's current render hint, replacing the whole hint.
   * @param id The mode's registry id.
   * @param patch The hint fields to change.
   * @example
   * ```
   * // private function; not part of the public API — wired to each hint sub-control
   * patchModeRenderHint("darkvision", { color: "#ff0000" });
   * ```
   */
  function patchModeRenderHint(id: string, patch: Record<string, unknown>): void {
    const mode = vmsys?.modes[id];
    if (!vmDoc || !mode?.renderHint) return;
    set(vmDoc.id, `/engine/modes/${id}/renderHint`, mode.renderHint, { ...mode.renderHint, ...patch });
  }

  /**
   * Commit a `custom` hint's treatment name; a blank name is ignored (the server refuses it).
   * @param id The mode's registry id.
   * @param raw The treatment input's raw string value.
   * @example
   * ```
   * // private function; not part of the public API — wired to the treatment input
   * commitHintTreatment("custom-1", "blood-sense");
   * ```
   */
  function commitHintTreatment(id: string, raw: string): void {
    const treatment = raw.trim();
    if (treatment === "") return;
    patchModeRenderHint(id, { treatment });
  }

  /**
   * Commit a `custom` hint's opaque params from JSON text. Text that does not parse writes
   * nothing and flags the textarea invalid; the engine never interprets the payload, so the
   * registering module owns its shape.
   * @param id The mode's registry id.
   * @param raw The params textarea's raw text; blank means `null`.
   * @example
   * ```
   * // private function; not part of the public API — wired to the params textarea
   * commitHintParams("custom-1", '{"strength":2}');
   * ```
   */
  function commitHintParams(id: string, raw: string): void {
    let params: unknown = null;
    if (raw.trim() !== "") {
      try {
        params = JSON.parse(raw);
      } catch {
        paramsInvalid[id] = true;
        return;
      }
    }
    paramsInvalid[id] = false;
    patchModeRenderHint(id, { params });
  }
</script>

<SettingsRow
  label={ctx.t("gameSettings.fogPooling")}
  changed={changed("scene.fogPooling")}
  onreset={() => resetToSystem("scene.fogPooling", wsys.scene?.fogPooling)}
>
  <Select
    label={ctx.t("gameSettings.fogPooling")}
    options={[...FOG_POOLING.map((f) => ({ value: f, label: f === "individual" ? ctx.t("gameSettings.fogPoolingIndividual") : ctx.t("gameSettings.fogPoolingShared") }))]}
    value={prov("scene.fogPooling").value as string}
    onchange={(picked) => set(ws.id, "/engine/scene/fogPooling", wsys.scene?.fogPooling, picked)}
  />
</SettingsRow>

{#if lgsys && lgDoc}
  <!-- Gradation band editors: one numeric threshold input + one remove button per band.
       JSON-pointer paths: /engine/bands/<i>/minIllumination; add/remove write the WHOLE
       /engine/bands array. Band names are reference keys (VisionMode.illuminationFloor
       names a band), so they are displayed but never editable here. -->
  <fieldset>
    <legend>{ctx.t("gameSettings.gradation")}</legend>
    {#each lgsys.bands as band, i (band.name)}
      <SettingsRow label={band.name}>
        <input
          type="number" min="0" max="1" step="0.01"
          aria-label={ctx.t("gameSettings.gradationFloorFor", { band: band.name })}
          use:saveOnLeave={{ target: lgDoc.id, value: String(band.minIllumination), save: (_, typed) => commitBandFloor(band.name, typed) }}
        />
        <button type="button" class="btn-danger" aria-label={ctx.t("gameSettings.gradationRemoveFor", { band: band.name })}
          onclick={() => removeBand(i)}>{ctx.t("gameSettings.gradationRemove")}</button>
      </SettingsRow>
    {/each}
    <button type="button" aria-label={ctx.t("gameSettings.gradationAdd")}
      onclick={addBand}>{ctx.t("gameSettings.gradationAdd")}</button>
  </fieldset>
{/if}

{#if vmsys && vmDoc}
    <!-- Vision-mode editors: one row per mode — name, what it perceives, LOS requirement,
         render hint, illumination floor (options derive from the resolved gradation), default
         range, remove. The add button creates a `custom-N` mode.
         JSON-pointer paths: /engine/modes/<id>/<field>; removal replaces the whole
         /engine/modes map. The mode id is the map key and never editable (assignments
         reference it); the display name is. -->
    <fieldset>
      <legend>{ctx.t("gameSettings.visionModes")}</legend>
      {#each Object.values(vmsys.modes) as mode (mode.id)}
        <div class="mode" role="group" aria-label={mode.name}>
          <SettingsRow label={ctx.t("gameSettings.visionModeName")}>
            <input
              type="text"
              aria-label={ctx.t("gameSettings.visionModeNameFor", { id: mode.id })}
              value={mode.name}
              onchange={(e) => commitModeName(mode.id, (e.currentTarget as HTMLInputElement).value)}
            />
          </SettingsRow>
          <!-- `?? "terrain"`: a mode entry that lacks `perceives`
               reads `undefined` at runtime (the generated TS type declares the field
               non-optional, so a missing field is invisible to the compiler) while the
               server resolves it as the `terrain` serde default — display THAT. The write's
               `old` still passes the raw stored value (`set` coalesces absent to null). -->
          <SettingsRow label={ctx.t("gameSettings.visionModePerceives")}>
            <Select
              label={ctx.t("gameSettings.visionModePerceivesFor", { id: mode.id })}
              options={[...PERCEPTIONS.map((p) => ({ value: p, label: p === "terrain" ? ctx.t("gameSettings.perceivesTerrain") : ctx.t("gameSettings.perceivesCreatures") }))]}
              value={mode.perceives ?? "terrain"}
              onchange={(picked) => set(vmDoc.id, `/engine/modes/${mode.id}/perceives`, mode.perceives, picked)}
            />
          </SettingsRow>
          <!-- `?? true`: same missing-field read as `perceives` above — the server resolves an
               absent `requiresLos` as `true`, so the checkbox must display checked, not
               blank, for a mode entry that lacks the field. -->
          <SettingsRow label={ctx.t("gameSettings.visionModeRequiresLos")}>
            <input
              type="checkbox"
              aria-label={ctx.t("gameSettings.visionModeRequiresLosFor", { id: mode.id })}
              checked={mode.requiresLos ?? true}
              onchange={(e) => set(vmDoc.id, `/engine/modes/${mode.id}/requiresLos`, mode.requiresLos, (e.currentTarget as HTMLInputElement).checked)}
            />
          </SettingsRow>
          <SettingsRow label={ctx.t("gameSettings.visionModeRenderHint")}>
            <Select
              label={ctx.t("gameSettings.visionModeRenderHintFor", { id: mode.id })}
              options={[{ value: "", label: ctx.t("gameSettings.renderHintNone") }, { value: "desaturate", label: ctx.t("gameSettings.renderHintDesaturate") }, { value: "colorWash", label: ctx.t("gameSettings.renderHintColorWash") }, { value: "outline", label: ctx.t("gameSettings.renderHintOutline") }, ...(treatmentKinds.length > 0 || mode.renderHint?.kind === "custom" ? [{ value: "custom", label: ctx.t("gameSettings.renderHintCustom") }] : [])]}
              value={hintKind(mode.renderHint)}
              onchange={(picked) => commitModeRenderHintKind(mode.id, picked)}
            />
          </SettingsRow>
          {#if mode.renderHint?.kind === "colorWash" || mode.renderHint?.kind === "outline"}
            {@const hint = mode.renderHint}
            <SettingsRow label={ctx.t("gameSettings.renderHintColor")}>
              <input
                type="color"
                aria-label={ctx.t("gameSettings.renderHintColorFor", { id: mode.id })}
                value={hint.color}
                onchange={(e) => patchModeRenderHint(mode.id, { color: (e.currentTarget as HTMLInputElement).value })}
              />
            </SettingsRow>
          {/if}
          {#if mode.renderHint?.kind === "colorWash"}
            {@const wash = mode.renderHint}
            <SettingsRow label={ctx.t("gameSettings.renderHintOpacity")}>
              <input
                type="number" min="0" max="1" step="0.05"
                aria-label={ctx.t("gameSettings.renderHintOpacityFor", { id: mode.id })}
                use:saveOnLeave={{ target: `${vmDoc.id}#${mode.id}`, value: String(wash.opacity), save: (_, typed) => commitWashOpacity(mode.id, typed) }}
              />
            </SettingsRow>
          {/if}
          {#if mode.renderHint?.kind === "custom"}
            {@const hint = mode.renderHint}
            <SettingsRow label={ctx.t("gameSettings.renderHintTreatment")}>
              <input
                type="text" list={"treatments-" + mode.id}
                aria-label={ctx.t("gameSettings.renderHintTreatmentFor", { id: mode.id })}
                value={hint.treatment}
                onchange={(e) => commitHintTreatment(mode.id, (e.currentTarget as HTMLInputElement).value)}
              />
              <datalist id={"treatments-" + mode.id}>
                {#each treatmentKinds as k}<option value={k}></option>{/each}
              </datalist>
            </SettingsRow>
            <SettingsRow label={ctx.t("gameSettings.renderHintParams")}>
              <TextBox
                aria-label={ctx.t("gameSettings.renderHintParamsFor", { id: mode.id })}
                aria-invalid={paramsInvalid[mode.id] ? "true" : undefined}
                value={JSON.stringify(hint.params ?? null)}
                onchange={(e) => commitHintParams(mode.id, (e.currentTarget as HTMLTextAreaElement).value)}
              />
            </SettingsRow>
            {#if paramsInvalid[mode.id]}
              <p class="hint" role="alert">{ctx.t("gameSettings.renderHintParamsInvalid")}</p>
            {/if}
          {/if}
          <SettingsRow label={ctx.t("gameSettings.illuminationFloor")}>
            <Select
              label={ctx.t("gameSettings.visionModeFloorFor", { id: mode.id })}
              options={[...floorOptions.map((f) => ({ value: f, label: f })), ...(!floorOptions.includes(mode.illuminationFloor) ? [{ value: mode.illuminationFloor, label: mode.illuminationFloor }] : [])]}
              value={mode.illuminationFloor}
              onchange={(picked) => set(vmDoc.id, `/engine/modes/${mode.id}/illuminationFloor`, mode.illuminationFloor, picked)}
            />
          </SettingsRow>
          <SettingsRow label={ctx.t("gameSettings.visionModeRange")}>
            <input
              type="number" min="0" step="1"
              aria-label={ctx.t("gameSettings.visionModeRangeFor", { id: mode.id })}
              use:saveOnLeave={{ target: `${vmDoc.id}#${mode.id}`, value: String(mode.defaultRange), save: (_, typed) => commitModeRange(mode.id, typed) }}
            />
          </SettingsRow>
          <button type="button" class="btn-danger" aria-label={ctx.t("gameSettings.visionModeRemoveFor", { id: mode.id })}
            onclick={() => removeVisionMode(mode.id)}>{ctx.t("gameSettings.visionModeRemove")}</button>
        </div>
      {/each}
      <button type="button" aria-label={ctx.t("gameSettings.visionModeAdd")}
        onclick={addVisionMode}>{ctx.t("gameSettings.visionModeAdd")}</button>
    </fieldset>
{/if}

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])),
  button {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  fieldset {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap-row);
    justify-items: start;
  }
  fieldset > :global(.sc-settings-row) {
    justify-self: stretch;
  }
  .hint {
    margin: 0;
  }
  /* One mode: its rows stack full width and the remove button sits below them. */
  .mode {
    display: grid;
    justify-items: start;
    gap: var(--gap-row);
    width: 100%;
    padding-block-end: var(--gap-row);
    border-block-end: 1px solid var(--border);
    > :global(.sc-settings-row) {
      justify-self: stretch;
    }
  }
  .mode :where(input[type="text"], input[type="number"]),
  .mode :global(.sc-textbox) {
    min-width: 0;
    max-width: 100%;
  }
</style>
