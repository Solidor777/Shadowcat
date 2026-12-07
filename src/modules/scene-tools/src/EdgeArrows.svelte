<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, Icon, ICONS, ownedTokenIds } from "@shadowcat/ui-kit";
  import { resolveTokenBox } from "@shadowcat/core";
  import { edgeArrows, type EdgeArrow } from "./edgeArrows";

  const ctx = getAppContext();

  /** The overlay's size, which is the viewport size (the overlay layer shares the canvas origin). */
  let width = $state(0);
  let height = $state(0);

  // `ctx.documents` is a plain store, not a rune: reading `subscribeDocuments()` first makes the
  // derivation re-run whenever the store emits (a token moved, was added or removed).
  const subscribeDocuments = createSubscriber((update) => ctx.documents.subscribe(update));

  // A player is pointed to their own tokens; a GM to the tokens they have selected. An arrow
  // follows the token document's stored position, so during a move animation it points where the
  // token is going.
  const arrows = $derived.by((): EdgeArrow[] => {
    subscribeDocuments();
    const ids =
      ctx.role === "gm" ? [...ctx.tokenSelection.ids] : ownedTokenIds(ctx.documents, ctx.selfId, ctx.viewedSceneId);
    const footprints = ctx.footprints;
    const boxes = [];
    for (const id of ids) {
      const token = ctx.documents.get(id);
      if (!token) continue;
      boxes.push({ id, ...resolveTokenBox(token, ctx.documents, footprints) });
    }
    return edgeArrows(boxes, ctx.stageView.transform, { w: width, h: height });
  });
</script>

<div class="edge-arrows" data-testid="edge-arrows" bind:clientWidth={width} bind:clientHeight={height}>
  {#each arrows as arrow (arrow.id)}
    <button
      type="button"
      class="arrow"
      data-testid="edge-arrow"
      data-token-id={arrow.id}
      style:left="{arrow.x}px"
      style:top="{arrow.y}px"
      aria-label={ctx.t("tools.edgeArrow")}
      title={ctx.t("tools.edgeArrow")}
      onclick={() => ctx.scene.panToToken(arrow.id)}
    >
      <span class="glyph" style:transform="rotate({arrow.angle}rad)"><Icon svg={ICONS.edgeArrow} /></span>
    </button>
  {/each}
</div>

<style lang="scss">
  .edge-arrows {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .arrow {
    position: absolute;
    // The 44px box is the tap area; the visible disc inside it is smaller.
    width: var(--input-height-coarse);
    height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    padding: 0;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    pointer-events: auto;
  }
  .glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: var(--surface-raised);
    box-shadow: var(--shadow-elevated);
    font-size: var(--font-size-icon);
  }
  .arrow:focus-visible .glyph {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
