<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import ToolOptions from "./ToolOptions.svelte";
  import { toolControllerHost } from "./toolControllerHost.svelte";

  const t = getAppContext().t;
  const controller = $derived(toolControllerHost.current);
</script>

<div class="tool-options" data-testid="tool-options-panel">
  {#if controller}
    <ToolOptions {controller} />
  {:else}
    <p class="hint" data-testid="tool-options-empty">{t("tools.noOptions")}</p>
  {/if}
</div>

<style lang="scss">
  .tool-options {
    padding: var(--space-2);
  }
  .hint {
    overflow-wrap: anywhere;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
</style>
