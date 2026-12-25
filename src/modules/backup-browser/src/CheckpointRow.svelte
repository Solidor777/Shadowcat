<script lang="ts">
  import { onMount } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import type { SavedRow } from "@shadowcat/types";
  import { getAppContext, type ContextMenuItem } from "@shadowcat/ui-kit";
  import { allHeld, askRename, askRestore, reportFailure, type ChecklistItem, type Held, type RowOf } from "./actions";
  import DocumentChecklist from "./DocumentChecklist.svelte";
  import SavedRowHead from "./SavedRowHead.svelte";

  let {
    row,
    held: wanted,
    onopen,
    onchanged,
  }: {
    /** The checkpoint. */
    row: RowOf<"checkpoint">;
    /** A document to show ready to restore: the folder starts open, with it and what was in it
     * checked. */
    held?: string;
    /** Called to show one of its documents as it was saved. */
    onopen: (item: string, document: string) => void;
    /** Called once something about the saved items changed. */
    onchanged: () => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  const settingsBackup = $derived(row.scope.kind === "settings");
  const checked = new SvelteSet<string>();
  let expanded = $state(false);
  let held = $state.raw<Held | null>(null);
  let error = $state<string | null>(null);

  const items = $derived(
    (held?.entries ?? []).map(
      (entry): ChecklistItem => ({ id: entry.document, docType: entry.doc_type, name: entry.name, parentId: entry.parent_id }),
    ),
  );

  /**
   * Reads the checkpoint's documents, once.
   * @returns What it holds.
   * @example
   * ```
   * const { entries } = await load();
   * ```
   */
  async function load(): Promise<Held> {
    held ??= await allHeld(ctx.world, row.id);
    return held;
  }

  /**
   * Unfolds or folds the folder; unfolding reads its documents.
   * @returns Once they are shown or the failure is.
   * @example
   * ```
   * await toggle();
   * ```
   */
  async function toggle(): Promise<void> {
    expanded = !expanded;
    if (!expanded) return;
    error = null;
    try {
      await load();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
  }

  /**
   * Checks a document of the checkpoint and everything that sat under it.
   * @param id The document.
   * @returns Nothing; changes `checked`.
   * @example
   * ```
   * checkWithContents("d1");
   * ```
   */
  function checkWithContents(id: string): void {
    checked.add(id);
    for (const entry of held?.entries ?? []) if (entry.parent_id === id) checkWithContents(entry.document);
  }

  onMount(() => {
    if (wanted !== undefined) void toggle().then(() => checkWithContents(wanted));
  });

  /**
   * Restores the checked documents, or the whole checkpoint when none is checked. The settings go
   * back only as a whole.
   * @returns `true` when the restore ran.
   * @example
   * ```
   * await restore();
   * ```
   */
  async function restore(): Promise<boolean> {
    const subject: SavedRow = row;
    if (checked.size === 0 && row.scope.kind === "world") {
      return askRestore(ctx, row.id, {}, { item: subject, chosen: null, settings: null });
    }
    const { entries, settings } = await load();
    if (checked.size === 0) {
      const chosen = settingsBackup ? null : entries;
      return askRestore(ctx, row.id, {}, { item: subject, chosen, settings });
    }
    const chosen = entries.filter((entry) => checked.has(entry.document));
    const documents = chosen.map((entry) => entry.document);
    return askRestore(ctx, row.id, { documents, children: false }, { item: subject, chosen, settings });
  }

  /**
   * Restores one document of the checkpoint, without what sat under it.
   * @param id The document.
   * @returns `true` when the restore ran.
   * @example
   * ```
   * await restoreOne("d1");
   * ```
   */
  async function restoreOne(id: string): Promise<boolean> {
    const { entries } = await load();
    const entry = entries.find((e) => e.document === id);
    if (!entry) return false;
    const item: SavedRow = {
      kind: "backup",
      id: entry.backup,
      doc_type: entry.doc_type,
      document_name: entry.name,
      name: entry.name ?? "",
      tags: [],
      made_at: row.made_at,
      made_by: row.made_by,
      automatic: row.automatic,
      bytes: 0,
      alone: false,
      checkpoints: [],
    };
    return askRestore(ctx, row.id, { documents: [id], children: false }, { item, chosen: entries, settings: null });
  }

  /**
   * One document's menu inside the folder.
   * @param id The document.
   * @returns Restore and Rename.
   * @example
   * ```
   * documentMenu("d1");
   * ```
   */
  function documentMenu(id: string): ContextMenuItem[] {
    const entry = held?.entries.find((e) => e.document === id);
    if (!entry) return [];
    const run = (action: () => Promise<boolean>): void => {
      void action()
        .then((done) => (done ? onchanged() : undefined))
        .catch((failure: unknown) => reportFailure(ctx, failure));
    };
    const rename: ContextMenuItem = {
      id: "rename",
      labelKey: "backupBrowser.rename",
      action: () =>
        run(async () => {
          const done = await askRename(ctx, entry.backup, entry.name ?? "");
          if (done) ctx.notify(t("backupBrowser.keptSingle"), "info");
          return done;
        }),
    };
    return [{ id: "restore", labelKey: "backupBrowser.restore", action: () => run(() => restoreOne(id)) }, rename];
  }
</script>

<SavedRowHead {row} {expanded} onname={() => void toggle()} onrestore={restore} {onchanged} />
{#if expanded}
  <div class="inside">
    {#if error !== null}
      <p class="error" role="alert">{t("backupBrowser.failed", { message: error })}</p>
    {:else if held === null}
      <p class="hint" role="status">{t("backupBrowser.loading")}</p>
    {:else}
      <DocumentChecklist
        {items}
        checked={settingsBackup ? null : checked}
        onopen={(document) => onopen(row.id, document)}
        menu={settingsBackup ? undefined : documentMenu}
      />
      {#if held.settings}
        <h3>{t("backupBrowser.modules")}</h3>
        {#if held.settings.modules.length === 0}
          <p class="hint">{t("backupBrowser.noModules")}</p>
        {:else}
          <ul>
            {#each held.settings.modules as module (module.id)}<li>{module.id}</li>{/each}
          </ul>
        {/if}
        <h3>{t("backupBrowser.permissions")}</h3>
        <pre>{JSON.stringify(held.settings.permissions, null, 2)}</pre>
        {#if held.settings.port_forwarding !== null}
          <h3>{t("backupBrowser.portForwarding")}</h3>
          <p>{t(held.settings.port_forwarding ? "backupBrowser.on" : "backupBrowser.off")}</p>
        {/if}
      {/if}
    {/if}
  </div>
{/if}

<style lang="scss">
  .inside {
    border-inline-start: 2px solid var(--border);
    padding-inline-start: var(--space-1);
  }
  .hint {
    color: var(--text-muted);
  }
  .error {
    color: var(--danger);
  }
  h3 {
    margin: var(--space-2) 0 var(--space-1);
    font-size: var(--font-size-label);
  }
  pre {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: var(--font-size-caption);
  }
</style>
