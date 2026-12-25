<script lang="ts">
  import { fmtBytes, updateWorldBackup } from "@shadowcat/core";
  import type { CheckpointRef, SavedRow } from "@shadowcat/types";
  import {
    ContextMenu,
    RowMenuButton,
    TagChips,
    Icon,
    ICONS,
    createContextMenuTrigger,
    docTypeLabel,
    getAppContext,
    type ContextMenuItem,
    type ContextMenuRequest,
  } from "@shadowcat/ui-kit";
  import { askDelete, askRename, reportFailure, rowName, type RowOf } from "./actions";

  let {
    row,
    expanded,
    onname,
    onrestore,
    onholder,
    onchanged,
  }: {
    /** The checkpoint, backup or damaged file. */
    row: SavedRow;
    /** Whether a checkpoint's documents are shown; left out for a row that does not unfold. */
    expanded?: boolean;
    /** Opens the row: unfolds a checkpoint, or shows a backup's document. */
    onname?: () => void;
    /** Restores from this row; left out for a damaged file. */
    onrestore?: () => Promise<unknown>;
    /** Opens one of the checkpoints that hold a version. */
    onholder?: (checkpoint: CheckpointRef) => void;
    /** Called once the row was renamed, tagged or deleted. */
    onchanged: () => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  let menu = $state<ContextMenuRequest | null>(null);
  let editingTags = $state(false);

  /**
   * The words for what a row holds.
   * @param saved The row.
   * @returns "World", a type, a document's name, a count, or "Settings".
   * @example
   * ```
   * declare const saved: RowOf<"backup">;
   * scopeWords(saved);
   * ```
   */
  function scopeWords(saved: RowOf<"checkpoint" | "backup">): string {
    const capital = (word: string): string => word.charAt(0).toLocaleUpperCase() + word.slice(1);
    if (saved.kind === "backup") return saved.document_name ?? capital(docTypeLabel(t, saved.doc_type));
    const scope = saved.scope;
    if (scope.kind === "type") return capital(docTypeLabel(t, scope.doc_type, true));
    if (scope.kind === "documents") {
      const only = scope.ids.length === 1 ? ctx.documents.get(scope.ids[0])?.name : null;
      return only ?? ctx.plural("backupBrowser.documentCount", scope.ids.length, { n: scope.ids.length });
    }
    return t(scope.kind === "world" ? "backupBrowser.scopeWorld" : "backupBrowser.scopeSettings");
  }

  /**
   * Runs one row action, then tells the list; a failure becomes a notice.
   * @param action Resolves `true` (or anything but `false`) when something changed.
   * @returns Once the action settled.
   * @example
   * ```
   * await run(() => askDelete(ctx, row));
   * ```
   */
  async function run(action: () => Promise<unknown>): Promise<void> {
    try {
      if ((await action()) !== false) onchanged();
    } catch (error) {
      reportFailure(ctx, error);
    }
  }

  /**
   * The row menu's entries. A damaged file offers only Delete, a checkpoint that is part of a
   * server backup offers no Delete, and a version that lies only in a checkpoint has neither Tags
   * nor Delete.
   * @returns The items.
   * @example
   * ```
   * menuItems();
   * ```
   */
  function menuItems(): ContextMenuItem[] {
    const id = row.id;
    if (id === null) return [];
    const items: ContextMenuItem[] = [];
    // A version with no file of its own has nothing to tag or delete; naming it gives it one.
    const alone = row.kind !== "backup" || row.alone;
    if (row.kind !== "damaged") {
      if (onrestore) items.push({ id: "restore", labelKey: "backupBrowser.restore", action: () => void run(onrestore) });
      items.push({ id: "rename", labelKey: "backupBrowser.rename", action: () => void run(() => askRename(ctx, id, row.name)) });
      if (alone) items.push({ id: "tags", labelKey: "backupBrowser.tags", action: () => (editingTags = !editingTags) });
    }
    if (alone && (row.kind !== "checkpoint" || row.server === null)) {
      items.push({ id: "delete", labelKey: "common.delete", danger: true, action: () => void run(() => askDelete(ctx, row)) });
    }
    return items;
  }

  const trigger = createContextMenuTrigger({ getItems: menuItems, onOpen: (request) => (menu = request) });
</script>

<div class="head" role="group" aria-label={rowName(row)} {...trigger}>
  <button type="button" class="name btn-ghost" aria-expanded={expanded} disabled={!onname} onclick={onname}>
    {#if expanded !== undefined}
      <Icon svg={expanded ? ICONS.caretDown : ICONS.caretRight} />
    {/if}
    <span class="title">{rowName(row)}</span>
    {#if row.kind === "damaged"}
      <span class="badge danger">{t("backupBrowser.damaged")}</span>
      <span class="meta">{row.reason}</span>
    {:else}
      {#if row.kind === "checkpoint" && row.server !== null}<span class="badge">{t("backupBrowser.server")}</span>{/if}
      {#if row.automatic !== null}<span class="badge">{t("backupBrowser.auto")}</span>{/if}
      <!-- A version that lies only in a checkpoint has no size of its own. -->
      <span class="meta">{scopeWords(row)} · {new Date(row.made_at).toLocaleString()}{row.kind === "checkpoint" || row.alone ? ` · ${fmtBytes(row.bytes)}` : ""}</span>
      {#each row.tags as tag (tag)}<span class="tag">{tag}</span>{/each}
    {/if}
  </button>
  <RowMenuButton getItems={menuItems} label={t("backupBrowser.actions", { name: rowName(row) })} onOpen={(request) => (menu = request)} />
</div>
{#if row.kind === "backup" && row.checkpoints.length > 0}
  <div class="held">
    <span>{t("backupBrowser.heldBy")}</span>
    {#each row.checkpoints as checkpoint (checkpoint.id)}
      <button type="button" class="holder" onclick={() => onholder?.(checkpoint)}>{checkpoint.name}</button>
    {/each}
  </div>
{/if}
{#if editingTags && row.kind !== "damaged"}
  <div class="tag-editor">
    <TagChips
      tags={row.tags}
      onChange={(tags) => void run(() => updateWorldBackup(ctx.world, row.id, { tags }))}
      placeholder={t("backupBrowser.addTag")}
      removeLabel={(tag) => t("backupBrowser.removeTag", { tag })}
      testIdPrefix="backup-tag"
    />
  </div>
{/if}
{#if menu}
  <ContextMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => (menu = null)} />
{/if}

<style lang="scss">
  .head {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    // A held touch opens the row menu, so the browser's own callout must not claim the gesture.
    -webkit-touch-callout: none;
  }
  .name {
    flex: 1;
    min-width: 0;
    min-height: var(--input-height-coarse);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    text-align: left;
    color: var(--text-primary);
    cursor: pointer;
    &:disabled {
      cursor: default;
      opacity: 1;
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .title {
    overflow-wrap: anywhere;
  }
  .meta {
    flex-basis: 100%;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    overflow-wrap: anywhere;
  }
  .badge,
  .tag {
    padding: 0 var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    font-size: var(--font-size-caption);
  }
  .badge {
    border-color: var(--accent);
    color: var(--accent);
  }
  .badge.danger {
    border-color: var(--danger);
    color: var(--danger);
  }
  .held {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
  .holder {
    min-width: 44px;
    min-height: 2rem;
    overflow-wrap: anywhere;
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  .tag-editor {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
</style>
