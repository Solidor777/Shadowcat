<script lang="ts" module>
  /** One document in a checklist. */
  export interface ChecklistItem {
    /** The document's id. */
    id: string;
    /** Its type. */
    docType: string;
    /** Its name, or `null` when it has none. */
    name: string | null;
    /** The document it sits under, or `null`. */
    parentId: string | null;
  }
</script>

<script lang="ts">
  import type { SvelteSet } from "svelte/reactivity";
  import {
    ContextMenu,
    RowMenuButton,
    Select,
    createRowMenuTriggers,
    docTypeLabel,
    getAppContext,
    scrollFade,
    type ContextMenuItem,
    type ContextMenuRequest,
  } from "@shadowcat/ui-kit";

  let {
    items,
    checked,
    onopen,
    menu,
    fill = false,
  }: {
    /** The documents, in any order; a child is drawn under its parent. */
    items: ChecklistItem[];
    /** The checked ids, changed in place; `null` draws no checkboxes. */
    checked: SvelteSet<string> | null;
    /** Called when a document's name is chosen. */
    onopen?: (id: string) => void;
    /** A row's menu entries; a row with none has no menu. */
    menu?: (id: string) => ContextMenuItem[];
    /** Fills the parent's height: the search field and type filter are always there, and only the rows scroll. */
    fill?: boolean;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  /** Above this many documents the list gets a search field and a type filter. */
  const FILTER_ABOVE = 50;

  let query = $state("");
  let docType = $state("");
  let openMenu = $state<ContextMenuRequest | null>(null);

  /**
   * What a document is called: its name, or else its type.
   * @param item The document.
   * @returns The label.
   * @example
   * ```
   * label(item);
   * ```
   */
  const label = (item: ChecklistItem): string => item.name ?? docTypeLabel(t, item.docType);

  /** The documents under each parent; one whose parent is not listed counts as a root. */
  const children = $derived.by((): Map<string | null, ChecklistItem[]> => {
    const listed = new Set(items.map((item) => item.id));
    const byParent = new Map<string | null, ChecklistItem[]>();
    for (const item of items) {
      const parent = item.parentId !== null && listed.has(item.parentId) ? item.parentId : null;
      const siblings = byParent.get(parent);
      if (siblings) siblings.push(item);
      else byParent.set(parent, [item]);
    }
    return byParent;
  });

  /** One line of the list. */
  interface Line {
    /** The document. */
    item: ChecklistItem;
    /** How many documents it sits under. */
    depth: number;
  }

  /** Every document with its depth, parents before their children. */
  const tree = $derived.by((): Line[] => {
    const rows: Line[] = [];
    /**
     * Adds the documents under `parent`, each followed by its own.
     * @param parent The parent's id, or `null` for the roots.
     * @param depth How deep its children sit.
     * @example
     * ```
     * walk(null, 0);
     * ```
     */
    const walk = (parent: string | null, depth: number): void => {
      for (const item of children.get(parent) ?? []) {
        rows.push({ item, depth });
        walk(item.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  });

  const filtering = $derived(query.trim() !== "" || docType !== "");
  const shown = $derived.by(() => {
    if (!filtering) return tree;
    const wanted = query.trim().toLocaleLowerCase();
    return tree
      .filter(({ item }) => (docType === "" || item.docType === docType) && label(item).toLocaleLowerCase().includes(wanted))
      .map(({ item }) => ({ item, depth: 0 }));
  });
  const types = $derived([...new Set(items.map((item) => item.docType))]);

  /**
   * Checks or unchecks a document and everything under it.
   * @param id The document.
   * @param on Whether to check.
   * @returns Nothing; changes `checked`.
   * @example
   * ```
   * check("d1", true);
   * ```
   */
  function check(id: string, on: boolean): void {
    if (on) checked?.add(id);
    else checked?.delete(id);
    for (const child of children.get(id) ?? []) check(child.id, on);
  }

  const rowMenu = createRowMenuTriggers(
    (id) => menu?.(id) ?? [],
    (request) => (openMenu = request),
  );
</script>

{#if fill || items.length > FILTER_ABOVE}
  <div class="filters">
    <input type="search" placeholder={t("backupBrowser.search")} aria-label={t("backupBrowser.search")} bind:value={query} />
    <Select
      label={t("backupBrowser.type")}
      options={[{ value: "", label: t("backupBrowser.anyType") }, ...types.map((type) => ({ value: type, label: docTypeLabel(t, type, true) }))]}
      value={docType}
      onchange={(value) => (docType = value)}
    />
  </div>
{/if}
<ul class:fill use:scrollFade>
  {#each shown as { item, depth } (item.id)}
    <li style:padding-inline-start="{depth}rem" {...rowMenu(item.id)}>
      {#if checked}
        <label class="box">
          <input
            type="checkbox"
            aria-label={t("backupBrowser.select", { name: label(item) })}
            checked={checked.has(item.id)}
            onchange={(e) => check(item.id, e.currentTarget.checked)}
          />
        </label>
      {/if}
      <button type="button" class="name btn-ghost" disabled={!onopen} onclick={() => onopen?.(item.id)}>
        <span>{label(item)}</span>
        {#if item.name !== null}<span class="meta">{docTypeLabel(t, item.docType)}</span>{/if}
      </button>
      {#if menu}
        <RowMenuButton getItems={() => menu(item.id)} label={t("backupBrowser.actions", { name: label(item) })} onOpen={(request) => (openMenu = request)} />
      {/if}
    </li>
  {/each}
</ul>
{#if openMenu}
  <ContextMenu items={openMenu.items} x={openMenu.x} y={openMenu.y} onClose={() => (openMenu = null)} />
{/if}

<style lang="scss">
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    input {
      flex: 1 1 8rem;
      min-width: 0;
    }
    @media (pointer: coarse) {
      input:where(:not([type="checkbox"], [type="radio"])),
      :global(.sc-select) {
        min-height: var(--input-height-coarse);
      }
    }
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  ul.fill {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  li {
    display: flex;
    align-items: center;
    -webkit-touch-callout: none;
  }
  .box {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    cursor: pointer;
  }
  .name {
    flex: 1;
    min-width: 0;
    min-height: var(--input-height-coarse);
    display: flex;
    align-items: center;
    gap: var(--space-1);
    text-align: left;
    color: var(--text-primary);
    overflow-wrap: anywhere;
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
  .meta {
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
</style>
