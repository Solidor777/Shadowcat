<script lang="ts">
  import { untrack } from "svelte";
  import { listWorldBackups } from "@shadowcat/core";
  import type { BackupNavTarget } from "@shadowcat/ui-kit";
  import type { CheckpointRef, SavedRow } from "@shadowcat/types";
  import { EmptyState, createArrowGroup, getAppContext, scrollFade } from "@shadowcat/ui-kit";
  import { MAX_PAGE, askRestore, besideBackup, type BackupFilterState, type RowOf } from "./actions";
  import BackupFilters from "./BackupFilters.svelte";
  import CheckpointRow from "./CheckpointRow.svelte";
  import NewBackup from "./NewBackup.svelte";
  import SavedDocument from "./SavedDocument.svelte";
  import SavedRowHead from "./SavedRowHead.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  /** The saved document being shown. */
  interface Viewing {
    /** The checkpoint or backup that holds it. */
    item: string;
    /** Its id. */
    document: string;
  }

  /** A checkpoint opened from one document's saved versions. */
  interface Holder extends CheckpointRef {
    /** The document, shown ready to restore from it. */
    document: string;
  }

  /** Rows asked for at a time. */
  const PAGE = 50;
  /** How close to the list's end, in pixels, scrolling loads the next page. */
  const NEAR_END_PX = 200;

  /**
   * The filter that narrows nothing.
   * @returns A new filter state.
   * @example
   * ```
   * filter = unfiltered();
   * ```
   */
  const unfiltered = (): BackupFilterState => ({ q: "", tags: [], docType: "", scope: "", automatic: false });

  let filter = $state.raw<BackupFilterState>(unfiltered());
  /** The one document whose saved versions are listed, or `null` for the whole list. */
  let versionsOf = $state.raw<Extract<BackupNavTarget, Record<"document", string>> | null>(null);
  /** The checkpoint opened from one of those versions, which then stands alone in the list. */
  let holder = $state.raw<Holder | null>(null);
  let rows = $state.raw<SavedRow[]>([]);
  let nextOffset = $state<number | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let viewing = $state.raw<Viewing | null>(null);
  let listEl = $state<HTMLElement | null>(null);
  let rootEl = $state<HTMLElement | null>(null);
  /** Counts requests, so a reply that a later request overtook is dropped. */
  let asked = 0;
  /** Whether the view that makes a backup stands in the list's place. */
  let creating = $state(false);

  /**
   * A row's key in the list; a damaged file has no id to go by.
   * @param row The row.
   * @returns The key.
   * @example
   * ```
   * declare const row: SavedRow;
   * rowKey(row);
   * ```
   */
  const rowKey = (row: SavedRow): string => (row.kind === "damaged" ? `damaged:${row.file}` : `${row.kind}:${row.id}`);
  const filtered = $derived(
    filter.q !== "" || filter.tags.length > 0 || filter.docType !== "" || filter.scope !== "" || filter.automatic,
  );

  /**
   * Fetches rows from `offset` on, until `wanted` of them are there or the list ends.
   * @param offset Where to start; `0` replaces the list.
   * @param wanted How many rows to fetch.
   * @returns Once the rows or the failure are shown.
   * @example
   * ```
   * await load(0, PAGE);
   * ```
   */
  async function load(offset: number, wanted: number): Promise<void> {
    const mine = ++asked;
    const kept = offset === 0 ? [] : rows;
    // The server has no request for one checkpoint, so it is found in the unnarrowed list.
    const only = holder?.id;
    const query = only
      ? {}
      : {
          q: filter.q,
          tags: filter.tags,
          doc_type: filter.docType || undefined,
          scope: filter.scope || undefined,
          automatic: filter.automatic || undefined,
          document: versionsOf?.document,
        };
    loading = true;
    error = null;
    try {
      const got: SavedRow[] = [];
      let next: number | null = offset;
      while (next !== null && got.length < wanted) {
        const page: Awaited<ReturnType<typeof listWorldBackups>> = await listWorldBackups(ctx.world, {
          ...query,
          offset: next,
          limit: only ? MAX_PAGE : Math.min(MAX_PAGE, wanted - got.length),
        });
        if (mine !== asked) return;
        got.push(...(only ? page.rows.filter((row) => row.kind === "checkpoint" && row.id === only) : page.rows));
        next = only && got.length > 0 ? null : page.next_offset;
      }
      rows = [...kept, ...got];
      nextOffset = next;
    } catch (failure) {
      if (mine !== asked) return;
      error = failure instanceof Error ? failure.message : String(failure);
    }
    loading = false;
  }

  /**
   * Reads again as many rows as are shown, after something changed.
   * @returns Nothing.
   * @example
   * ```
   * reload();
   * ```
   */
  function reload(): void {
    void load(0, Math.max(PAGE, rows.length));
  }

  /**
   * Loads the next page once the list is scrolled near its end.
   * @returns Nothing.
   * @example
   * ```
   * loadMore();
   * ```
   */
  function loadMore(): void {
    const el = listEl;
    if (!el || loading || nextOffset === null) return;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - NEAR_END_PX) return;
    void load(nextOffset, PAGE);
  }

  // A request from a document's menu or the settings; declared before the loading effect so the
  // first load already has it.
  $effect.pre(() => {
    const target = ctx.backupNav.pending();
    if (!target) return;
    ctx.backupNav.consume();
    creating = false;
    viewing = null;
    versionsOf = "document" in target ? target : null;
    holder = null;
    filter = {
      ...unfiltered(),
      ...("scope" in target ? { scope: target.scope } : {}),
      ...("docType" in target ? { docType: target.docType } : {}),
    };
  });

  $effect(() => {
    void filter;
    void versionsOf;
    void holder;
    untrack(() => void load(0, PAGE));
  });

  // A first page that does not fill the list cannot be scrolled, so it asks for the next itself.
  $effect(() => {
    if (!loading && error === null && rows.length > 0 && listEl && listEl.clientHeight > 0) loadMore();
  });

  // The panel stays mounted while it is hidden, and backups are made elsewhere meanwhile: showing
  // it again reads the list again.
  $effect(() => {
    const root = rootEl;
    if (!root) return;
    let hidden = false;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === 0) hidden = true;
      else if (hidden) {
        hidden = false;
        reload();
      }
    });
    observer.observe(root);
    return () => observer.disconnect();
  });

  // The row list is one Tab stop: arrow keys move between the rows' name buttons.
  $effect(() => {
    const list = listEl;
    if (list === null) return;
    return createArrowGroup({ getItems: () => [...list.querySelectorAll<HTMLElement>(":scope > .row > .head > .name")], orientation: "vertical" }).attach(list);
  });

  /**
   * Returns from making a backup to the whole list, unnarrowed, so the new row is in it.
   * @returns Nothing.
   * @example
   * ```
   * showMade();
   * ```
   */
  function showMade(): void {
    creating = false;
    viewing = null;
    versionsOf = null;
    holder = null;
    filter = unfiltered();
  }

  /**
   * Restores one single backup.
   * @param row The backup.
   * @returns `true` when the restore ran.
   * @example
   * ```
   * declare const row: RowOf<"backup">;
   * await restoreSingle(row);
   * ```
   */
  async function restoreSingle(row: RowOf<"backup">): Promise<boolean> {
    const chosen = await besideBackup(ctx.world, row.id);
    return askRestore(ctx, row.id, {}, { item: row, chosen, settings: null });
  }
</script>

<div class="backup-browser" bind:this={rootEl}>
  <header>
    <h2 class="panel-title">{t("backupBrowser.title")}</h2>
    {#if !creating}
      <button type="button" class="new" onclick={() => (creating = true)}>{t("backupBrowser.new")}</button>
    {/if}
  </header>
  {#if creating}
    <NewBackup onback={() => (creating = false)} onmade={showMade} />
  {:else}
    <BackupFilters
      {filter}
      onChange={(next) => {
        holder = null;
        filter = next;
      }}
    />
    {#if holder}
      <button
        type="button"
        class="chip"
        aria-label={t("backupBrowser.leaveCheckpoint", { name: holder.name })}
        onclick={() => (holder = null)}
      >{holder.name} ×</button>
    {:else if versionsOf}
      <button
        type="button"
        class="chip"
        aria-label={t("backupBrowser.removeVersions", { name: versionsOf.name ?? t("backupBrowser.oneDocument") })}
        onclick={() => (versionsOf = null)}
      >{versionsOf.name ?? t("backupBrowser.oneDocument")} ×</button>
    {/if}
    <div class="columns" class:viewing={viewing !== null}>
      <div class="scroll" use:scrollFade onscroll={loadMore} bind:this={listEl} role="list">
        {#each rows as row (rowKey(row))}
          <div class="row" role="listitem">
            {#if row.kind === "checkpoint"}
              <CheckpointRow {row} held={holder?.id === row.id ? holder.document : undefined} onopen={(item, document) => (viewing = { item, document })} onchanged={reload} />
            {:else if row.kind === "backup"}
              <SavedRowHead
                {row}
                onname={() => (viewing = { item: row.id, document: row.id.split(".")[0] })}
                onrestore={() => restoreSingle(row)}
                onholder={(checkpoint) => (holder = { ...checkpoint, document: row.id.split(".")[0] })}
                onchanged={reload}
              />
            {:else}
              <SavedRowHead {row} onchanged={reload} />
            {/if}
          </div>
        {/each}
        {#if error !== null}
          <p class="error" role="alert">{t("backupBrowser.failed", { message: error })}</p>
          <button type="button" onclick={reload}>{t("backupBrowser.retry")}</button>
        {:else if loading}
          <p class="hint" role="status">{t("backupBrowser.loading")}</p>
        {:else if rows.length === 0}
          <EmptyState icon="archive" message={t(filtered || versionsOf ? "backupBrowser.noMatch" : "backupBrowser.empty")} />
        {/if}
      </div>
      {#if viewing}
        <div class="document">
          <SavedDocument item={viewing.item} document={viewing.document} onback={() => (viewing = null)} />
        </div>
      {/if}
    </div>
  {/if}
</div>

<style lang="scss">
  .backup-browser {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    height: 100%;
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--gap-group);
  }
  .new {
    min-width: 44px;
    min-height: 2rem;
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  .chip {
    align-self: flex-start;
    max-width: 100%;
    min-height: 2rem;
    padding: 0 var(--space-2);
    border-radius: 1rem;
    overflow-wrap: anywhere;
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  .columns {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: var(--gap-group);
  }
  .scroll {
    min-height: 0;
    overflow: auto;
  }
  .row {
    border-bottom: 1px solid var(--border);
    padding: var(--space-1) 0;
  }
  // Narrow, the saved document covers the list.
  .document {
    position: absolute;
    inset: 0;
    min-height: 0;
  }
  @container (min-width: 36rem) {
    .columns.viewing {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
    .document {
      position: static;
    }
  }
  .hint {
    color: var(--text-muted);
  }
  .error {
    color: var(--danger);
  }
</style>
