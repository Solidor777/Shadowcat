<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import { resolveSettingProvenance, type WireDocument, type WorldSettingsEngine, type CombatDefaults, type ExpiryNotice, type EffectLink, type SettingPath, type ResourceRegistryEngine } from "@shadowcat/core";
  import { coerceFormula } from "@shadowcat/formula";

  /** CombatSettings props. */
  interface Props {
    /** The world-settings document, when it exists. */
    ws: WireDocument | undefined;
    /** `ws.engine`, cast. */
    wsys: WorldSettingsEngine | undefined;
    /** The panel's single-field JSON-pointer write helper. */
    set: (docId: string, path: string, old: unknown, value: unknown) => void;
    /** The panel's world-defaults provenance resolver (scene always `undefined`). */
    prov: (path: SettingPath) => {
      /** The resolved value at the winning tier. */
      value: unknown;
      /** Which tier the value resolved from. */
      source: "engine" | "system" | "world" | "scene";
    };
    /** The scene currently selected in the per-scene section, for the effective-rules summary. */
    scene: WireDocument | undefined;
  }
  const { ws, wsys, set, prov, scene }: Props = $props();

  const ctx = getAppContext();
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const registryDoc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("resource-registry")[0];
  });
  const registryKeys = $derived.by((): string[] => {
    const eng = registryDoc?.engine as ResourceRegistryEngine | undefined;
    return Object.keys(eng?.resources ?? {});
  });

  const LIFECYCLE_LEAVES = ["onCombatEnd", "onTurnEnd", "onAdvance"] as const;
  const INTERPRETATION = ["per_cell", "spaces"] as const;
  const ENFORCEMENT = ["none", "warn", "hard"] as const;
  const TURN_CONTROL = ["owner_may_end", "gm_only"] as const;
  const EXPIRY_NOTICE = ["visible", "gm_only"] as const;
  const EFFECT_LINK = ["turn", "initiative"] as const;

  /** Writes the WHOLE `/engine/combat` object: `set_pointer` cannot create a missing `/engine/
   * combat` from a leaf sub-path, so every combat-leaf write replaces the object outright, with
   * the RAW stored object (or `null`) as the OCC pre-image.
   * @param next The replacement `CombatDefaults` object, or `null` to clear it entirely.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every leaf write below
   * writeCombat({ enforcement: "warn" });
   * ```
   */
  function writeCombat(next: CombatDefaults | null): void {
    if (!ws) return;
    set(ws.id, "/engine/combat", wsys?.combat ?? null, next);
  }

  /** Whether `next` carries no authored leaves at all (every field absent) — a combat object
   * collapsed to nothing is written as `null`, never an empty object, so provenance correctly
   * reports the layer beneath falling through.
   * @param next The candidate object.
   * @returns Whether it is empty.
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
    const next: CombatDefaults = { ...(wsys?.combat ?? {}), [key]: value };
    writeCombat(next);
  }

  /** Clears one `CombatDefaults` leaf (falls through to system/engine), collapsing the whole
   * object to `null` when nothing is left overridden.
   * @param key The leaf being cleared.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every "Inherit" reset
   * leafRemove("enforcement");
   * ```
   */
  function leafRemove(key: keyof CombatDefaults): void {
    const next: CombatDefaults = { ...(wsys?.combat ?? {}) };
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
    const lifecycle = { ...(wsys?.combat?.effectLifecycle ?? {}), [leaf]: value };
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
    const lifecycle = { ...(wsys?.combat?.effectLifecycle ?? {}) };
    delete lifecycle[leaf];
    if (Object.keys(lifecycle).length === 0) leafRemove("effectLifecycle");
    else leafSet("effectLifecycle", lifecycle);
  }

  /** Coerces a lifecycle text input: a finite numeric literal writes a number, else a valid
   * formula writes the trimmed string, else the inline error is shown and nothing is written.
   * Blank input removes the leaf (inherit).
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

  /** Writes the world-tier `movementResource` selection: `"__inherit"` clears the override,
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

  /** The settings whose stored value is one of a fixed set of options. */
  const CHOICE_PATHS: SettingPath[] = ["combat.interpretation", "combat.enforcement", "combat.turnControl", "combat.expiryNotice", "combat.effectLink"];

  const EFFECTIVE_PATHS: SettingPath[] = [
    "combat.movementResource", "combat.interpretation", "combat.enforcement", "combat.turnControl",
    "combat.effectCleanup", "combat.rewindRestore", "combat.forwardRestore", "combat.expiryNotice", "combat.effectLink",
    "combat.effectLifecycle.onCombatEnd", "combat.effectLifecycle.onTurnEnd", "combat.effectLifecycle.onAdvance",
  ];

  /** The effective-rules name of a setting: the label of the control that sets it.
   * @param path The `combat.*` setting.
   * @returns The translated name.
   * @example
   * ```
   * // private function; not part of the public API
   * ruleName("combat.effectLifecycle.onTurnEnd"); // the "Turn end" label
   * ```
   */
  function ruleName(path: SettingPath): string {
    return ctx.t("gameSettings.combat." + path.slice(path.lastIndexOf(".") + 1));
  }

  /** The effective-rules value of a setting, worded as its control words it.
   * @param path The `combat.*` setting.
   * @param value The resolved value.
   * @returns "None" for an unset value, "On"/"Off" for a switch, the option's text for a choice,
   *   else the movement resource key or the lifecycle number or formula as authored.
   * @example
   * ```
   * // private function; not part of the public API
   * ruleValue("combat.enforcement", "hard"); // the "Stop" option text
   * ```
   */
  function ruleValue(path: SettingPath, value: unknown): string {
    if (value === null || value === undefined) return ctx.t("gameSettings.combat.none");
    if (typeof value === "boolean") return ctx.t(value ? "gameSettings.combat.on" : "gameSettings.combat.off");
    if (CHOICE_PATHS.includes(path)) return ctx.t("gameSettings." + path + "." + String(value));
    return String(value);
  }

  /** The effective-rules table's rows: one `resolveSettingProvenance` resolution per
   * `EFFECTIVE_PATHS` entry, re-derived whenever `ctx.documents` changes. `subscribe()` bridges
   * `ctx.documents`'s plain-callback reactivity into this `$derived` — without it the table
   * freezes at first render (at world creation, before any combat setting is written) and never
   * reflects a later edit, the same reactivity bug `GameSettingsPanel` itself avoids. */
  const effectiveRows = $derived.by((): {
    /** The `SettingPath` this row resolves. */
    path: SettingPath;
    /** The resolved value at the winning tier. */
    value: unknown;
    /** Which tier the value resolved from. */
    source: string;
  }[] => {
    subscribe();
    return EFFECTIVE_PATHS.map((path) => {
      const r = resolveSettingProvenance(ctx.documents, scene, path);
      return { path, value: r.value, source: r.source };
    });
  });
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
  <SettingsRow label={ctx.t(labelKey)} {tooltip} changed={prov(("combat." + key) as SettingPath).source === "world"} onreset={() => leafRemove(key)}>
    <Select
      label={ctx.t(labelKey)}
      options={[{ value: "__inherit", label: ctx.t("gameSettings.inherit") }, ...options]}
      value={String(key === "movementResource" ? (prov("combat.movementResource").value ?? "__inherit") : (wsys?.combat?.[key] ?? "__inherit"))}
      onchange={(picked) => (picked === "__inherit" ? leafRemove(key) : onpick(picked))}
    />
  </SettingsRow>
{/snippet}

{@render selectRow(
  "movementResource",
  "gameSettings.combat.movementResource",
  [{ value: "__none", label: ctx.t("gameSettings.combat.none") }, ...registryKeys.map((key) => ({ value: key, label: key }))],
  onMovementResourceChange,
)}
{@render selectRow("interpretation", "gameSettings.combat.interpretation", INTERPRETATION.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.interpretation." + v) })), (v) => leafSet("interpretation", v as CombatDefaults["interpretation"]))}
{@render selectRow("enforcement", "gameSettings.combat.enforcement", ENFORCEMENT.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.enforcement." + v) })), (v) => leafSet("enforcement", v as CombatDefaults["enforcement"]))}
{@render selectRow("turnControl", "gameSettings.combat.turnControl", TURN_CONTROL.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.turnControl." + v) })), (v) => leafSet("turnControl", v as CombatDefaults["turnControl"]))}
{#each [["effectCleanup", "gameSettings.combat.effectCleanup"], ["rewindRestore", "gameSettings.combat.rewindRestore"], ["forwardRestore", "gameSettings.combat.forwardRestore"]] as [key, labelKey] (key)}
  {@const k = key as "effectCleanup" | "rewindRestore" | "forwardRestore"}
  <SettingsRow label={ctx.t(labelKey)} changed={prov(("combat." + key) as SettingPath).source === "world"} onreset={() => leafRemove(k)}>
    <Select
      label={ctx.t(labelKey)}
      options={[{ value: "__inherit", label: ctx.t("gameSettings.inherit") }, { value: "true", label: ctx.t("gameSettings.combat.on") }, { value: "false", label: ctx.t("gameSettings.combat.off") }]}
      value={wsys?.combat?.[k] === undefined || wsys?.combat?.[k] === null ? "__inherit" : String(wsys.combat[k])}
      onchange={(picked) => (picked === "__inherit" ? leafRemove(k) : leafSet(k, picked === "true"))}
    />
  </SettingsRow>
{/each}
{@render selectRow("expiryNotice", "gameSettings.combat.expiryNotice", EXPIRY_NOTICE.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.expiryNotice." + v) })), (v) => leafSet("expiryNotice", v as ExpiryNotice))}
{@render selectRow("effectLink", "gameSettings.combat.effectLink", EFFECT_LINK.map((v) => ({ value: v, label: ctx.t("gameSettings.combat.effectLink." + v) })), (v) => leafSet("effectLink", v as EffectLink), ctx.t("gameSettings.combat.effectLink.tooltip"))}

<h4 class="group-title">{ctx.t("gameSettings.combat.lifecycle")}</h4>
{#each LIFECYCLE_LEAVES as leaf (leaf)}
  <SettingsRow
    label={ctx.t("gameSettings.combat." + leaf)}
    changed={wsys?.combat?.effectLifecycle?.[leaf] != null}
    onreset={() => {
      lifecycleErrors[leaf] = null;
      lifecycleRemove(leaf);
    }}
  >
    <input
      type="text"
      aria-label={ctx.t("gameSettings.combat." + leaf)}
      value={wsys?.combat?.effectLifecycle?.[leaf] ?? ""}
      onchange={(e) => onLifecycleInput(leaf, (e.currentTarget as HTMLInputElement).value)}
    />
  </SettingsRow>
  {#if lifecycleErrors[leaf]}
    <p class="error">{ctx.t("gameSettings.resources.invalid", { detail: lifecycleErrors[leaf] ?? "" })}</p>
  {/if}
{/each}

<table data-testid="combat-tracker-effective-rules">
  <caption>{ctx.t("gameSettings.combat.effective")}</caption>
  <tbody>
    {#each effectiveRows as r (r.path)}
      <tr>
        <td>{ruleName(r.path)}</td>
        <td data-testid={"gameSettings:combat-effective-" + r.path}>{ruleValue(r.path, r.value)}</td>
        <td>{r.source === "engine" ? "" : ctx.t("gameSettings.source." + r.source)}</td>
      </tr>
    {/each}
  </tbody>
</table>

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    min-width: 0;
    max-width: 100%;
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
  table {
    width: 100%;
    table-layout: fixed;
    overflow-wrap: anywhere;
    border-collapse: collapse;
    caption {
      text-align: start;
      color: var(--text-muted);
    }
    td {
      padding: var(--space-0-5) var(--space-2);
    }
  }
</style>
