<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "@shadowcat/ui-kit";
  import { resolveSessionPause } from "@shadowcat/core";

  const ctx = getAppContext();
  // Reactive bridge: `ctx.documents` is a plain-callback store, not a rune, so the pause state
  // would never re-read after the world-settings document changes without it.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const pause = $derived.by(() => {
    subscribe();
    return resolveSessionPause(ctx.documents);
  });
</script>

{#if pause.paused}
  <!-- The tint ignores pointer events, so a GM can still work the stage beneath it. -->
  <div class="pause-tint" data-testid="session-pause-tint" aria-hidden="true"></div>
  <!-- The GM's note is rendered as a text node (never `{@html}`), so markup in it stays inert. -->
  <div class="pause-banner" role="status" data-testid="session-pause-banner">
    <strong class="pause-title" data-testid="session-pause-title">{ctx.t("topbar.pause.banner")}</strong>
    {#if pause.message}
      <span class="pause-note" data-testid="session-pause-note">{pause.message}</span>
    {/if}
  </div>
{/if}

<style lang="scss">
  /* Both layers sit inside the stage overlay host, a column positioned over the stage; the tint covers it. */
  .pause-tint {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    pointer-events: none;
  }
  /* In flow at the top of the overlay column, so the GM control row below it never covers the note.
   * The top margin clears the stage's level buttons, which paint over the left end of the column. */
  .pause-banner {
    position: relative;
    margin-top: var(--stage-level-inset, 0px);
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    background: var(--surface-overlay);
    color: var(--text-primary);
    pointer-events: none;
  }
  .pause-title {
    font-weight: var(--font-weight-heading);
  }
  /* The note wraps, breaking inside a long unbroken word, so it is never cut off. */
  .pause-note {
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
