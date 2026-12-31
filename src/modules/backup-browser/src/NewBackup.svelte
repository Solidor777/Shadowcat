<script lang="ts">
  import { createSubscriber, SvelteSet } from "svelte/reactivity";
  import { createWorldBackup, listBackupTypes } from "@shadowcat/core";
  import { docTypeLabel, documentName, getAppContext, longPressLabel, notifyBackedUp } from "@shadowcat/ui-kit";
  import { reportFailure, type ChecklistItem } from "./actions";
  import DocumentChecklist from "./DocumentChecklist.svelte";

  let {
    onback,
    onmade,
  }: {
    /** Returns to the list without backing anything up. */
    onback: () => void;
    /** Returns to the list once the backup is made. */
    onmade: () => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const checked = new SvelteSet<string>();

  /** The types listed: those with documents of their own, without the chat, which the world's and a
   * type's backup hold; `null` until the server has said. */
  let types = $state.raw<string[] | null>(null);
  let error = $state<string | null>(null);
  let name = $state("");
  let busy = $state(false);

  listBackupTypes(ctx.world).then(
    (counts) => (types = counts.filter((count) => count.standalone && count.doc_type !== "message").map((count) => count.doc_type)),
    (failure: unknown) => (error = failure instanceof Error ? failure.message : String(failure)),
  );

  /** The world's documents of those types, by type and then name. */
  const items = $derived.by((): ChecklistItem[] => {
    subscribe();
    return [...(types ?? [])]
      .sort((a, b) => ctx.compare(docTypeLabel(t, a), docTypeLabel(t, b)))
      .flatMap((type) =>
        ctx.documents
          .query(type)
          .map((doc): ChecklistItem => ({ id: doc.id, docType: type, name: documentName(ctx, doc), parentId: doc.parent_id }))
          .sort((a, b) => ctx.compare(a.name ?? "", b.name ?? "")),
      );
  });
  /** The chosen ids; a document deleted since it was chosen drops out. */
  const chosen = $derived(items.filter((item) => checked.has(item.id)).map((item) => item.id));

  /**
   * Backs the chosen documents up as one item and says so.
   * @param event The form's submit event.
   * @returns Once the server answered.
   * @example
   * ```
   * declare const event: SubmitEvent;
   * await submit(event);
   * ```
   */
  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    busy = true;
    try {
      const made = await createWorldBackup(ctx.world, { scope: { kind: "documents", ids: chosen }, name: name.trim() || undefined });
      notifyBackedUp(ctx, made, null);
      onmade();
    } catch (failure) {
      reportFailure(ctx, failure);
      busy = false;
    }
  }
</script>

<form class="new-backup" aria-label={t("backupBrowser.newTitle")} onsubmit={submit}>
  <header>
    <button type="button" onclick={onback}>{t("backupBrowser.back")}</button>
    <h3>{t("backupBrowser.newTitle")}</h3>
  </header>
  <input type="text" bind:value={name} placeholder={t("backupBrowser.name")} aria-label={t("backupBrowser.name")} />
  <div class="list">
    {#if error !== null}
      <p role="alert">{t("backupBrowser.failed", { message: error })}</p>
    {:else if types === null}
      <p class="hint" role="status">{t("backupBrowser.loading")}</p>
    {:else}
      <DocumentChecklist {items} {checked} fill />
    {/if}
  </div>
  <button
    type="submit"
    class="btn-primary"
    disabled={busy || chosen.length === 0}
    title={t("backupBrowser.inside")}
    use:longPressLabel={{ label: t("backupBrowser.inside") }}
  >
    {t("backupBrowser.backUpCount", { count: chosen.length })}
  </button>
</form>

<style lang="scss">
  .new-backup {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--gap-row);
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
  header button {
    min-width: 44px;
    min-height: 44px;
  }
  h3,
  .hint {
    margin: 0;
  }
  .hint {
    color: var(--text-muted);
  }
  .list {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  input:where(:not([type="checkbox"], [type="radio"])),
  .btn-primary {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
