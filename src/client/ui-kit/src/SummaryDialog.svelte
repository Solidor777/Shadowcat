<script lang="ts">
  import { escapeCoordinator, ESCAPE_PRIORITY } from "./escapeCoordinator";
  import { trapFocus } from "./focusTrap";
  import { scrollFade } from "./scrollFade";
  import type { SummaryGroup } from "./dialogQueue.svelte";

  let {
    title,
    message,
    groups,
    doneLabel,
    onDone,
  }: {
    /** The heading. */
    title: string;
    /** The line above the lists. */
    message: string;
    /** The headed lists, in display order. */
    groups: SummaryGroup[];
    /** The Done button's label. */
    doneLabel: string;
    /** Called when the user dismisses (Done or Escape). */
    onDone: () => void;
  } = $props();

  const uid = $props.id();
  const titleId = `sc-dialog-title-${uid}`;

  let dialogEl = $state<HTMLDivElement | null>(null);
  let doneEl = $state<HTMLButtonElement | null>(null);

  // One Escape path: the shared coordinator at modal priority.
  $effect(() => escapeCoordinator.register(ESCAPE_PRIORITY.MODAL, onDone));

  $effect(() => (dialogEl ? trapFocus(dialogEl) : undefined));

  $effect(() => {
    doneEl?.focus();
  });
</script>

<!-- The scrim is inert: only Done or Escape dismiss. The lists share one scroller, so Done stays
     inside the screen however long they are. -->
<div class="sc-dialog-scrim" role="presentation">
  <div
    class="sc-dialog sc-enter"
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    tabindex="-1"
    data-escape-home
    data-testid="settings-transfer-summary"
    bind:this={dialogEl}
  >
    <h2 id={titleId} class="panel-title">{title}</h2>
    <div class="body" use:scrollFade>
      <p>{message}</p>
      {#each groups as group (group.testId)}
        <div data-testid={group.testId}>
          <p>{group.heading}</p>
          {#if group.items.length > 0}
            <ul>
              {#each group.items as item, index (index)}<li>{item}</li>{/each}
            </ul>
          {/if}
        </div>
      {/each}
    </div>
    <div class="actions">
      <button type="button" class="btn-primary" data-testid="settings-summary-close" bind:this={doneEl} onclick={onDone}>{doneLabel}</button>
    </div>
  </div>
</div>

<style lang="scss">
  .sc-dialog-scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-popover);
  }
  // The heading and the Done row size to their content; the body takes the rest and scrolls.
  .sc-dialog {
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    padding: var(--space-3);
    max-width: min(90vw, 28rem);
    max-height: 90vh;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    gap: var(--gap-row);
  }
  .panel-title {
    margin: 0;
  }
  .body {
    min-height: 0;
    overflow-y: auto;
    display: grid;
    align-content: start;
    gap: var(--gap-row);
    p {
      margin: 0;
    }
    ul {
      margin: 0;
      padding-inline-start: var(--space-3);
    }
  }
  .actions {
    display: flex;
    justify-content: flex-end;
  }
  /* Touch-target floor (mobile invariant). */
  button {
    min-height: 44px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-1);
  }
</style>
