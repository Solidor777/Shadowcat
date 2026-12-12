<script lang="ts">
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import type { AudioOverlay, Occlusion, WorldSettingsEngine } from "@shadowcat/core";

  /** AudioSettings props. */
  interface Props {
    /** `ws.engine`, cast: the world-settings body holding the audio overlay. */
    wsys: WorldSettingsEngine;
    /** Writes the whole audio overlay with `patch` merged in; a `null` leaf clears it. */
    setAudio: (patch: Partial<AudioOverlay>) => void;
    /** Writes the whole `/engine/session` block with `pauseAudio` set to `on`, keeping `paused` and `message`. */
    setPauseAudio: (on: boolean) => void;
  }
  const { wsys, setAudio, setPauseAudio }: Props = $props();
  const ctx = getAppContext();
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
    type="number" min="0" max="1" step="0.05"
    aria-label={ctx.t("gameSettings.audio.throughWallGain")}
    value={wsys.audio?.throughWallGain ?? ""}
    onchange={(e) => {
      const raw = (e.currentTarget as HTMLInputElement).value;
      setAudio({ throughWallGain: raw === "" ? null : Number(raw) });
    }}
  />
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
