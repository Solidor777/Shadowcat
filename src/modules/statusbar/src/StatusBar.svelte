<script lang="ts">
  import { getAppContext, Surface, Icon, ICONS } from "@shadowcat/ui-kit";
  import PerfStats from "./PerfStats.svelte";
  const ctx = getAppContext();
  const { role } = ctx;
  let unlocked = $state(false);

  /** Unlock this device's `AudioContext` from the click gesture, then swap to the mute toggle.
   * The unlock button also returns whenever `AudioApi.needsGesture` is `true` (the browser
   * refused playback or an interrupted context did not resume), and this same handler is the
   * retry.
   * @example
   * ```
   * // component handler; exercised through `StatusBar.test.ts`'s unlock-click case
   * ```
   */
  async function unlock(): Promise<void> {
    await ctx.audio.unlock();
    unlocked = true;
  }
</script>

<footer class="statusbar">
  <span>{ctx.t("statusbar.role", { role: ctx.t("role." + role) })}</span>
  {#if !unlocked || ctx.audio.needsGesture}
    <button
      type="button"
      class="audio-unlock"
      class:needs-gesture={ctx.audio.needsGesture}
      data-testid="audio-unlock"
      onclick={unlock}
    >{ctx.t("statusbar.audio.enable")}</button>
  {:else}
    <button
      type="button"
      data-testid="audio-mute-toggle"
      aria-label={ctx.t(ctx.audio.channels.master.muted ? "statusbar.audio.unmute" : "statusbar.audio.mute")}
      onclick={() => ctx.audio.setChannel("master", { muted: !ctx.audio.channels.master.muted })}
    ><Icon svg={ctx.audio.channels.master.muted ? ICONS.muted : ICONS.audio} /></button>
  {/if}
  <PerfStats />
  <div class="dock"><Surface contract="shadowcat.surface:panel-dock" /></div>
</footer>

<style lang="scss">
  .statusbar {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    padding: 0 var(--space-3);
    height: 100%;
    // The status items stay on one line: the dock takes the shrinking, so their text never wraps
    // inside the fixed-height row.
    white-space: nowrap;
  }
  .statusbar > :not(.dock) {
    flex: none;
  }
  /* The row is a grid track (`Layout.svelte`) of `--statusbar-height` on a fine pointer and of at least
   * `--input-height-coarse` on a coarse one, in the expanded and the compact grid alike; the layout's
   * status bar cell clips overflow, so a button taller than the track would be cut off. The global
   * button rule supplies the font and the coarse-pointer min-height; the compact padding and unit
   * line-height here keep a fine-pointer button inside the row. */
  .statusbar button {
    line-height: 1;
    padding: var(--space-1) var(--space-2);
  }
  /* The unlock button is a quiet text button until the browser refuses playback; then it returns to
   * the global outlined look to ask for the gesture. */
  .statusbar .audio-unlock:not(.needs-gesture) {
    background: transparent;
    border-color: transparent;
    color: var(--text-muted);
  }
  // The dock takes the width the other items leave and right-aligns the panel chips inside it; its
  // zero minimum width lets the chip row measure that width and move the chips that do not fit
  // into the "+N" menu.
  .dock {
    display: flex;
    flex: 1 1 0;
    min-width: 0;
    justify-content: flex-end;
  }
</style>
