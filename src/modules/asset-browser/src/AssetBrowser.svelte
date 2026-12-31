<script lang="ts">
  import { untrack } from "svelte";
  import type { Asset } from "@shadowcat/types";
  import { getAppContext, promptDialog, Icon, ICONS, type PickAssetOptions, Select, scrollFade } from "@shadowcat/ui-kit";
  import { queryAssets, patchAsset, bulkPatchAssets, type AssetQuery } from "@shadowcat/core";
  import FilterBar from "./FilterBar.svelte";
  import { queryFavoriteAssets } from "./favoritesListing";
  import { changesListing, countActiveFilters, DEFAULT_FILTER, type FilterState } from "./filterState";
  import AssetGrid from "./AssetGrid.svelte";
  import AssetList from "./AssetList.svelte";
  import { getFavorites, toggleFavorite, getViewMode, setViewMode, onChoiceChange, type ViewMode } from "./favorites";
  import FolderTree from "./FolderTree.svelte";
  import { ROOT_DROP_ID, ASSET_FOLDER_DOC_TYPE, buildFolderDoc, appendFolderSortKey } from "./folderOps";
  import { assetLayoutPreference, resolveLayout } from "./layoutPreference.svelte";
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

  const { world, assets: resolver, onAssetChanged, t, notify, notifyProgress, documents, dispatchIntent } = getAppContext();

  // The pick request's presets seed the filter ONCE — the browser owns it afterward — so the
  // props are read untracked.
  const presets = untrack(() => initialFilters);
  let filter = $state<FilterState>({
    ...DEFAULT_FILTER,
    tags: presets?.tags ?? [],
    kind: presets?.kind,
  });
  /** The kind a PDF or video pick is fixed to: such a pick lists and returns only that kind, so the
   * Kind filter is not offered and no filter change or reset can drop it. */
  const lockedKind =
    untrack(() => mode) === "pick" && (presets?.kind === "pdf" || presets?.kind === "video") ? presets.kind : undefined;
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
  /** The browser's own measured box, which Auto layout reads. */
  let boxWidth = $state(0);
  /** See `boxWidth`. */
  let boxHeight = $state(0);
  /** The arrangement drawn: the chosen layout, or for Auto the one the box's shape suits. */
  const layout = $derived(resolveLayout(assetLayoutPreference.value, boxWidth, boxHeight));
  /** Mutation affordances render only in the managing panel, never pick mode. */
  const mutable = $derived(mode === "manage");
  /** The audio derivative container selection applied to uploads (`"both"` = the `.opus.ogg`
   * AND `.opus.webm` siblings — the default, since any file may be looped and a WebKit client
   * needs the WebM one). */
  let audioContainers = $state<"ogg" | "webm" | "both">("both");
  /** Whether the vertical layout shows the full folder tree under the drop-down, which is where a
   * folder is renamed, moved or deleted and where an asset or a file is dropped onto a folder. */
  let foldersOpen = $state(false);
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
  /** The props both folder views share: the selection, what may change, the drag highlight and the drops. */
  const folderProps = $derived({
    selectedFolder,
    mutable,
    assetDropHover,
    onSelectFolder: (id: string | null): void => {
      selectedFolder = id;
      void reload();
    },
    onDropFiles: mutable ? (files: File[], folderId: string): void => uploads.enqueue(files, folderId) : undefined,
  });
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
      dir: filter.sortDir,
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
      const folderName = folderId === null ? null : (documents.query(ASSET_FOLDER_DOC_TYPE).find((d) => d.id === folderId)?.name ?? null);
      notify(
        folderName === null
          ? t(ids.length === 1 ? "assetBrowser.movedToTop" : "assetBrowser.movedManyToTop", { count: ids.length })
          : t(ids.length === 1 ? "assetBrowser.movedTo" : "assetBrowser.movedManyTo", { folder: folderName, count: ids.length }),
      );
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
    const applied = lockedKind ? { ...next, kind: lockedKind } : next;
    const refetch = changesListing(filter, applied);
    filter = applied;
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

  /** Empties the search text and resets every filter group to its default, then refetches.
   * @example
   * ```
   * // private function; wired to the listing's empty-state button below
   * clearSearch();
   * ```
   */
  function clearSearch(): void {
    onFilterChange(DEFAULT_FILTER);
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

  /** Asks for a name and creates an `asset_folder` under the selected folder (the root when none).
   * @returns Resolves once the prompt is answered and the create is dispatched; a dismissed or
   * blank answer creates nothing.
   * @example
   * ```
   * // private function; wired to the New folder button below
   * void createFolder();
   * ```
   */
  async function createFolder(): Promise<void> {
    const answer = await promptDialog(
      { t },
      {
        titleKey: "assetBrowser.newFolderTitle",
        messageKey: "assetBrowser.newFolderMessage",
        confirmLabelKey: "assetBrowser.newFolderCreate",
        cancelLabelKey: "assetBrowser.pickCancel",
      },
    );
    const name = answer?.trim();
    if (!name) return;
    const sort = appendFolderSortKey(documents.query(ASSET_FOLDER_DOC_TYPE), selectedFolder);
    dispatchIntent([{ op: "create", doc: buildFolderDoc(world, name, selectedFolder, sort) }]);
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

  // A choice written elsewhere in this tab (a tab tool) shows here at once. The favorites listing
  // holds only what was a favorite when fetched, so a new one is fetched.
  $effect(() =>
    onChoiceChange((change) => {
      if ("viewMode" in change) viewMode = change.viewMode;
      else {
        favorites = change.favorites;
        if (filter.favoritesOnly) void reload();
      }
    }),
  );

  // Load on mount; reload when any asset notice lands (created/moved change
  // listings; deleted drops tiles; replaced re-renders thumbs at the bumped
  // version the resolver already reflects). A deleted file also leaves the
  // selection: the server refuses a bulk delete that names a missing file.
  $effect(() => {
    // Untracked: `reload` reads the filter, and only `onFilterChange` (debounced) and the folder
    // selection decide when a filter change refetches.
    untrack(() => void reload());
    return onAssetChanged((notice) => {
      if (notice.op === "deleted") selected = selected.filter((id) => id !== notice.uuid);
      void reload();
    });
  });

</script>

{#snippet controls()}
  <FilterBar
    {filter}
    {lockedKind}
    onChange={onFilterChange}
    {viewMode}
    onViewModeChange={(mode) => void chooseViewMode(mode)}
    layout={assetLayoutPreference.value}
    onLayoutChange={(choice) => assetLayoutPreference.set(choice)}
  >
    {#snippet actions()}
      {#if mutable}
        <label class="icon-button upload-fallback btn-primary" title={t("assetBrowser.upload")}>
          <Icon svg={ICONS.upload} />
          <input
            type="file"
            multiple
            data-testid="asset-upload-input"
            aria-label={t("assetBrowser.upload")}
            onchange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              if (files.length > 0) uploads.enqueue(files, selectedFolder, audioContainers);
            }}
          />
        </label>
        <button
          type="button"
          class="icon-button"
          data-testid="asset-new-folder"
          aria-label={t("assetBrowser.newFolder")}
          title={t("assetBrowser.newFolder")}
          onclick={() => void createFolder()}
        ><Icon svg={ICONS.folderPlus} /></button>
      {/if}
    {/snippet}
  </FilterBar>
  {#if mutable && uploads.entries.some((e) => e.file.type.startsWith("audio/"))}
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
  <UploadQueue queue={uploads} />
{/snippet}

{#snippet folderRow()}
  <div class="folder-select" data-testid="asset-browser-folders">
    {@render folders("dropdown")}
    {#if mutable}
      <button
        type="button"
        class="icon-button"
        data-testid="folder-tree-toggle"
        aria-pressed={foldersOpen}
        aria-label={t("assetBrowser.folders")}
        title={t("assetBrowser.folders")}
        onclick={() => (foldersOpen = !foldersOpen)}
      ><Icon svg={ICONS.folder} /></button>
    {/if}
  </div>
{/snippet}

{#snippet folders(variant: "tree" | "dropdown")}
  <!-- Only the tree variant is bound: it alone has drop targets, and a second bound instance would
  replace it as the one the listing reads. -->
  {#if variant === "tree"}
    <FolderTree bind:this={tree} variant="tree" {...folderProps} />
  {:else}
    <FolderTree variant="dropdown" {...folderProps} />
  {/if}
{/snippet}

<div
  class="asset-browser"
  class:vertical={layout === "vertical"}
  class:horizontal={layout === "horizontal"}
  data-testid="asset-browser"
  bind:clientWidth={boxWidth}
  bind:clientHeight={boxHeight}
>
  {#if layout === "vertical"}
    <div class="pinned" data-testid="asset-browser-pinned">
      {@render controls()}
      {@render folderRow()}
    </div>
    <div class="body" data-testid="asset-browser-body" use:scrollFade>
      {#if mutable && foldersOpen}
        <div class="folder-tree" data-testid="asset-browser-folder-tree" use:scrollFade>
          {@render folders("tree")}
        </div>
      {/if}
      {@render arrangement()}
    </div>
  {:else}
    {@render arrangement()}
  {/if}
</div>

{#snippet arrangement()}
  <div class="layout" class:has-preview={previewAsset}>
    {#if layout === "horizontal"}
      <aside class="tree" data-testid="asset-browser-tree">
        <div class="pinned" data-testid="asset-browser-pinned">
          {@render controls()}
        </div>
        <div class="tree-body" use:scrollFade>
          {@render folders("tree")}
        </div>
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
          onClearSearch={filter.query !== "" || countActiveFilters(filter, lockedKind) > 0 ? clearSearch : undefined}
        />
      {/if}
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
    <aside class="preview" data-testid="asset-browser-preview" use:scrollFade>
      {#if previewAsset}
        <PreviewPane asset={previewAsset} {mutable} onChanged={() => void reload()} onClose={() => (selected = [])} pictureMaxHeight={boxHeight / 3} />
      {/if}
    </aside>
  </div>
{/snippet}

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
    height: 100%;
    min-height: 0;
  }
  // Vertical: the pinned region over the scrolling body. The root fits its panel slot, so the slot
  // never scrolls; only the body does.
  .asset-browser.vertical {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .asset-browser.vertical .layout {
    height: auto;
    min-height: 100%;
  }
  .body {
    min-height: 0;
    overflow-y: auto;
  }
  // The controls and folder rows stay put while the scroller below moves.
  .pinned {
    min-width: 0;
  }
  .asset-browser.vertical .pinned {
    padding-inline: var(--gap-group);
  }
  // Horizontal: a side column (controls over the folder tree), the listing, then the preview.
  .asset-browser.horizontal .layout {
    grid-template-columns: 14rem minmax(0, 1fr) 16rem;
  }
  // Vertical: controls, folders and listing stacked in one column, then the preview.
  .asset-browser.vertical .layout {
    grid-template-columns: minmax(0, 1fr) 16rem;
  }
  .preview {
    overflow-y: auto;
    border-left: 1px solid var(--border);
  }
  .tree {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    min-height: 0;
    padding-right: var(--gap-group);
    border-right: 1px solid var(--border);
  }
  .tree-body {
    min-height: 0;
    overflow-y: auto;
  }
  .content {
    padding-inline: var(--gap-group);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  @container (max-width: 44rem) {
    .asset-browser.horizontal .layout {
      grid-template-columns: 12rem minmax(0, 1fr);
    }
    .asset-browser.vertical .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .layout {
      // With no preview open the listing row fills the panel's height.
      grid-template-rows: 1fr auto;
    }
    .layout.has-preview {
      // With a preview open the stack takes its content's height, never the panel's: in a panel-high
      // grid the preview's auto row collapses to zero (a scroll container's automatic minimum size is
      // zero) and the pane renders below the panel. The listing keeps its own floor (two tile rows in
      // the grid view, two list rows in the list view; see `.content` below), so a tall preview pane
      // cannot take the whole panel and leave the tiles beneath it. The stack overflows and the panel
      // slot scrolls.
      height: auto;
      grid-template-rows: auto auto;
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
  // The vertical layout's folder drop-down sits between the controls row and the listing.
  .folder-select {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2);
  }
  // The opened tree is bounded so the listing keeps its room; the tree scrolls inside.
  .folder-tree {
    max-height: 12rem;
    overflow-y: auto;
    padding: 0 var(--space-2) var(--space-2);
  }
  .icon-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 2rem;
    min-height: 2rem;
  }
  // The Upload label is the view's one primary: it takes the button box, and the native file input
  // is an invisible layer over the whole box, so a click or tap lands on the input itself and the
  // label draws the focus ring.
  .upload-fallback {
    position: relative;
    padding: var(--space-1) var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-1);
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
    .icon-button {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
  .error {
    color: var(--text-muted);
    padding: 1rem;
  }
</style>
