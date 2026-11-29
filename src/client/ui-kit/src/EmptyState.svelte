<script lang="ts">
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";
  import type { IconName } from "./icons";

  let {
    icon,
    message,
    actionLabel,
    onaction,
  }: {
    /** The `ICONS` key of the icon drawn above the line. */
    icon: IconName;
    /** The translated line explaining why there is nothing to show. */
    message: string;
    /** The translated label of the single action button; no button renders without it. */
    actionLabel?: string;
    /** Called when the action button is pressed. */
    onaction?: () => void;
  } = $props();
</script>

<div class="sc-empty-state">
  <span class="sc-empty-state-icon"><Icon svg={ICONS[icon]} size="2rem" /></span>
  <p class="sc-empty-state-message">{message}</p>
  {#if actionLabel}
    <button type="button" class="sc-empty-state-action" onclick={() => onaction?.()}>{actionLabel}</button>
  {/if}
</div>

<style lang="scss">
  .sc-empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    padding: var(--space-4);
    text-align: center;
    color: var(--text-secondary);
  }
  .sc-empty-state-message {
    margin: 0;
  }
  .sc-empty-state-action {
    min-height: var(--input-height-coarse);
    cursor: pointer;
  }
</style>
