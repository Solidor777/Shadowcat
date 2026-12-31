<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { DocFolderTree, Select, getAppContext, type FolderTreeLabels, type FolderDeleteChoice, type SelectOption } from "@shadowcat/ui-kit";
  import { type DragTarget, type DropResult, type WireDocument } from "@shadowcat/core";
  import { ASSET_FOLDER_DOC_TYPE, ROOT_DROP_ID, folderChildren, folderPathNames } from "./folderOps";

  let {
    selectedFolder,
    onSelectFolder,
    onDropFiles,
    mutable = true,
    assetDropHover = null,
    variant = "tree",
  }: {
    /** The folder filtering the grid, or `null` = all assets. */
    selectedFolder: string | null;
    /** Called when a node (or the all-assets row) is chosen. */
    onSelectFolder: (id: string | null) => void;
    /** OS files dropped onto a folder node (upload targets). */
    onDropFiles?: (files: File[], folderId: string) => void;
    /** Whether mutation affordances (create/move/delete) render; pick mode
     * passes `false`. Defaults to mutable. */
    mutable?: boolean;
    /** The drop resolution of an in-progress asset-tile drag (owned by the grid), used to
     * highlight the folder row or all-assets row it would land on. */
    assetDropHover?: DropResult | null;
    /** `tree` draws the nested folder tree; `dropdown` draws one select listing all assets and
     * every folder, for a layout with no room for the tree. */
    variant?: "tree" | "dropdown";
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  /** The shared tree's labels for asset folders. */
  const LABELS: FolderTreeLabels = {
    all: "assetBrowser.allAssets",
    newFolder: "assetBrowser.newFolder",
    dragFolder: "assetBrowser.dragFolder",
    rename: "assetBrowser.renameFolder",
    move: "assetBrowser.moveFolder",
    delete: "assetBrowser.deleteFolder",
    moveToRoot: "assetBrowser.moveToRoot",
    deletePrompt: ctx.keepsDeletedFiles() ? "assetBrowser.deleteFolderPrompt" : "assetBrowser.deleteFolderPromptNoTrash",
    cancel: "assetBrowser.pickCancel",
    error: "assetBrowser.error",
  };

  /** The delete dialog's two asset policies: keep the folder's assets (reparent) or purge them. */
  const DELETE_CHOICES: FolderDeleteChoice[] = [
    { id: "reparent", labelKey: "assetBrowser.deleteReparent", tooltipKey: "assetBrowser.deleteReparentTip" },
    { id: "purge", labelKey: "assetBrowser.deletePurge", danger: true },
  ];

  /** The select value that stands for the all-assets row, which no folder id (a UUID) equals. */
  const ALL_VALUE = "";

  // Reactive bridge: the drop-down's options follow folder document changes.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  /** Every folder document, re-read on each change. */
  const folders = $derived.by((): WireDocument[] => {
    subscribe();
    return ctx.documents.query(ASSET_FOLDER_DOC_TYPE);
  });
  /** The drop-down's options: all assets, then each folder in tree order labelled by its path. */
  const options = $derived.by((): SelectOption[] => {
    const out: SelectOption[] = [{ value: ALL_VALUE, label: t(LABELS.all) }];
    /** Appends the folders under `parent`, each followed by its own subtree.
     * @param parent - The parent folder id, or `null` for the root.
     * @example
     * ```
     * // private function; walks the folder tree depth first for the options above
     * declare function walk(parent: string | null): void;
     * walk(null);
     * ```
     */
    const walk = (parent: string | null): void => {
      for (const f of folderChildren(folders, parent, ctx.compare)) {
        out.push({ value: f.id, label: folderPathNames(folders, f.id).join(" / ") });
        walk(f.id);
      }
    };
    walk(null);
    return out;
  });

  /** The shared tree instance, read for its drop targets. */
  let tree = $state<ReturnType<typeof DocFolderTree> | null>(null);

  /** The drop targets an asset-tile drag lands on: every folder row plus the all-assets row.
   * @returns The targets, rects read fresh on each call.
   * @example
   * ```
   * // exported; invoked by AssetBrowser through bind:this
   * declare const folderTree: { dropTargets(): DragTarget[] };
   * folderTree.dropTargets();
   * ```
   */
  export function dropTargets(): DragTarget[] {
    return tree?.dropTargets() ?? [];
  }

  /** Runs the folder delete with the dialog's chosen asset policy.
   * @param folder - The folder to delete.
   * @param choiceId - `reparent` (default UX) or `purge`.
   * @example
   * ```
   * // private function; passed to the shared tree as onDelete
   * declare const folder: WireDocument;
   * void deleteFolder(folder, "reparent");
   * ```
   */
  async function deleteFolder(folder: WireDocument, choiceId: string): Promise<void> {
    await ctx.deleteAssetFolder(folder.id, choiceId === "purge" ? "delete" : "reparent");
  }
</script>

{#if variant === "dropdown"}
  <Select
    {options}
    value={selectedFolder ?? ALL_VALUE}
    onchange={(value) => onSelectFolder(value === ALL_VALUE ? null : value)}
    label={t("assetBrowser.folders")}
    testid="folder-dropdown"
  />
{:else}
<DocFolderTree
  bind:this={tree}
  folderDocType={ASSET_FOLDER_DOC_TYPE}
  labels={LABELS}
  rootDropId={ROOT_DROP_ID}
  deleteChoices={DELETE_CHOICES}
  onDelete={deleteFolder}
  {selectedFolder}
  {onSelectFolder}
  {onDropFiles}
  {mutable}
  creatable={false}
  dropHover={assetDropHover}
/>
{/if}
