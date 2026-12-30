<script lang="ts">
  import type { Asset } from "@shadowcat/types";
  import { getAppContext, escapeCoordinator, ESCAPE_PRIORITY, Icon, ICONS } from "@shadowcat/ui-kit";
  import { patchAsset, reconvertAsset, replaceAsset, originalUrl, fmtBytes } from "@shadowcat/core";

  let {
    asset,
    mutable,
    onChanged,
    onClose,
    pictureMaxHeight,
  }: {
    /** The selected asset. */
    asset: Asset;
    /** Whether mutation affordances render (pick mode passes `false`). */
    mutable: boolean;
    /** Called after any successful mutation so the browser refetches. */
    onChanged: () => void;
    /** Called when the pane's close button or Escape dismisses it. Omitted = no close control. */
    onClose?: () => void;
    /** The tallest the picture may be, in CSS px. Omitted = the stylesheet's own cap. */
    pictureMaxHeight?: number;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  /** The pane's root element, bound so Escape can be scoped to the browser that holds it. */
  let paneEl = $state<HTMLElement | null>(null);

  // Escape closes the pane when the keystroke comes from inside the asset browser that holds it, or
  // from an element that holds the browser (WebKit does not focus a tapped button, so focus stays on
  // the panel's own container). The document body and root hold every browser and so are excluded.
  // TOOL priority is the lowest band, so every menu, overlay and modal, and the inline rename
  // below, take Escape first.
  $effect(() => {
    if (!onClose || !paneEl) return;
    const scope = paneEl.closest("[data-testid=asset-browser]") ?? paneEl;
    return escapeCoordinator.register(
      ESCAPE_PRIORITY.TOOL,
      () => onClose(),
      (event) => {
        const target = event.target;
        if (!(target instanceof Node)) return false;
        if (scope.contains(target)) return true;
        return target !== document.body && target !== document.documentElement && target.contains(scope);
      },
    );
  });

  // The pane scrolls into view when it opens: in a narrow panel it stacks under the listing, below
  // the part of the panel's scroller that is showing. The pane's top holds the close button and may
  // be taller than the visible area, so its top edge is aligned (a nearest-edge scroll leaves a tall
  // pane where it is).
  $effect(() => {
    paneEl?.scrollIntoView({ block: "start" });
  });

  let tagDraft = $state("");
  let renaming = $state(false);
  let renameDraft = $state("");
  let confirmingDelete = $state(false);
  let busy = $state(false);
  /** The inline rename input, bound while a rename is in progress. */
  let renameEl = $state<HTMLInputElement | null>(null);

  // Escape cancels the inline rename only when the keystroke comes from the rename input itself.
  $effect(() => {
    if (!renaming || !mutable) return;
    return escapeCoordinator.register(
      ESCAPE_PRIORITY.OVERLAY,
      () => {
        renaming = false;
      },
      (event) => renameEl !== null && event.target === renameEl,
    );
  });

  /** Runs one mutation with the shared busy/error/refresh handling.
   * @param op - The REST call to run.
   * @param progressMessage - When given, an indeterminate progress notification with this text
   * stays up for the awaited call (a single request with no incremental signal), and is dismissed
   * however the call settles.
   * @example
   * ```
   * // private function; wraps every mutation handler below
   * void run(async () => {});
   * ```
   */
  async function run(op: () => Promise<unknown>, progressMessage?: string): Promise<void> {
    busy = true;
    const toast = progressMessage
      ? ctx.notifyProgress(progressMessage, { value: null, max: 0 })
      : null;
    try {
      await op();
      onChanged();
    } catch (e) {
      ctx.notify(t("assetBrowser.error", { message: String(e) }), "error");
    } finally {
      toast?.dismiss();
      busy = false;
    }
  }

  /** Commits the tag input: patches the FULL replacement explicit set.
   * @example
   * ```
   * // private function; wired to the tag input's Enter handler below
   * commitTag();
   * ```
   */
  function commitTag(): void {
    const tag = tagDraft.trim();
    tagDraft = "";
    if (!tag || asset.tags.includes(tag)) return;
    void run(() => patchAsset(asset.id, { tags: [...asset.tags, tag] }));
  }

  /** Pairs a PixiJS-spritesheet sidecar JSON with this image through a `vfx:sheet=` tag
   * (replacing any existing pairing; the server validates the sidecar names this image).
   * @example
   * ```
   * // private function; wired to the sprites button below
   * pairSheet();
   * ```
   */
  function pairSheet(): void {
    void ctx.pickAsset({ kind: "other" }).then((picked) => {
      if (!picked) return;
      void run(() =>
        patchAsset(asset.id, {
          tags: [...asset.tags.filter((t) => !t.startsWith("vfx:sheet=")), `vfx:sheet=${picked}`],
        }),
      );
    });
  }

</script>

<div class="preview-pane" data-testid="preview-pane" bind:this={paneEl}>
  {#if onClose}
    <button
      type="button"
      class="close btn-ghost"
      data-testid="preview-close"
      aria-label={t("assetBrowser.closePreview")}
      title={t("assetBrowser.closePreview")}
      onclick={onClose}
    ><Icon svg={ICONS.close} /></button>
  {/if}
  {#if asset.content_type.startsWith("audio/")}
    <div class="preview audio-preview" data-testid="preview-audio">
      <button
        type="button"
        data-testid="preview-audio-play"
        aria-label={t("assetBrowser.previewAudioPlay")}
        onclick={() => ctx.audio.playOneShot(asset.id, { preview: true })}
      ><Icon svg={ICONS.play} /></button>
      {#if asset.duration_ms != null}
        <!-- i64-sourced wire values normalize through Number(), the same way `fmtBytes`'s own
             `n: number | bigint` parameter does below — never a raw bigint in arithmetic. -->
        <span>{(Number(asset.duration_ms) / 1000).toFixed(1)}s</span>
      {/if}
    </div>
  {:else}
    <img
      class="preview"
      data-testid="preview-picture"
      src={ctx.assets.url(asset.id, "preview")}
      alt={asset.original_name}
      style:max-width="100%"
      style:max-height={pictureMaxHeight === undefined ? undefined : `${pictureMaxHeight}px`}
      style:object-fit="contain"
    />
  {/if}

  {#if renaming && mutable}
    <input
      data-testid="preview-rename-input"
      type="text"
      bind:value={renameDraft}
      onkeydown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          renaming = false;
          const next = renameDraft.trim();
          if (next && next !== asset.original_name)
            void run(() => patchAsset(asset.id, { name: next }));
        }
      }}
      bind:this={renameEl}
    />
  {:else}
    <h3 class="name section-title">
      {asset.original_name}
      {#if mutable}
        <button
          type="button"
          class="mini btn-ghost"
          data-testid="preview-rename"
          title={t("assetBrowser.rename")}
          onclick={() => {
            renaming = true;
            renameDraft = asset.original_name;
          }}
        ><Icon svg={ICONS.edit} /></button>
      {/if}
    </h3>
  {/if}

  <dl class="meta">
    {#if asset.width != null && asset.height != null}
      <dt>{t("assetBrowser.metaDimensions")}</dt>
      <dd>{asset.width}×{asset.height}</dd>
    {/if}
    <dt>{t("assetBrowser.metaType")}</dt>
    <dd>{asset.content_type}</dd>
    <dt>{t("assetBrowser.metaSize")}</dt>
    <dd>{fmtBytes(asset.byte_size)}</dd>
    {#if asset.conversion_note}
      <dt>{t("assetBrowser.metaNote")}</dt>
      <dd>{asset.conversion_note}</dd>
    {/if}
  </dl>
  {#if asset.original_retained}
    <p class="original">
      {t("assetBrowser.metaOriginal", {
        format: (asset.original_content_type ?? "").split("/").pop()?.toUpperCase() ?? "",
        size: fmtBytes(asset.original_byte_size),
      })}
    </p>
  {/if}

  <div class="tags">
    {#each asset.tags as tag (tag)}
      <span class="chip">
        {tag}
        {#if mutable}
          <button
            type="button"
            class="btn-ghost"
            data-testid={"preview-tag-remove-" + tag}
            aria-label={t("assetBrowser.removeTag", { tag })}
            onclick={() =>
              void run(() =>
                patchAsset(asset.id, { tags: asset.tags.filter((x) => x !== tag) }),
              )}
          >×</button>
        {/if}
      </span>
    {/each}
    {#each asset.derived_tags as tag (tag)}
      <span class="chip derived" data-testid={"preview-derived-" + tag}>{tag}</span>
    {/each}
    {#if mutable}
      <input
        data-testid="preview-tag-input"
        type="text"
        placeholder={t("assetBrowser.addTag")}
        bind:value={tagDraft}
        onkeydown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitTag();
          }
        }}
      />
    {/if}
  </div>

  {#if mutable}
    <div class="actions">
      <label class="replace">
        {t("assetBrowser.replace")}
        <input
          type="file"
          data-testid="preview-replace"
          disabled={busy}
          onchange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            // Byte swap behind the STABLE uuid: every existing reference keeps
            // resolving; the version bump re-keys the ETag and derivatives.
            if (file) void run(() => replaceAsset(asset.id, file));
          }}
        />
      </label>
      {#if asset.original_retained}
        <a data-testid="preview-download-original" href={originalUrl(asset.id)} download>
          {t("assetBrowser.downloadOriginal")}
        </a>
      {/if}
      <button
        type="button"
        data-testid="preview-reconvert"
        disabled={!(asset.original_retained || asset.content_type.startsWith("audio/")) || busy}
        onclick={() =>
          void run(
            () => reconvertAsset(asset.id),
            t("assetBrowser.reconverting", { name: asset.original_name }),
          )}
      >{t("assetBrowser.reconvert")}</button>
      {#if asset.content_type.startsWith("image/")}
        <button
          type="button"
          data-testid="pair-sheet"
          disabled={busy}
          onclick={pairSheet}
        >{t("assetBrowser.pairSheet")}</button>
      {/if}
      {#if confirmingDelete}
        <button
          type="button"
          class="btn-danger"
          data-testid="preview-delete-confirm"
          disabled={busy}
          onclick={() => {
            confirmingDelete = false;
            void run(() => ctx.deleteAssets([asset.id], asset.original_name));
          }}
        >{t(ctx.keepsDeletedFiles() ? "assetBrowser.delete" : "assetBrowser.deleteConfirm")}</button>
        <button type="button" onclick={() => (confirmingDelete = false)}>
          {t("assetBrowser.pickCancel")}
        </button>
      {:else}
        <button
          type="button"
          class="btn-danger"
          data-testid="preview-delete"
          disabled={busy}
          onclick={() => (confirmingDelete = true)}
        >{t("assetBrowser.delete")}</button>
      {/if}
    </div>
  {/if}
</div>

<style lang="scss">
  .preview-pane {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    padding: var(--space-2);
  }
  .preview {
    max-width: 100%;
    max-height: 12rem;
    object-fit: contain;
    background: var(--surface-raised);
  }
  .name {
    word-break: break-all;
  }
  .close {
    align-self: flex-end;
    min-width: 2rem;
    min-height: 2rem;
  }
  .meta {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--gap-group);
    font-size: var(--font-size-label);
    dt {
      color: var(--text-muted);
    }
    dd {
      margin: 0;
    }
  }
  .original {
    margin: 0;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    // Spacing inside one chip, between its label and its remove control.
    gap: var(--space-0-5);
    padding: var(--space-0-5) var(--space-1-5);
    border: 1px solid var(--border);
    border-radius: 1rem;
    font-size: var(--font-size-label);
    &.derived {
      opacity: 0.65;
      border-style: dashed;
    }
    button {
      padding: 0 var(--space-1);
      color: var(--text-muted);
    }
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    button,
    a {
      min-height: 2rem;
    }
  }
  .mini {
    padding: 0 var(--space-1);
  }
  input:where(:not([type="checkbox"], [type="radio"])) {
    min-height: 2rem;
  }
  @media (pointer: coarse) {
    .actions button,
    .actions a,
    input:not([type="checkbox"], [type="radio"], [type="color"], [type="range"]) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
