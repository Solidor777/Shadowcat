<script lang="ts">
  import { getBackupDocument, type WireDocument } from "@shadowcat/core";
  import { SystemTreeEditor, docTypeLabel, getAppContext, scrollFade } from "@shadowcat/ui-kit";

  let {
    item,
    document,
    onback,
  }: {
    /** The checkpoint or backup that holds the document. */
    item: string;
    /** The document's id. */
    document: string;
    /** Returns to the list. */
    onback: () => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  let saved = $state.raw<WireDocument | null>(null);
  let error = $state<string | null>(null);

  /** The document with what it says first and its bookkeeping fields after. */
  const shown = $derived.by(() => {
    if (saved === null) return null;
    const { engine, system, embedded, ...bookkeeping } = saved;
    return { engine, system, embedded, ...bookkeeping };
  });

  $effect(() => {
    const wanted = { item, document };
    saved = null;
    error = null;
    let stale = false;
    getBackupDocument(ctx.world, wanted.item, wanted.document).then(
      (read) => {
        if (!stale) saved = read;
      },
      (failure: unknown) => {
        if (!stale) error = failure instanceof Error ? failure.message : String(failure);
      },
    );
    return () => (stale = true);
  });
</script>

<section class="saved-document" aria-label={t("backupBrowser.savedDocument")}>
  <header>
    <button type="button" onclick={onback}>{t("backupBrowser.back")}</button>
    <h3>{saved ? (saved.name ?? docTypeLabel(t, saved.doc_type)) : t("backupBrowser.savedDocument")}</h3>
  </header>
  <div class="body" use:scrollFade>
    {#if error !== null}
      <p role="alert">{t("backupBrowser.failed", { message: error })}</p>
    {:else if saved === null}
      <p role="status">{t("backupBrowser.loading")}</p>
    {:else}
      <SystemTreeEditor doc={saved} basePath="" root={shown} readOnly wrapText />
    {/if}
  </div>
</section>

<style lang="scss">
  .saved-document {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    background: var(--surface-base);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    button {
      min-width: 44px;
      min-height: 44px;
    }
  }
  h3 {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
</style>
