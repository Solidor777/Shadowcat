<script lang="ts">
  import { getContext } from "svelte";
  import { Select, SettingsRow, SETTINGS_SAVED_KEY, getAppContext, type SelectOption, type SettingsSaved } from "@shadowcat/ui-kit";
  import { readDice3DSettings, writeDice3DSettings, type Dice3DDeviceSettings } from "./settings";

  /** The color an unset color input shows; the same fallbacks `DiceOverlay` uses before it resolves
   * the theme tokens. The stored value stays `""` (use the theme) until the player picks a color. */
  const THEME_COLOR_PLACEHOLDER = "#2d6ee8";
  /** The color an unset number-color input shows. */
  const THEME_LABEL_PLACEHOLDER = "#ffffff";

  const { t } = getAppContext();
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  /** The device's stored look; every edit writes it back to `localStorage` at once. */
  let settings = $state<Dice3DDeviceSettings>(readDice3DSettings());

  const materialOptions: SelectOption[] = [
    { value: "plastic", label: t("dice3d.material.plastic") },
    { value: "metal", label: t("dice3d.material.metal") },
    { value: "glass", label: t("dice3d.material.glass") },
  ];

  /**
   * Stores a change to one field of the device look, keeping the other fields.
   * @param patch The fields to change.
   * @example
   * ```
   * // private function; not part of the public API — called by every control below
   * update({ color: "#2d6ee8" });
   * ```
   */
  function update(patch: Partial<Dice3DDeviceSettings>): void {
    settings = { ...settings, ...patch };
    writeDice3DSettings(settings);
    saved?.mark();
  }
</script>

<div class="dice-appearance">
  <SettingsRow label={t("dice3d.color")} controlId="dice3d-color">
    <input
      id="dice3d-color"
      type="color"
      value={settings.color || THEME_COLOR_PLACEHOLDER}
      onchange={(e) => update({ color: e.currentTarget.value })}
    />
    <button type="button" class="btn-ghost" disabled={settings.color === ""} onclick={() => update({ color: "" })}>
      {t("dice3d.useTheme")}
    </button>
  </SettingsRow>
  <SettingsRow label={t("dice3d.labelColor")} controlId="dice3d-label-color">
    <input
      id="dice3d-label-color"
      type="color"
      value={settings.labelColor || THEME_LABEL_PLACEHOLDER}
      onchange={(e) => update({ labelColor: e.currentTarget.value })}
    />
    <button type="button" class="btn-ghost" disabled={settings.labelColor === ""} onclick={() => update({ labelColor: "" })}>
      {t("dice3d.useTheme")}
    </button>
  </SettingsRow>
  <SettingsRow label={t("dice3d.material")} controlId="dice3d-material">
    <Select
      id="dice3d-material"
      label={t("dice3d.material")}
      options={materialOptions}
      value={settings.material}
      onchange={(value) => update({ material: value as Dice3DDeviceSettings["material"] })}
    />
  </SettingsRow>
</div>

<style lang="scss">
  .dice-appearance {
    display: grid;
    gap: var(--gap-row);
  }
  input[type="color"] {
    min-width: var(--input-height);
    min-height: var(--input-height);
    padding: 0;
  }
  button {
    min-height: var(--input-height);
  }
  @media (pointer: coarse) {
    input[type="color"],
    button {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
</style>
