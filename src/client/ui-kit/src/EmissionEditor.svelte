<script lang="ts">
  import type { Asset } from "@shadowcat/types";
  import { listAssets, type AuraEmission, type SoundEmission, type VfxEmission, type VfxAnchor } from "@shadowcat/core";
  import { getAppContext } from "./appContext";
  import Select from "./Select.svelte";
  import { saveOnLeave } from "./saveOnLeave";

  const ctx = getAppContext();
  const t = ctx.t;

  let {
    target,
    aura,
    sound,
    vfx,
    onAura,
    onSound,
    onVfx,
    disabled = false,
  }: {
    /** The id of the document whose emissions these are. */
    target: string;
    /** The current aura emission, or `null` for none (the section renders collapsed). */
    aura: AuraEmission | null;
    /** The current sound emission, or `null` for none. */
    sound: SoundEmission | null;
    /** The current VFX emission, or `null` for none. */
    vfx: VfxEmission | null;
    /** Called on every aura edit with the edited document and a change to apply to its stored
     * aura (`null` = none). A typed field may be saved after another document is shown. */
    onAura: (target: string, change: (now: AuraEmission | null) => AuraEmission | null) => void;
    /** The sound counterpart of `onAura`. */
    onSound: (target: string, change: (now: SoundEmission | null) => SoundEmission | null) => void;
    /** The VFX counterpart of `onAura`. */
    onVfx: (target: string, change: (now: VfxEmission | null) => VfxEmission | null) => void;
    /** Disables every control this component renders. A wrapping `<fieldset disabled>`
     * cascades to descendant form controls per the HTML spec, but jsdom's test environment
     * does not honor that cascade — callers that need disabled-state coverage in tests
     * (e.g. `ActorSheet`) pass this explicitly rather than relying on the fieldset alone. */
    disabled?: boolean;
  } = $props();

  let audioAssets = $state<Asset[]>([]);
  let visualAssets = $state<Asset[]>([]);
  /** "VFX only" narrowing for the VFX section's asset `<select>` (default off — the `vfx`
   * tag is a browsing aid, never a gate: an untagged animated asset stays a valid pick). */
  let vfxOnly = $state(false);
  /** The VFX section's option list: tag-narrowed when `vfxOnly` is checked, the full visual
   * list otherwise (`visualAssets` itself stays untouched for the sound section and the
   * unfiltered fallback). */
  const vfxOptions = $derived(vfxOnly ? visualAssets.filter((a) => a.tags.includes("vfx")) : visualAssets);

  /**
   * Refetches the world's assets into the two picker lists — `audio/*` for the sound section,
   * `image/*` + `video/*` for the VFX section. Same load/reconcile pattern as
   * `VisualKindEditor`'s `refreshAssets`.
   * @returns Nothing; assigns the component's own `$state` lists.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the `$effect` below
   * refreshAssets();
   * ```
   */
  function refreshAssets(): void {
    void listAssets(ctx.world).then((a) => {
      audioAssets = a.filter((x) => x.content_type.startsWith("audio/"));
      visualAssets = a.filter((x) => x.content_type.startsWith("image/") || x.content_type.startsWith("video/"));
      // Every record carries the true, current version — reconciling on each load self-heals a
      // uuid whose cache-bust state went stale from a missed AssetChanged frame.
      ctx.assets.reconcile(a);
    });
  }
  $effect(() => {
    refreshAssets();
    return ctx.onAssetChanged(refreshAssets);
  });

  /**
   * The payload a section toggles ON to — every field present with a sane default, so a toggled-on
   * emission is always a complete, ingress-valid shape (`asset` stays empty until picked; the
   * server rejects an empty asset id, which the caller surfaces as a rejected intent).
   * @returns A fresh default payload per call (no aliasing between edits).
   * @example
   * ```
   * // private helpers; not part of the public API
   * defaultAura(); // { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true }
   * ```
   */
  function defaultAura(): AuraEmission {
    return { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true };
  }
  /** See `defaultAura` — the sound section's toggle-on payload.
   * @returns A fresh default sound payload per call.
   * @example
   * ```
   * // private helper; not part of the public API
   * defaultSound(); // { asset: "", radius: 5, volume: 0.8, loop: true, enabled: true }
   * ```
   */
  function defaultSound(): SoundEmission {
    return { asset: "", radius: 5, volume: 0.8, loop: true, enabled: true };
  }
  /** See `defaultAura` — the VFX section's toggle-on payload.
   * @returns A fresh default VFX payload per call.
   * @example
   * ```
   * // private helper; not part of the public API
   * defaultVfx(); // { asset: "", anchor: "token", loop: true, enabled: true }
   * ```
   */
  function defaultVfx(): VfxEmission {
    return { asset: "", anchor: "token", loop: true, enabled: true };
  }

  /** Changes some aura fields; a document that has no aura by now keeps none.
   * @param doc The document to change.
   * @param patch The fields to change.
   * @example
   * ```
   * // private helper; wired to the aura controls
   * patchAura("doc-1", { radius: 3 });
   * ```
   */
  function patchAura(doc: string, patch: Partial<AuraEmission>): void {
    onAura(doc, (now) => now && { ...now, ...patch });
  }

  /** The sound counterpart of `patchAura`.
   * @param doc The document to change.
   * @param patch The fields to change.
   * @example
   * ```
   * // private helper; wired to the sound controls
   * patchSound("doc-1", { volume: 0.5 });
   * ```
   */
  function patchSound(doc: string, patch: Partial<SoundEmission>): void {
    onSound(doc, (now) => now && { ...now, ...patch });
  }

  /** The VFX counterpart of `patchAura`.
   * @param doc The document to change.
   * @param patch The fields to change.
   * @example
   * ```
   * // private helper; wired to the VFX controls
   * patchVfx("doc-1", { loop: false });
   * ```
   */
  function patchVfx(doc: string, patch: Partial<VfxEmission>): void {
    onVfx(doc, (now) => now && { ...now, ...patch });
  }
</script>

<div class="emission-editor">
  <label class="emission-toggle">
    <input
      type="checkbox"
      aria-label={t("actors.aura")}
      checked={aura !== null}
      {disabled}
      onchange={(e) => { const on = e.currentTarget.checked; onAura(target, () => (on ? defaultAura() : null)); }}
    />
    {t("actors.aura")}
  </label>
  {#if aura}
    <div class="emission-fields">
      <label>{t("actors.auraColor")}
        <input type="color" aria-label={t("actors.auraColor")} {disabled} use:saveOnLeave={{ target, value: aura.color, onChange: true, save: (doc, typed) => patchAura(doc, { color: typed }) }} />
      </label>
      <label>{t("actors.emissionOpacity")}
        <input type="number" min="0" max="1" step="0.05" aria-label={t("actors.emissionOpacity")} {disabled} use:saveOnLeave={{ target, value: String(aura.opacity), save: (doc, typed) => patchAura(doc, { opacity: Number(typed) }) }} />
      </label>
      <label>{t("actors.auraRadius")}
        <input type="number" min="0" step="0.5" aria-label={t("actors.auraRadius")} {disabled} use:saveOnLeave={{ target, value: String(aura.radius), save: (doc, typed) => patchAura(doc, { radius: Number(typed) }) }} />
      </label>
      <label><input type="checkbox" aria-label={t("actors.emissionEnabled")} checked={aura.enabled} {disabled} onchange={(e) => patchAura(target, { enabled: e.currentTarget.checked })} /> {t("actors.emissionEnabled")}</label>
    </div>
  {/if}

  <label class="emission-toggle">
    <input
      type="checkbox"
      aria-label={t("actors.sound")}
      checked={sound !== null}
      {disabled}
      onchange={(e) => { const on = e.currentTarget.checked; onSound(target, () => (on ? defaultSound() : null)); }}
    />
    {t("actors.sound")}
  </label>
  {#if sound}
    <div class="emission-fields">
      <div class="emission-field">{t("actors.emissionAsset")}
        <Select
          label={t("actors.emissionAsset")}
          options={[{ value: "", label: "—" }, ...audioAssets.map((a) => ({ value: a.id, label: a.original_name }))]}
          value={sound.asset}
          {disabled}
          onchange={(next) => patchSound(target, { asset: next })}
        />
      </div>
      <label>{t("actors.emissionRadius")}
        <input type="number" min="0" step="0.5" aria-label={t("actors.soundRadius")} {disabled} use:saveOnLeave={{ target, value: String(sound.radius), save: (doc, typed) => patchSound(doc, { radius: Number(typed) }) }} />
      </label>
      <label>{t("actors.emissionVolume")}
        <input type="number" min="0" max="100" step="5" aria-label={t("actors.emissionVolume")} {disabled} use:saveOnLeave={{ target, value: String(Math.round(sound.volume * 100)), save: (doc, typed) => patchSound(doc, { volume: Number(typed) / 100 }) }} />
        <output data-testid="emission-volume-unit">%</output>
      </label>
      <label><input type="checkbox" aria-label={t("actors.animLoop")} checked={sound.loop} {disabled} onchange={(e) => patchSound(target, { loop: e.currentTarget.checked })} /> {t("actors.animLoop")}</label>
      <label><input type="checkbox" aria-label={t("actors.soundEnabled")} checked={sound.enabled} {disabled} onchange={(e) => patchSound(target, { enabled: e.currentTarget.checked })} /> {t("actors.emissionEnabled")}</label>
    </div>
  {/if}

  <label class="emission-toggle">
    <input
      type="checkbox"
      aria-label={t("actors.vfx")}
      checked={vfx !== null}
      {disabled}
      onchange={(e) => { const on = e.currentTarget.checked; onVfx(target, () => (on ? defaultVfx() : null)); }}
    />
    {t("actors.vfx")}
  </label>
  {#if vfx}
    <div class="emission-fields">
      <label class="emission-toggle">
        <input type="checkbox" aria-label={t("actors.vfxOnlyFilter")} bind:checked={vfxOnly} {disabled} />
        {t("actors.vfxOnlyFilter")}
      </label>
      <div class="emission-field">{t("actors.vfxAsset")}
        <Select
          label={t("actors.vfxAsset")}
          options={[{ value: "", label: "—" }, ...vfxOptions.map((a) => ({ value: a.id, label: a.original_name }))]}
          value={vfx.asset}
          {disabled}
          onchange={(next) => patchVfx(target, { asset: next })}
        />
      </div>
      {#if vfx.asset}
        <img class="vfx-preview" src={ctx.assets.url(vfx.asset)} alt="" data-testid="vfx-preview" />
      {/if}
      <div class="emission-field">{t("actors.vfxAnchor")}
        <Select
          label={t("actors.vfxAnchor")}
          options={[
            { value: "token", label: t("actors.vfxAnchorToken") },
            { value: "above", label: t("actors.vfxAnchorAbove") },
            { value: "below", label: t("actors.vfxAnchorBelow") },
          ]}
          value={vfx.anchor}
          {disabled}
          onchange={(next) => patchVfx(target, { anchor: next as VfxAnchor })}
        />
      </div>
      <label><input type="checkbox" aria-label={t("actors.vfxLoop")} checked={vfx.loop} {disabled} onchange={(e) => patchVfx(target, { loop: e.currentTarget.checked })} /> {t("actors.animLoop")}</label>
      <label><input type="checkbox" aria-label={t("actors.vfxEnabled")} checked={vfx.enabled} {disabled} onchange={(e) => patchVfx(target, { enabled: e.currentTarget.checked })} /> {t("actors.emissionEnabled")}</label>
    </div>
  {/if}
</div>

<style lang="scss">
  .emission-editor {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .emission-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 32px;
  }
  .emission-fields {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    padding-left: var(--space-2);
  }
  .emission-fields label,
  .emission-field {
    min-height: 32px;
  }
  .vfx-preview {
    max-width: 64px;
    max-height: 64px;
    align-self: flex-start;
  }
</style>
