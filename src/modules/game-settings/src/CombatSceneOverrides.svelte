<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import { resolveSettingProvenance, type WireDocument, type SceneEngine, type CombatDefaults, type ExpiryNotice, type EffectLink, type SettingPath, type ResourceRegistryEngine } from "@shadowcat/core";
  import { coerceFormula } from "@shadowcat/formula";

  /** CombatSceneOverrides props. */
  interface Props {
    /** The currently selected scene document. */
    scene: WireDocument;
    /** `scene.engine`, cast. */
    ssys: SceneEngine | undefined;
    /** The panel's per-scene single-field JSON-pointer write helper. */
    setScene: (path: string, old: unknown, value: unknown) => void;
  }
  const { scene, ssys, setScene }: Props = $props();

  const ctx = getAppContext();
  // Reactive bridge: `ctx.documents` is a plain-callback store (see the sheets skill's own
  // invariant), so every direct read below calls subscribe() first, matching
  // `GameSettingsPanel.prov`'s established pattern.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const registryKeys = $derived.by((): string[] => {
    subscribe();
    const doc = ctx.documents.query("resource-registry")[0];
    const eng = doc?.engine as ResourceRegistryEngine | undefined;
    return Object.keys(eng?.resources ?? {});
  });

  const LIFECYCLE_LEAVES = ["onCombatEnd", "onTurnEnd", "onAdvance"] as const;
  const INTERPRETATION = ["per_cell", "spaces"] as const;
  const ENFORCEMENT = ["none", "warn", "hard"] as const;
  const TURN_CONTROL = ["owner_may_end", "gm_only"] as const;
  const EXPIRY_NOTICE = ["visible", "gm_only"] as const;
  const EFFECT_LINK = ["turn", "initiative"] as const;

  /** Reads the `combat.<leaf>` chain resolved AT this scene — `resolveSettingProvenance`
   * already re-roots to the scene tier when a real scene (not `undefined`) is passed, so this
   * editor needs no separate world-tier resolver like `CombatSettings`' `prov` prop.
   * @param path The `SettingPath` leaf to resolve.
   * @returns The resolved value and which tier it came from.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every provenance readout
   * prov("combat.enforcement");
   * ```
   */
  function prov(path: SettingPath): {
    /** The resolved value at the winning tier. */
    value: unknown;
    /** Which tier the value resolved from. */
    source: "engine" | "system" | "world" | "scene";
  } {
    subscribe();
    return resolveSettingProvenance(ctx.documents, scene, path);
  }

  /** Writes the WHOLE `/engine/combat` object on the SELECTED SCENE document — same
   * whole-object-replace rule as `CombatSettings.writeCombat`, applied to the scene doc instead
   * of the world-settings doc, since `set_pointer` cannot create a missing `/engine/combat`
   * parent from a leaf sub-path.
   * @param next The replacement `CombatDefaults` object, or `null` to clear it entirely.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every leaf write below
   * writeCombat({ enforcement: "warn" });
   * ```
   */
  function writeCombat(next: CombatDefaults | null): void {
    setScene("/engine/combat", ssys?.combat ?? null, next);
  }

  /** Whether a `CombatDefaults` object has no overrides left, and can collapse to `null`.
   * @param next The candidate `CombatDefaults` object.
   * @returns `true` when `next` carries no keys.
   * @example
   * ```
   * // private function; not part of the public API — invoked from leafRemove
   * isEmptyCombat({});
   * ```
   */
  function isEmptyCombat(next: CombatDefaults): boolean {
    return Object.keys(next).length === 0;
  }

  /** Sets one `CombatDefaults` leaf, preserving every other authored override.
   * @param key The leaf being set.
   * @param value The leaf's new value.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every scalar leaf control
   * leafSet("enforcement", "warn");
   * ```
   */
  function leafSet<K extends keyof CombatDefaults>(key: K, value: CombatDefaults[K]): void {
    const next: CombatDefaults = { ...(ssys?.combat ?? {}), [key]: value };
    writeCombat(next);
  }

  /** Clears one `CombatDefaults` leaf (falls through to world/system/engine), collapsing the
   * whole object to `null` when nothing is left overridden.
   * @param key The leaf being cleared.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every "Inherit" reset
   * leafRemove("enforcement");
   * ```
   */
  function leafRemove(key: keyof CombatDefaults): void {
    const next: CombatDefaults = { ...(ssys?.combat ?? {}) };
    delete next[key];
    writeCombat(isEmptyCombat(next) ? null : next);
  }

  /** Sets one `effectLifecycle` sub-leaf, preserving every other authored lifecycle leaf.
   * @param leaf Which lifecycle field is being set.
   * @param value The leaf's new value (a numeric literal or a formula string).
   * @example
   * ```
   * // private function; not part of the public API — invoked from onLifecycleInput
   * lifecycleSet("onCombatEnd", 1);
   * ```
   */
  function lifecycleSet(leaf: (typeof LIFECYCLE_LEAVES)[number], value: number | string): void {
    const lifecycle = { ...(ssys?.combat?.effectLifecycle ?? {}), [leaf]: value };
    leafSet("effectLifecycle", lifecycle);
  }

  /** Clears one `effectLifecycle` sub-leaf, removing the whole `effectLifecycle` object when no
   * sub-leaf is left overridden.
   * @param leaf Which lifecycle field is being cleared.
   * @example
   * ```
   * // private function; not part of the public API — invoked from onLifecycleInput on blank text
   * lifecycleRemove("onCombatEnd");
   * ```
   */
  function lifecycleRemove(leaf: (typeof LIFECYCLE_LEAVES)[number]): void {
    const lifecycle = { ...(ssys?.combat?.effectLifecycle ?? {}) };
    delete lifecycle[leaf];
    if (Object.keys(lifecycle).length === 0) leafRemove("effectLifecycle");
    else leafSet("effectLifecycle", lifecycle);
  }

  /** Coerces a lifecycle text input the same way `CombatSettings.onLifecycleInput` does: a
   * finite numeric literal writes a number, else a valid formula writes the trimmed string,
   * else the inline error is shown and nothing is written. Blank input removes the leaf
   * (falls through to world/system/engine).
   * @param leaf Which lifecycle field the input edits.
   * @param text The raw input value.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a lifecycle input's onchange
   * onLifecycleInput("onCombatEnd", "1");
   * ```
   */
  function onLifecycleInput(leaf: (typeof LIFECYCLE_LEAVES)[number], text: string): void {
    const trimmed = text.trim();
    if (trimmed === "") {
      lifecycleErrors[leaf] = null;
      lifecycleRemove(leaf);
      return;
    }
    const coerced = coerceFormula(trimmed);
    if (typeof coerced === "object") {
      lifecycleErrors[leaf] = coerced.detail;
      return;
    }
    lifecycleErrors[leaf] = null;
    lifecycleSet(leaf, coerced);
  }

  let lifecycleErrors = $state<Record<string, string | null>>({ onCombatEnd: null, onTurnEnd: null, onAdvance: null });

  /** Writes the scene-tier `movementResource` selection: `"__inherit"` clears the override,
   * `"__none"` explicitly clears the inherited resource, else the chosen registry key is set.
   * @param value The `<select>`'s chosen option value.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the movement-resource select
   * onMovementResourceChange("movement");
   * ```
   */
  function onMovementResourceChange(value: string): void {
    if (value === "__inherit") leafRemove("movementResource");
    else if (value === "__none") leafSet("movementResource", null);
    else leafSet("movementResource", value);
  }
</script>

{#snippet selectRow(
  key: keyof CombatDefaults,
  labelKey: string,
  options: {
    /** The option's stored value. */
    value: string;
    /** The option's translated text. */
    label: string;
  }[],
  /** Called with the chosen option's value. */
  onpick: (picked: string) => void,
  /** The translated explanation of the setting, for the ones whose name does not say it. */
  tooltip?: string,
)}
  <SettingsRow label={ctx.t(labelKey)} {tooltip} changed={ssys?.combat?.[key] !== undefined} onreset={() => leafRemove(key)}>
    <Select
      label={ctx.t(labelKey)}
      options={[{ value: "__inherit", label: ctx.t("gameSettings.inherit") }, ...options]}
      value={String(key === "movementResource" ? (prov("combat.movementResource").value ?? "__inherit") : (ssys?.combat?.[key] ?? "__inherit"))}
      onchange={(picked) => (picked === "__inherit" ? leafRemove(key) : onpick(picked))}
    />
  </SettingsRow>
{/snippet}

<h4 class="group-title">{ctx.t("gameSettings.combat.scene.title")}</h4>
{@render selectRow(
  "movementResource",
  "gameSettings.combat.scene.movementResource",
  [{ value: "__none", label: ctx.t("gameSettings.combat.none") }, ...registryKeys.map((key) => ({ value: key, label: key }))],
  onMovementResourceChange,
)}
{@render selectRow("interpretation", "gameSettings.combat.scene.interpretation", INTERPRETATION.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.interpretation." + v) })), (v) => leafSet("interpretation", v as CombatDefaults["interpretation"]))}
{@render selectRow("enforcement", "gameSettings.combat.scene.enforcement", ENFORCEMENT.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.enforcement." + v) })), (v) => leafSet("enforcement", v as CombatDefaults["enforcement"]))}
{@render selectRow("turnControl", "gameSettings.combat.scene.turnControl", TURN_CONTROL.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.turnControl." + v) })), (v) => leafSet("turnControl", v as CombatDefaults["turnControl"]))}
{#each [["effectCleanup", "gameSettings.combat.scene.effectCleanup"], ["rewindRestore", "gameSettings.combat.scene.rewindRestore"], ["forwardRestore", "gameSettings.combat.scene.forwardRestore"]] as [key, labelKey] (key)}
  {@const k = key as "effectCleanup" | "rewindRestore" | "forwardRestore"}
  <SettingsRow label={ctx.t(labelKey)} changed={ssys?.combat?.[k] != null} onreset={() => leafRemove(k)}>
    <Select
      label={ctx.t(labelKey)}
      options={[{ value: "__inherit", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.combat.on") }, { value: "false", label: ctx.t("gameSettings.combat.off") }]}
      value={ssys?.combat?.[k] === undefined || ssys?.combat?.[k] === null ? "__inherit" : String(ssys.combat[k])}
      onchange={(picked) => (picked === "__inherit" ? leafRemove(k) : leafSet(k, picked === "true"))}
    />
  </SettingsRow>
{/each}
{@render selectRow("expiryNotice", "gameSettings.combat.scene.expiryNotice", EXPIRY_NOTICE.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.expiryNotice." + v) })), (v) => leafSet("expiryNotice", v as ExpiryNotice))}
{@render selectRow("effectLink", "gameSettings.combat.scene.effectLink", EFFECT_LINK.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.effectLink." + v) })), (v) => leafSet("effectLink", v as EffectLink), ctx.t("gameSettings.combat.effectLink.tooltip"))}

<h4 class="group-title">{ctx.t("gameSettings.combat.lifecycle")}</h4>
{#each LIFECYCLE_LEAVES as leaf (leaf)}
  <SettingsRow
    label={ctx.t("gameSettings.combat.scene." + leaf)}
    changed={ssys?.combat?.effectLifecycle?.[leaf] != null}
    onreset={() => {
      lifecycleErrors[leaf] = null;
      lifecycleRemove(leaf);
    }}
  >
    <input
      type="text"
      aria-label={ctx.t("gameSettings.combat.scene." + leaf)}
      value={ssys?.combat?.effectLifecycle?.[leaf] ?? ""}
      onchange={(e) => onLifecycleInput(leaf, (e.currentTarget as HTMLInputElement).value)}
    />
  </SettingsRow>
  {#if lifecycleErrors[leaf]}
    <p class="error">{ctx.t("gameSettings.resources.invalid", { detail: lifecycleErrors[leaf] ?? "" })}</p>
  {/if}
{/each}

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  .group-title {
    margin: var(--gap-group) 0 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
  .error {
    margin: 0;
    color: var(--danger);
  }
</style>
