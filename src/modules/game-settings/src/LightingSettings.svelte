<script lang="ts">
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import type { SettingPath } from "@shadowcat/core";
  import { LIGHTMODE, LIGHTMODE_LABEL, isChanged, type WorldDefaultsProps } from "./worldDefaults";

  const { ws, wsys, set, prov, resetToSystem }: WorldDefaultsProps = $props();
  const ctx = getAppContext();

  /**
   * Whether a setting's reset arrow shows.
   * @param path The setting to test.
   * @returns `true` when the world value differs from the default a reset restores.
   * @example
   * ```
   * // private helper; not part of the public API
   * changed("scene.lightMode");
   * ```
   */
  function changed(path: SettingPath): boolean {
    return isChanged(prov(path));
  }
</script>

<SettingsRow
  label={ctx.t("gameSettings.lightingEnabled")}
  changed={changed("scene.lightingEnabled")}
  onreset={() => resetToSystem("scene.lightingEnabled", wsys.scene?.lightingEnabled)}
>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.lightingEnabled")}
    checked={prov("scene.lightingEnabled").value === true}
    onchange={(e) => set(ws.id, "/engine/scene/lightingEnabled", wsys.scene?.lightingEnabled, (e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.lightMode")}
  changed={changed("scene.lightMode")}
  onreset={() => resetToSystem("scene.lightMode", wsys.scene?.lightMode)}
>
  <Select
    label={ctx.t("gameSettings.lightMode")}
    options={[...LIGHTMODE.map((m) => ({ value: m, label: ctx.t(LIGHTMODE_LABEL[m]) }))]}
    value={prov("scene.lightMode").value as string}
    onchange={(picked) => set(ws.id, "/engine/scene/lightMode", wsys.scene?.lightMode, picked)}
  />
</SettingsRow>

<!-- No editable world-level fog control exists: the per-scene override has the only input. The
     row shows the effective value so a world value that differs from its default can be reset. -->
<SettingsRow
  label={ctx.t("gameSettings.fog")}
  changed={changed("scene.fog")}
  onreset={() => resetToSystem("scene.fog", wsys.scene?.fog)}
>
  <span>{prov("scene.fog").value === true ? ctx.t("gameSettings.enabled") : ctx.t("gameSettings.disabled")}</span>
</SettingsRow>

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
