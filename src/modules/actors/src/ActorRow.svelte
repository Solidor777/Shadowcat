<script module lang="ts">
  import type { WireDocument } from "@shadowcat/core";

  /** The row data the Actors panel derives for each actor: the actor document, whether it comes
   * from the live store or from a search hit. */
  export type ActorSummary = WireDocument;
</script>

<script lang="ts">
  import { getAppContext, Icon, ICONS, RowMenuButton, createContextMenuTrigger, type ContextMenuItem, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import { actorDisplayName, type TokenVisual } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  let {
    actor,
    onOpen,
    getMenuItems,
    onMenu,
    canOpen,
  }: {
    /** The actor this row shows. */
    actor: ActorSummary;
    /** Called with the actor id when its name is pressed; the host opens the sheet. */
    onOpen: (id: string) => void;
    /** Reads the row's menu items when a menu gesture fires; an empty list opens nothing. */
    getMenuItems: () => ContextMenuItem[];
    /** Receives the request to open; the host renders `ContextMenu` from it. */
    onMenu: (request: ContextMenuRequest) => void;
    /** Consulted when a right-click or long press fires; `false` suppresses the menu. A host
     * whose rows are drag sources passes a guard that is `false` while a drag runs. */
    canOpen?: () => boolean;
  } = $props();

  /** The actor engine fields this row reads. */
  interface RowEngine {
    /** The authored display name, when set. */
    displayName?: string;
    /** The actor's token visual. */
    visual?: TokenVisual;
  }

  /** The row's display name: the authored display name, else the envelope name. */
  const label = $derived(
    actorDisplayName({ name: actor.name, displayName: (actor.engine as RowEngine | undefined)?.displayName }),
  );

  /** The asset id of the actor's portrait, or `null` when its visual is not a plain image. */
  const portraitAsset = $derived.by((): string | null => {
    const visual = (actor.engine as RowEngine | undefined)?.visual;
    return visual?.kind === "image" ? visual.asset : null;
  });

  // One trigger per row: its long-press timer must survive re-renders.
  const trigger = createContextMenuTrigger({
    getItems: () => getMenuItems(),
    onOpen: (request) => onMenu(request),
    canOpen: () => (canOpen ? canOpen() : true),
  });
</script>

<div class="actor-row" data-testid="actor-row" {...trigger}>
  <button
    type="button"
    class="portrait btn-ghost"
    data-testid="actor-select"
    aria-label={t("actors.selectActor", { name: label })}
    aria-pressed={ctx.actorSelection.selectedId === actor.id}
    onclick={() => ctx.actorSelection.select(actor.id)}
  >
    {#if portraitAsset}
      <img src={ctx.assets.url(portraitAsset)} alt="" />
    {:else}
      <Icon svg={ICONS.actors} />
    {/if}
  </button>
  <button type="button" class="name btn-ghost" data-testid="actor-open" onclick={() => onOpen(actor.id)}>{label}</button>
  <RowMenuButton getItems={() => getMenuItems()} label={t("actors.rowActions")} onOpen={(request) => onMenu(request)} />
</div>

<style lang="scss">
  .actor-row {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    min-height: var(--input-height-coarse);
  }
  .portrait {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    padding: 0;
    &[aria-pressed="true"] {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    img {
      width: 28px;
      height: 28px;
      object-fit: cover;
      border-radius: var(--radius-1);
    }
  }
  .name {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--input-height-coarse);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
