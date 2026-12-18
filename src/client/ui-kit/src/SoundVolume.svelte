<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { gainToSliderPosition, sliderPositionToGain, soundDefault, type SoundSource } from "@shadowcat/core";
  import { getAppContext } from "./appContext";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";
  import { setField } from "./sheetEdit";

  // The one volume slider of a sound, with its mute button and reset button. The mute button toggles this
  // device's own mute of the sound and leaves the volume untouched. Who moves it decides what it does: a user
  // who may edit the sound's default volume changes that default for everyone; any other user, and
  // everybody for a sound without a default, changes only what this device plays.
  let {
    source,
    name,
    arrived,
    testid,
  }: {
    /** What plays. */
    source: SoundSource;
    /** The sound's name, read out with the slider and the button. */
    name: string;
    /** The volume shown for a sound without a default until the user sets their own, `0..=1`. */
    arrived: number;
    /** The prefix of the controls' test ids. */
    testid: string;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  // Reactive subscription bridge: the default lives in a document, which a plain read does not track.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const sound = $derived.by(() => {
    subscribe();
    return soundDefault(source, ctx.documents);
  });
  /** The default this user's slider writes; `undefined` when the slider is their own volume. */
  const edited = $derived(sound && ctx.canEdit(sound.doc, sound.path) ? sound : undefined);
  const own = $derived(ctx.audio.sounds[source.asset]?.gain);
  const muted = $derived(ctx.audio.sounds[source.asset]?.muted ?? false);
  const gain = $derived(edited?.gain ?? own ?? sound?.gain ?? arrived);
  const resettable = $derived(edited ? edited.gain !== edited.startGain : own !== undefined);

  /** Set the volume the slider stands for.
   * @param next The new volume, `0..=1`; `null` resets it: the default to the starting volume, the
   *   user's own to the default.
   * @example
   * ```
   * // private handler; exercised through `SoundVolume.test.ts`
   * ```
   */
  function set(next: number | null): void {
    if (edited) setField(ctx, edited.doc.id, edited.path, edited.gain, next ?? edited.startGain);
    else ctx.audio.setSound(source.asset, { gain: next });
  }
</script>

<span class="sound-volume">
  <button
    type="button"
    data-testid="{testid}-own-mute"
    aria-label={t(muted ? "audio.unmuteSound" : "audio.muteSound")}
    onclick={() => ctx.audio.setSound(source.asset, { muted: !muted })}><Icon svg={muted ? ICONS.muted : ICONS.audio} /></button
  >
  <label>
    {t(edited ? "audio.defaultGain" : "audio.ownGain")}
    <input
      type="range"
      min="0"
      max="1"
      step="0.05"
      data-testid="{testid}-gain"
      aria-label={t(edited ? "audio.defaultGainOf" : "audio.ownGainOf", { name })}
      value={gainToSliderPosition(gain)}
      onchange={(e) => set(sliderPositionToGain(Number(e.currentTarget.value)))}
    />
    <output data-testid="{testid}-gain-value">{Math.round(gain * 100)}%</output>
  </label>
  <button
    type="button"
    data-testid="{testid}-gain-reset"
    aria-label={t(edited ? "audio.resetDefaultGain" : "audio.resetOwnGain", { name })}
    disabled={!resettable}
    onclick={() => set(null)}>{t("audio.reset")}</button
  >
</span>

<style lang="scss">
  /* One line at every width: the slider gives way, so the reset button stays beside it. */
  .sound-volume,
  .sound-volume label {
    display: inline-flex;
    align-items: center;
    gap: var(--gap-group);
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .sound-volume input {
    inline-size: 8rem;
    min-inline-size: 4rem;
    flex-shrink: 1;
  }
  /* As wide as "100%", so the button beside it stays in place while the volume changes. */
  .sound-volume output {
    flex-shrink: 0;
    min-inline-size: 5ch;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  @media (pointer: coarse) {
    .sound-volume input,
    .sound-volume button {
      min-block-size: 44px;
    }
    .sound-volume button {
      min-inline-size: 44px;
    }
  }
</style>
