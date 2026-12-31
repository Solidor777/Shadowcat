<script lang="ts">
  import { getAppContext, longPressLabel, Select, SettingsRow } from "@shadowcat/ui-kit";
  import type { SettingPath } from "@shadowcat/core";
  import { FACING_TURN_RULE, isChanged, type WorldDefaultsProps } from "./worldDefaults";

  const { ws, wsys, set, prov, resetToSystem }: WorldDefaultsProps = $props();
  const ctx = getAppContext();

  /**
   * Whether a setting's reset arrow shows.
   * @param path The setting to test.
   * @returns `true` when the world value differs from the default a reset restores.
   * @example
   * ```
   * // private helper; not part of the public API
   * changed("scene.facingVision");
   * ```
   */
  function changed(path: SettingPath): boolean {
    return isChanged(prov(path));
  }

  /** The owner token control switches, each written at its own `/engine/ownerTokenControls` leaf. */
  const OWNER_CONTROLS = [
    { leaf: "vision", label: "gameSettings.ownerVision" },
    { leaf: "movement", label: "gameSettings.ownerMovement" },
    { leaf: "disposition", label: "gameSettings.ownerDisposition" },
    { leaf: "effects", label: "gameSettings.ownerEffects" },
  ] as const;
</script>

<SettingsRow
  label={ctx.t("gameSettings.autoRotateTokens")}
  changed={changed("scene.autoRotateTokens")}
  onreset={() => resetToSystem("scene.autoRotateTokens", wsys.scene?.autoRotateTokens)}
>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.autoRotateTokens")}
    checked={prov("scene.autoRotateTokens").value === true}
    onchange={(e) => set(ws.id, "/engine/scene/autoRotateTokens", wsys.scene?.autoRotateTokens, (e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.facingVision")}
  changed={changed("scene.facingVision")}
  onreset={() => resetToSystem("scene.facingVision", wsys.scene?.facingVision)}
>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.facingVision")}
    checked={prov("scene.facingVision").value === true}
    onchange={(e) => set(ws.id, "/engine/scene/facingVision", wsys.scene?.facingVision, (e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.facingTurnRule")}
  changed={changed("scene.facingTurnRule")}
  onreset={() => resetToSystem("scene.facingTurnRule", wsys.scene?.facingTurnRule)}
>
  <Select
    label={ctx.t("gameSettings.facingTurnRule")}
    options={[...FACING_TURN_RULE.map((r) => ({ value: r, label: r === "free" ? ctx.t("gameSettings.facingTurnRuleFree") : ctx.t("gameSettings.facingTurnRuleOwnTurn") }))]}
    value={prov("scene.facingTurnRule").value as string}
    onchange={(picked) => set(ws.id, "/engine/scene/facingTurnRule", wsys.scene?.facingTurnRule, picked)}
  />
</SettingsRow>

<h4 class="group-title" title={ctx.t("gameSettings.ownerControlHint")} use:longPressLabel={{ label: ctx.t("gameSettings.ownerControlHint") }}>
  {ctx.t("gameSettings.ownerControls")}
</h4>
{#each OWNER_CONTROLS as control (control.leaf)}
  <SettingsRow label={ctx.t(control.label)}>
    <input
      type="checkbox"
      aria-label={ctx.t(control.label)}
      checked={wsys.ownerTokenControls?.[control.leaf] !== false}
      onchange={(e) => set(ws.id, `/engine/ownerTokenControls/${control.leaf}`, wsys.ownerTokenControls?.[control.leaf], (e.currentTarget as HTMLInputElement).checked)}
    />
  </SettingsRow>
{/each}

<style lang="scss">
  .group-title {
    margin: var(--gap-group) 0 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
