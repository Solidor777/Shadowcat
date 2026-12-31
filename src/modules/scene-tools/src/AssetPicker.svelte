<script lang="ts">
  import type { Asset } from "@shadowcat/types";
  import { getAppContext } from "@shadowcat/ui-kit";
  import { listAssets } from "@shadowcat/core";
  import type { ToolController } from "./controller.svelte";

  let { controller }: {
    /** The shared tool-controller instance; clicking a tile sets `controller.selectedAsset`. */
    controller: ToolController;
  } = $props();
  const { world, assets, t, pickAsset } = getAppContext();

  let items = $state<Asset[]>([]);
  /** Why the listing failed, or `null` while it has not. */
  let failure = $state<string | null>(null);

  // Load the world's image assets (token art) once the picker is shown.
  $effect(() => {
    let alive = true;
    listAssets(world)
      .then((a) => {
        if (alive) items = a.filter((x) => x.content_type.startsWith("image/"));
        // Every record here carries the true, current version — reconciling on each load
        // self-heals a uuid whose cache-bust state went stale from a missed AssetChanged frame.
        assets.reconcile(a);
      })
      .catch((error: unknown) => {
        if (alive) failure = error instanceof Error ? error.message : String(error);
      });
    return () => {
      alive = false;
    };
  });
</script>

<div class="asset-picker">
  <p class="hint">{t("tools.placeHint")}</p>
  <button
    type="button"
    class="browse"
    data-testid="picker-browse"
    onclick={() =>
      void pickAsset({ kind: "image" }).then((id) => {
        if (id) controller.selectedAsset = id;
      })}
  >{t("tools.browseAssets")}</button>
  {#if failure !== null}
    <p class="error">{t("assets.error", { message: failure })}</p>
  {:else if items.length === 0}
    <p class="empty">{t("assets.empty")}</p>
  {:else}
    <div class="grid">
      {#each items as a (a.id)}
        <button
          type="button"
          class="tile"
          data-testid="picker-asset"
          aria-pressed={controller.selectedAsset === a.id}
          title={a.original_name}
          onclick={() => (controller.selectedAsset = a.id)}
        >
          <img src={assets.url(a.id)} alt={a.original_name} />
        </button>
      {/each}
    </div>
  {/if}
</div>

<style lang="scss">
  .asset-picker {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .hint {
    font-size: var(--font-size-label);
    color: var(--text-muted);
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap: var(--gap-group);
  }
  .tile {
    padding: 0;
    border-width: 2px;
    border-radius: var(--radius-1);
    aspect-ratio: 1;
    overflow: hidden;
  }
  .tile img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .tile:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
