<script lang="ts">
  import { getAppContext, Select, SettingsRow, saveOnLeave } from "@shadowcat/ui-kit";
  import type { AudioOverlay, Occlusion, WorldSettingsEngine } from "@shadowcat/core";

  /** AudioSettings props. */
  interface Props {
    /** The world-settings document id, the target of the number fields. */
    target: string;
    /** `ws.engine`, cast: the world-settings body holding the audio overlay. */
    wsys: WorldSettingsEngine;
    /** Writes the whole audio overlay with `patch` merged in; a `null` leaf clears it. */
    setAudio: (patch: Partial<AudioOverlay>) => void;
    /** Writes the whole `/engine/session` block with `pauseAudio` set to `on`, keeping `paused` and `message`. */
    setPauseAudio: (on: boolean) => void;
  }
  const { target, wsys, setAudio, setPauseAudio }: Props = $props();
  const ctx = getAppContext();

  /** The channel starting-volume leaves, each shown as a percentage of full volume. */
  const START_GAINS: {
    /** The `AudioOverlay` leaf holding the 0 to 1 starting gain. */
    key: "musicStartGain" | "ambienceStartGain" | "sfxStartGain";
    /** The i18n key of the row label. */
    label: string;
  }[] = [
    { key: "musicStartGain", label: "gameSettings.audio.musicStart" },
    { key: "ambienceStartGain", label: "gameSettings.audio.ambienceStart" },
    { key: "sfxStartGain", label: "gameSettings.audio.sfxStart" },
  ];

  /** Turns a 0 to 1 gain into the whole percentage a field shows.
   * @param gain The stored gain, or null/undefined when unset.
   * @param unset The percentage shown while the gain is unset; an empty string by default.
   * @returns The percentage, or `unset` when unset.
   * @example
   * ```ts
   * percentOf(0.5); // 50
   * percentOf(null, 100); // 100
   * ```
   */
  function percentOf(gain: number | null | undefined, unset: number | "" = ""): number | "" {
    return gain == null ? unset : Math.round(gain * 100);
  }

  /** Turns a field's percentage text into a 0 to 1 gain, clamped; empty means unset.
   * @param raw The field's text.
   * @returns The gain, or null when the field is empty.
   * @example
   * ```ts
   * gainOf("50"); // 0.5
   * ```
   */
  function gainOf(raw: string): number | null {
    return raw === "" ? null : Math.min(1, Math.max(0, Number(raw) / 100));
  }
</script>

<SettingsRow
  label={ctx.t("gameSettings.audio.spatial")}
  changed={wsys.audio?.spatial != null}
  onreset={() => setAudio({ spatial: null })}
>
  <Select
    label={ctx.t("gameSettings.audio.spatial")}
    options={[{ value: "", label: ctx.t("gameSettings.audio.spatialDefault") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
    value={wsys.audio?.spatial == null ? "" : wsys.audio.spatial ? "true" : "false"}
    onchange={(picked) => setAudio({ spatial: picked === "" ? null : picked === "true" })}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.audio.occlusion")}
  changed={wsys.audio?.occlusion != null}
  onreset={() => setAudio({ occlusion: null })}
>
  <Select
    label={ctx.t("gameSettings.audio.occlusion")}
    options={[{ value: "", label: ctx.t("gameSettings.audio.occlusionDefault") }, { value: "walls", label: ctx.t("gameSettings.audio.occlusionWalls") }, { value: "none", label: ctx.t("gameSettings.audio.occlusionNone") }]}
    value={wsys.audio?.occlusion ?? ""}
    onchange={(picked) => setAudio({ occlusion: picked === "" ? null : (picked as Occlusion) })}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.audio.throughWallGain")}
  changed={wsys.audio?.throughWallGain != null}
  onreset={() => setAudio({ throughWallGain: null })}
>
  <input
    type="number" min="0" max="100" step="5"
    aria-label={ctx.t("gameSettings.audio.throughWallGain")}
    use:saveOnLeave={{ target, value: String(percentOf(wsys.audio?.throughWallGain)), save: (_, typed) => setAudio({ throughWallGain: gainOf(typed) }) }}
  />
  <output data-testid="through-wall-gain-unit">%</output>
</SettingsRow>

{#each START_GAINS as field (field.key)}
  <SettingsRow
    label={ctx.t(field.label)}
    changed={wsys.audio?.[field.key] != null}
    onreset={() => setAudio({ [field.key]: null })}
  >
    <input
      type="number" min="0" max="100" step="5"
      aria-label={ctx.t(field.label)}
      use:saveOnLeave={{ target, value: String(percentOf(wsys.audio?.[field.key], 100)), save: (_, typed) => setAudio({ [field.key]: gainOf(typed) }) }}
    />
    <output data-testid={`${field.key}-unit`}>%</output>
  </SettingsRow>
{/each}

<SettingsRow
  label={ctx.t("gameSettings.audio.lateSoundWait")}
  description={ctx.t("gameSettings.audio.lateSoundWaitHint")}
  changed={wsys.audio?.lateSoundWaitSecs != null}
  onreset={() => setAudio({ lateSoundWaitSecs: null })}
>
  <input
    type="number" min="0" step="1"
    aria-label={ctx.t("gameSettings.audio.lateSoundWait")}
    use:saveOnLeave={{ target, value: String(wsys.audio?.lateSoundWaitSecs ?? 5), save: (_, typed) => setAudio({ lateSoundWaitSecs: typed === "" ? null : Math.max(0, Number(typed)) }) }}
  />
  <output data-testid="late-sound-wait-unit">s</output>
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.audio.pause")}
  changed={wsys.session?.pauseAudio === true}
  onreset={() => setPauseAudio(false)}
>
  <input
    type="checkbox"
    aria-label={ctx.t("gameSettings.audio.pause")}
    checked={wsys.session?.pauseAudio === true}
    onchange={(e) => setPauseAudio((e.currentTarget as HTMLInputElement).checked)}
  />
</SettingsRow>

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>