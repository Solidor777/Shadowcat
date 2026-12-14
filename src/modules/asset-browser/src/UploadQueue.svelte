<script lang="ts">
  import { getAppContext, Icon, ICONS, scrollFade } from "@shadowcat/ui-kit";
  import type { UploadQueue } from "./uploadQueueModel.svelte";

  let {
    queue,
  }: {
    /** The browser's upload queue (stable ref). */
    queue: UploadQueue;
  } = $props();

  const { t } = getAppContext();

  const visible = $derived(queue.entries.length > 0);
</script>

{#if visible}
  <div class="upload-queue" data-testid="upload-queue" use:scrollFade>
    {#each queue.entries as e (e.id)}
      <div class="entry" data-testid="upload-entry" data-status={e.status}>
        <span class="name">{e.file.name}</span>
        {#if e.status === "uploading" || e.status === "queued"}
          <progress max={e.total} value={e.sent}></progress>
          <button type="button" data-testid={"upload-cancel-" + e.id} onclick={() => queue.cancel(e.id)}>
            {t("assetBrowser.pickCancel")}
          </button>
        {:else if e.status === "error"}
          <span class="error">{e.error}</span>
          <button type="button" data-testid={"upload-retry-" + e.id} onclick={() => queue.retry(e.id)}>
            {t("assetBrowser.uploadRetry")}
          </button>
        {:else if e.error}
          <span class="warn">{t("assetBrowser.uploadPartial")}</span>
        {:else}
          <span class="ok"><Icon svg={ICONS.check} label={t("assetBrowser.uploadDone")} /></span>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style lang="scss">
  .upload-queue {
    flex: none;
    max-height: 8rem;
    overflow-y: auto;
    border-top: 1px solid var(--border);
    padding: var(--space-1) var(--space-2);
    font-size: var(--font-size-label);
  }
  .entry {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
    min-height: 1.75rem;
    .name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    progress {
      width: 6rem;
    }
    // The reason takes its own line below the name and the button, so a long one never
    // squeezes the file name out of a narrow panel.
    .error {
      order: 1;
      flex-basis: 100%;
      color: var(--danger);
    }
    .warn {
      color: var(--warning);
    }
    .ok {
      color: var(--success);
    }
  }
</style>
