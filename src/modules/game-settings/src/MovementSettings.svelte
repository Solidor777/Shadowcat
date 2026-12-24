<script lang="ts">
  import { getAppContext, Select, SettingsRow, saveOnLeave } from "@shadowcat/ui-kit";
  import type { SettingPath } from "@shadowcat/core";
  import {
    DIAGONAL, DIAGONAL_LABEL, EASING, EASING_LABEL, MOVEMENT, MOVEMENT_LABEL, MOVEMENT_MODEL, MOVEMENT_MODEL_LABEL,
    isChanged, type WorldDefaultsProps,
  } from "./worldDefaults";

  const { ws, wsys, set, prov, resetToSystem }: WorldDefaultsProps = $props();
  const ctx = getAppContext();

  /**
   * Whether a setting's reset arrow shows.
   * @param path The setting to test.
   * @returns `true` when the world value differs from the default a reset restores.
   * @example
   * ```
   * // private helper; not part of the public API
   * changed("pathfinding.diagonalRule");
   * ```
   */
  function changed(path: SettingPath): boolean {
    return isChanged(prov(path));
  }
</script>

<SettingsRow
  label={ctx.t("gameSettings.movementRestriction")}
  description={ctx.t("gameSettings.movementRestrictionHint")}
  changed={changed("scene.movementRestriction")}
  onreset={() => resetToSystem("scene.movementRestriction", wsys.scene?.movementRestriction)}
>
  <Select
    label={ctx.t("gameSettings.movementRestriction")}
    options={[...MOVEMENT.map((m) => ({ value: m, label: ctx.t(MOVEMENT_LABEL[m]) }))]}
    value={prov("scene.movementRestriction").value as string}
    onchange={(picked) => set(ws.id, "/engine/scene/movementRestriction", wsys.scene?.movementRestriction, picked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.movementModel")}
  changed={changed("scene.movementModel")}
  onreset={() => resetToSystem("scene.movementModel", wsys.scene?.movementModel)}
>
  <Select
    label={ctx.t("gameSettings.movementModel")}
    options={[...MOVEMENT_MODEL.map((m) => ({ value: m, label: ctx.t(MOVEMENT_MODEL_LABEL[m]) }))]}
    value={prov("scene.movementModel").value as string}
    onchange={(picked) => set(ws.id, "/engine/scene/movementModel", wsys.scene?.movementModel, picked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.diagonalRule")}
  changed={changed("pathfinding.diagonalRule")}
  onreset={() => resetToSystem("pathfinding.diagonalRule", wsys.pathfinding?.diagonalRule)}
>
  <Select
    label={ctx.t("gameSettings.diagonalRule")}
    options={[...DIAGONAL.map((d) => ({ value: d, label: ctx.t(DIAGONAL_LABEL[d]) }))]}
    value={prov("pathfinding.diagonalRule").value as string}
    onchange={(picked) => set(ws.id, "/engine/pathfinding/diagonalRule", wsys.pathfinding?.diagonalRule, picked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.movement.partialCellLeniency")}
  description={ctx.t("gameSettings.movement.partialCellLeniencyHint")}
  changed={changed("scene.partialCellLeniency")}
  onreset={() => resetToSystem("scene.partialCellLeniency", wsys.scene?.partialCellLeniency)}
>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.movement.partialCellLeniency")}
    checked={prov("scene.partialCellLeniency").value === true}
    onchange={(e) => set(ws.id, "/engine/scene/partialCellLeniency", wsys.scene?.partialCellLeniency, (e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.animSpeed")}
  changed={changed("animation.speedCellsPerSec")}
  onreset={() => resetToSystem("animation.speedCellsPerSec", wsys.animation?.speedCellsPerSec)}
>
  <input
    type="number" min="1" step="1"
    aria-label={ctx.t("gameSettings.animSpeed")}
    use:saveOnLeave={{ target: ws.id, value: String(prov("animation.speedCellsPerSec").value), save: (id, typed) => set(id, "/engine/animation/speedCellsPerSec", wsys.animation?.speedCellsPerSec, Number(typed)) }}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.animEasing")}
  changed={changed("animation.easing")}
  onreset={() => resetToSystem("animation.easing", wsys.animation?.easing)}
>
  <Select
    label={ctx.t("gameSettings.animEasing")}
    options={[...EASING.map((ea) => ({ value: ea, label: ctx.t(EASING_LABEL[ea]) }))]}
    value={prov("animation.easing").value as string}
    onchange={(picked) => set(ws.id, "/engine/animation/easing", wsys.animation?.easing, picked)}
  />
</SettingsRow>

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>