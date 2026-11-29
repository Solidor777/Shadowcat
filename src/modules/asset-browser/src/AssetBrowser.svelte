<script lang="ts">
  import { untrack } from "svelte";
  import type { Asset } from "@shadowcat/types";
  import { getAppContext, sizeClass, Icon, ICONS, type PickAssetOptions, Select } from "@shadowcat/ui-kit";
  import { queryAssets, patchAsset, bulkPatchAssets, type AssetQuery } from "@shadowcat/core";
  import FilterBar from "./FilterBar.svelte";
  import { queryFavoriteAssets } from "./favoritesListing";
  import type { FilterState } from "./filterState";
  import AssetGrid from "./AssetGrid.svelte";
  import AssetList from "./AssetList.svelte";
  import { getFavorites, toggleFavorite, getViewMode, setViewMode, type ViewMode } from "./favorites";
  import FolderTree from "./FolderTree.svelte";
  import { ROOT_DROP_ID } from "./folderOps";
  import type { DropResult } from "@shadowcat/core";
  import PreviewPane from "./PreviewPane.svelte";
  import BulkBar from "./BulkBar.svelte";
  import UploadQueue from "./UploadQueue.svelte";
  import { UploadQueue as UploadQueueModel } from "./uploadQueueModel.svelte";
  import PickConfirmBar from "./PickConfirmBar.svelte";

  let {
    mode,
    initialFilters,
    onConfirm,
    onCancel,
  }: {
    /** `manage` = the GM panel (mutations shown); `pick` = modal pick mode
     * (mutations hidden, selection confirm bar shown). */
    mode: "manage" | "pick";
    /** Pick mode's filter/arity presets, from the `pickAsset` request. */
    initialFilters?: PickAssetOptions;
    /** Pick mode: called with the picked ids in pick order. */
    onConfirm?: (ids: string[]) => void;
    /** Pick mode: called when the pick is dismissed without a choice. */
    onCancel?: () => void;
  } = $props();

  const { world, assets: resolver, onAssetChanged, t, notifyProgress } = getAppContext();

  // The pick request's presets seed the filter ONCE — the browser owns it afterward — so the
  // props are read untracked.
  const presets = untrack(() => initialFilters);
  let filter = $state<FilterState>({
    query: "",
    queryIsRegex: false,
    tags: presets?.tags ?? [],
    kind: presets?.kind,
    sort: "created",
    favoritesOnly: false,
  });
  let items = $state<Asset[]>([]);
  /** The account's favorite asset ids. */
  let favorites = $state<string[]>([]);
  /** The account's layout choice; both layouts share the selection and bulk state below. */
  let viewMode = $state<ViewMode>("grid");
  /** The listing shown by the grid or list: `items`, narrowed to the current favorites when that
   * filter is on (so an unstarred asset leaves at once, before the next fetch). */
  const ListingView = $derived(viewMode === "list" ? AssetList : AssetGrid);
  const displayed = $derived(
    filter.favoritesOnly ? items.filter((a) => favorites.includes(a.id)) : items,
  );
  let nextCursor = $state<string | null>(null);
  let selected = $state<string[]>([]);
  let error = $state<string | null>(null);
  /** The folder filtering the grid (`null` = all assets, recursive off). */
  let selectedFolder = $state<string | null>(null);
  /** Compact-mode drawer visibility for the folder tree. */
  let treeOpen = $state(false);
  const compact = $derived(sizeClass() === "compact");
  /** Mutation affordances render only in the managing panel, never pick mode. */
  const mutable = $derived(mode === "manage");
  /** The audio derivative container selection applied to uploads (`"both"` = the `.opus.ogg`
   * AND `.opus.webm` siblings — the default, since any file may be looped and a WebKit client
   * needs the WebM one). */
  let audioContainers = $state<"ogg" | "webm" | "both">("both");
  /** The folder tree, bound so the grid's tile drag can read its drop targets. */
  let tree = $state<ReturnType<typeof FolderTree> | null>(null);
  /** The drop resolution of an in-progress tile drag, shown on the tree's rows. */
  let assetDropHover = $state<DropResult | null>(null);
  /** The single selected asset shown in the preview pane, or null. */
  const previewAsset = $derived(
    selected.length === 1 ? (items.find((a) => a.id === selected[0]) ?? null) : null,
  );
  /** The browser's upload queue; refreshes the listing per created asset. */
  const uploads = new UploadQueueModel(world, () => void reload(), { t, notifyProgress });
  // Monotonic reload marker: a stale page resolving after a newer reload
  // started must not clobber the newer listing.
  let generation = 0;

  /** The `queryAssets` params for the current filter (`q` vs `name_regex`
   * exclusive on the toggle).
   * @returns The mapped query for the first page.
   * @example
   * ```
   * // private function; invoked by `reload`/`loadMore` below
   * void currentQuery();
   * ```
   */
  function currentQuery(): AssetQuery {
    return {
      folder: selectedFolder ?? undefined,
      recursive: selectedFolder ? true : undefined,
      q: filter.queryIsRegex ? undefined : filter.query || undefined,
      nameRegex: filter.queryIsRegex ? filter.query || undefined : undefined,
      tags: filter.tags.length > 0 ? filter.tags : undefined,
      kind: filter.kind,
      sort: filter.sort,
      limit: 200,
    };
  }

  /** Files dropped assets into the dropped-on folder, or out of any folder when the target is
   * the all-assets row (single patch or one bulk call), then refreshes the listing.
   * @param ids - The dragged asset ids.
   * @param targetId - The drop target: a folder id, or `ROOT_DROP_ID` for the world root.
   * @example
   * ```
   * // private function; wired to AssetGrid's onDropAssets below
   * void fileAssets(["a1"], "folder-1");
   * ```
   */
  async function fileAssets(ids: string[], targetId: string): Promise<void> {
    const folderId = targetId === ROOT_DROP_ID ? null : targetId;
    try {
      if (ids.length === 1) await patchAsset(ids[0], { folder_id: folderId });
      else await bulkPatchAssets(world, { ids, folder_id: folderId, add_tags: [], remove_tags: [] });
      await reload();
    } catch (e) {
      error = t("assetBrowser.error", { message: String(e) });
    }
  }

  /** Refetches the first page; the source of truth for the grid (assets are
   * REST resources, not store documents). `reconcile` self-heals any uuid
   * whose cache-bust state missed an `AssetChanged` frame.
   * @returns Resolves once `items` (or `error`) reflects the fresh page.
   * @example
   * ```
   * // private function; invoked from the mount/notice effect below
   * void reload();
   * ```
   */
  async function reload(): Promise<void> {
    const gen = ++generation;
    try {
      // Favorites-only fetches just the favorites, whole (no cursor); otherwise the first page.
      const fetched = filter.favoritesOnly
        ? { items: await queryFavoriteAssets(world, currentQuery(), favorites), next_cursor: null }
        : await queryAssets(world, currentQuery());
      if (gen !== generation) return;
      items = fetched.items;
      nextCursor = fetched.next_cursor;
      resolver.reconcile(fetched.items);
      error = null;
    } catch (e) {
      if (gen !== generation) return;
      error = t("assetBrowser.error", { message: String(e) });
    }
  }

  /** Appends the next keyset page when the grid scrolls near its end.
   * @returns Resolves once the page (if any) is appended.
   * @example
   * ```
   * // private function; wired to AssetGrid's onNearEnd below
   * void loadMore();
   * ```
   */
  async function loadMore(): Promise<void> {
    if (!nextCursor) return;
    const cursor = nextCursor;
    nextCursor = null; // claims the cursor so overlapping onNearEnd fires no duplicate fetch
    const gen = generation;
    try {
      const page = await queryAssets(world, { ...currentQuery(), cursor });
      if (gen !== generation) return;
      items = [...items, ...page.items];
      nextCursor = page.next_cursor;
      resolver.reconcile(page.items);
    } catch (e) {
      if (gen !== generation) return;
      nextCursor = cursor; // the page is still unread, so a later scroll can retry it
      error = t("assetBrowser.error", { message: String(e) });
    }
  }

  // Leading-edge debounce for filter-driven reloads: fire immediately, absorb
  // the burst, run once more with the final state if anything changed inside
  // the window.
  let cooldown: ReturnType<typeof setTimeout> | null = null;
  let trailing = false;

  /** Whether a filter change alters what the browser fetches. Every field does: the favorites
   * filter switches the listing between the paged query and the favorites' ids.
   * @param prev - The current filter.
   * @param next - The incoming filter.
   * @returns `true` when any server-side field differs.
   * @example
   * ```
   * // private function; used by `onFilterChange` below
   * declare const a: FilterState;
   * changesListing(a, { ...a, favoritesOnly: true }); // true
   * ```
   */
  function changesListing(prev: FilterState, next: FilterState): boolean {
    return (
      prev.query !== next.query ||
      prev.queryIsRegex !== next.queryIsRegex ||
      prev.favoritesOnly !== next.favoritesOnly ||
      prev.kind !== next.kind ||
      prev.sort !== next.sort ||
      prev.tags.length !== next.tags.length ||
      prev.tags.some((tag, i) => tag !== next.tags[i])
    );
  }

  /** Applies a filter change and schedules the (debounced) refetch.
   * @param next - The full next filter state from the bar.
   * @example
   * ```
   * // private function; wired to FilterBar's onChange below
   * declare const next: FilterState;
   * onFilterChange(next);
   * ```
   */
  function onFilterChange(next: FilterState): void {
    const refetch = changesListing(filter, next);
    filter = next;
    if (!refetch) return;
    if (cooldown) {
      trailing = true;
      return;
    }
    void reload();
    cooldown = setTimeout(() => {
      cooldown = null;
      if (trailing) {
        trailing = false;
        void reload();
      }
    }, 250);
  }

  /** Flips one asset's favorite state and adopts the stored list.
   * @param id - The asset id whose star was pressed.
   * @returns Resolves once the stored list is adopted (or `error` is set).
   * @example
   * ```
   * // private function; wired to the grid/list onToggleFavorite below
   * void flipFavorite("a1");
   * ```
   */
  async function flipFavorite(id: string): Promise<void> {
    try {
      favorites = await toggleFavorite(id);
    } catch (e) {
      error = t("assetBrowser.error", { message: String(e) });
    }
  }

  /** Switches the layout and stores the choice for the account.
   * @param mode - The chosen layout.
   * @returns Resolves once the choice is stored (or `error` is set).
   * @example
   * ```
   * // private function; wired to FilterBar's onViewModeChange below
   * void chooseViewMode("list");
   * ```
   */
  async function chooseViewMode(mode: ViewMode): Promise<void> {
    viewMode = mode;
    try {
      await setViewMode(mode);
    } catch (e) {
      error = t("assetBrowser.error", { message: String(e) });
    }
  }

  // Load the account's favorites and layout once. A failed read leaves the defaults (no
  // favorites, grid); the listing itself is unaffected.
  $effect(() => {
    void getFavorites().then(
      (ids) => {
        favorites = ids;
        if (filter.favoritesOnly) void reload(); // the mode was switched on before the list arrived
      },
      () => {},
    );
    void getViewMode().then(
      (mode) => (viewMode = mode),
      () => {},
    );
  });

  // Load on mount; reload when any asset notice lands (created/moved change
  // listings; deleted drops tiles; replaced re-renders thumbs at the bumped
  // version the resolver already reflects).
  $effect(() => {
    // Untracked: `reload` reads the filter, and only `onFilterChange` (debounced) and the folder
    // selection decide when a filter change refetches.
    untrack(() => void reload());
    return onAssetChanged(() => void reload());
  });

</script>

<div class="asset-browser" class:compact data-testid="asset-browser">
  <div class="layout">
    {#if !compact || treeOpen}
      <aside class="tree" data-testid="asset-browser-tree">
        <FolderTree
          bind:this={tree}
          {selectedFolder}
          {mutable}
          {assetDropHover}
          onSelectFolder={(id) => {
            selectedFolder = id;
            treeOpen = false;
            void reload();
          }}
          onDropFiles={mutable ? (files, folderId) => uploads.enqueue(files, folderId) : undefined}
        />
      </aside>
    {/if}
    <div
      class="content"
      role="presentation"
      ondragover={(e) => {
        if (mutable && e.dataTransfer?.types.includes("Files")) e.preventDefault();
      }}
      ondrop={(e) => {
        if (!mutable) return;
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length > 0) {
          e.preventDefault();
          uploads.enqueue(files, selectedFolder);
        }
      }}
    >
      {#if compact}
        <button
          type="button"
          class="tree-toggle"
          data-testid="tree-toggle"
          aria-expanded={treeOpen}
          aria-label={t("assetBrowser.folders")}
          onclick={() => (treeOpen = !treeOpen)}
        ><Icon svg={ICONS.folder} /></button>
      {/if}
      <FilterBar
        {filter}
        onChange={onFilterChange}
        {viewMode}
        onViewModeChange={(mode) => void chooseViewMode(mode)}
      />
      {#if mutable}
        <label class="upload-fallback btn-primary">
          {t("assetBrowser.upload")}
          <input
            type="file"
            multiple
            data-testid="asset-upload-input"
            onchange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              if (files.length > 0) uploads.enqueue(files, selectedFolder, audioContainers);
            }}
          />
        </label>
        {#if uploads.entries.some((e) => e.file.type.startsWith("audio/"))}
          <label class="audio-containers">
            {t("assetBrowser.audioContainers")}
            <Select
              label={t("assetBrowser.audioContainers")}
              options={[{ value: "both", label: t("assetBrowser.containersBoth") }, { value: "ogg", label: t("assetBrowser.containersOgg") }, { value: "webm", label: t("assetBrowser.containersWebm") }]}
              value={audioContainers}
              onchange={(picked) => (audioContainers = picked as typeof audioContainers)}
              testid="audio-containers"
            />
          </label>
        {/if}
      {/if}
      {#if error}
        <p class="error">{error}</p>
      {:else}
        <ListingView
          items={displayed}
          {selected}
          {favorites}
          onToggleFavorite={(id: string) => void flipFavorite(id)}
          onSelectionChange={(ids: string[]) => (selected = ids)}
          appendOnClick={mode === "pick" && initialFilters?.multiple === true}
          onOpen={(id: string) => {
            if (mode === "pick" && !initialFilters?.multiple) onConfirm?.([id]);
          }}
          onNearEnd={() => void loadMore()}
          getDropTargets={() => tree?.dropTargets() ?? []}
          onDropAssets={(ids: string[], targetId: string) => void fileAssets(ids, targetId)}
          onDragHover={(result: DropResult | null) => (assetDropHover = result)}
        />
      {/if}
      <UploadQueue queue={uploads} />
      {#if mutable && selected.length > 1}
        <BulkBar {selected} onChanged={() => void reload()} />
      {/if}
      {#if mode === "pick"}
        <PickConfirmBar
          count={selected.length}
          onConfirm={() => onConfirm?.(selected)}
          onCancel={() => onCancel?.()}
        />
      {/if}
    </div>
    <aside class="preview" data-testid="asset-browser-preview">
      {#if previewAsset}
        <PreviewPane asset={previewAsset} {mutable} onChanged={() => void reload()} />
      {/if}
    </aside>
  </div>
</div>

<style lang="scss">
  // The root is the size container: the layout reads its own panel's width, not the window's, so
  // a narrow docked panel stacks the preview under the listing instead of squeezing the middle column.
  .asset-browser {
    container-type: inline-size;
    position: relative;
    height: 100%;
    min-height: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: 12rem minmax(0, 1fr) 16rem;
    height: 100%;
    min-height: 0;
  }
  .preview {
    overflow-y: auto;
    border-left: 1px solid var(--border);
  }
  .tree {
    overflow-y: auto;
    padding-right: var(--gap-group);
    border-right: 1px solid var(--border);
  }
  .content {
    padding-inline: var(--gap-group);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  @container (max-width: 44rem) {
    .layout {
      grid-template-columns: 10rem minmax(0, 1fr);
      // The listing row is at least as tall as the column's content, the listing's own two-row floor
      // included (two tile rows in the grid view, two list rows in the list view; see `.content`
      // below), so a tall preview pane cannot take the whole panel and leave the tiles beneath it. Past that the grid overflows and the panel slot scrolls.
      grid-template-rows: 1fr auto;
    }
    .content {
      min-height: auto;
    }
    .preview {
      grid-column: 1 / -1;
      // A percentage would resolve against the auto-sized row itself; the viewport bounds the pane so
      // its own scroll shows the rest.
      max-height: 55vh;
      border-left: none;
      border-top: 1px solid var(--border);
    }
  }
  // A narrow panel stacks the folder tree as a strip above the listing, so the listing keeps the
  // panel's full width. The compact layout has no tree row (the tree is a drawer), so it keeps its own rows.
  @container (max-width: 30rem) {
    .asset-browser:not(.compact) {
      .layout {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto 1fr auto;
      }
      .content {
        min-height: auto;
      }
      .tree {
        max-height: 8rem;
        padding-right: 0;
        border-right: none;
        border-bottom: 1px solid var(--border);
      }
      .preview {
        grid-column: 1;
      }
    }
  }
  // Compact (<48rem): single column; the tree becomes a toggleable drawer
  // overlaying the content column, the preview stacks below.
  .asset-browser.compact {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .tree {
      position: absolute;
      inset: 0 30% 0 0;
      z-index: 10;
      background: var(--surface-raised);
      border-right: 1px solid var(--border);
    }
    .preview {
      border-left: none;
      border-top: 1px solid var(--border);
    }
  }
  .tree-toggle {
    align-self: flex-start;
    min-width: 44px;
    min-height: 2rem;
    margin: var(--space-1);
  }
  // The Upload label is the view's one primary: it takes the button box, and the native file input
  // is an invisible layer over the whole box, so a click or tap lands on the input itself and the
  // label draws the focus ring.
  .upload-fallback {
    position: relative;
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    margin: 0 var(--space-2);
    padding: var(--space-2) var(--space-3);
    border: 1px solid transparent;
    border-radius: var(--radius-1);
    font-weight: var(--font-weight-label);
    line-height: var(--line-height-tight);
    cursor: pointer;
    input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      opacity: 0;
      cursor: pointer;
    }
    &:has(input:focus-visible) {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
  }
  @media (pointer: coarse) {
    .tree-toggle {
      min-height: var(--input-height-coarse);
    }
    .upload-fallback {
      min-height: var(--input-height-coarse);
    }
  }
  .error {
    color: var(--text-muted);
    padding: 1rem;
  }
</style>
