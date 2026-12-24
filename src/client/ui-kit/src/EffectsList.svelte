<script lang="ts">
  // Read-only list of the effects on one actor or token host, each with its origin. Whoever
  // can read an effect document reads its origin: the store already holds only what the
  // server sent this recipient, so nothing is filtered here.
  import { createSubscriber } from "svelte/reactivity";
  import type { WireDocument } from "@shadowcat/core";
  import { getAppContext } from "./appContext";
  import { listEffects, type EffectEntry } from "./effectsList";
  import ContextMenu from "./ContextMenu.svelte";
  import { createRowMenuTriggers, type ContextMenuItem, type ContextMenuRequest } from "./contextMenu";
  import { deleteEmbeddedMenuItems } from "./deleteMenu";

  /** EffectsList props. */
  interface Props {
    /** The actor or token document whose effects to list; `undefined` renders nothing. */
    host?: WireDocument | undefined;
    /** A combatant id; effects on other hosts anchored to it are listed too. */
    anchor?: string | undefined;
    /** Renders the compact inline form used inside a tracker row. */
    compact?: boolean;
    /** A heading shown above a non-empty list; omitted renders none. */
    heading?: string | undefined;
  }
  const { host, anchor, compact = false, heading }: Props = $props();

  const ctx = getAppContext();
  // `ctx.documents` is a plain-callback store, not a rune: without this bridge an effect
  // added, expired or relabelled during play never updates the list.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const entries = $derived.by((): EffectEntry[] => {
    subscribe();
    if (!host) return [];
    const live = ctx.documents.get(host.id) ?? host;
    return listEffects(live, { get: (id) => ctx.documents.get(id), query: (t) => ctx.documents.query(t) }, ctx.t("effects.unnamed"), anchor);
  });

  /** One effect row's menu entries: Delete, on whichever document holds the effect. An anchored
   * effect sits on another actor or token than the host.
   * @param id The effect's id.
   * @returns The Delete item when permitted.
   * @example
   * ```
   * // private helper; read by the row's menu trigger
   * ```
   */
  function rowItems(id: string): ContextMenuItem[] {
    const holders = [host && ctx.documents.get(host.id), ...ctx.documents.query("actor"), ...ctx.documents.query("token")];
    for (const holder of holders) {
      const items = holder ? deleteEmbeddedMenuItems(ctx, holder, id) : [];
      if (items.length > 0) return items;
    }
    return [];
  }

  /** The open row menu, or `null` when none is. */
  let menu = $state<ContextMenuRequest | null>(null);
  /** Right-click and long press on an effect's row. */
  const rowMenu = createRowMenuTriggers(rowItems, (request) => (menu = request));
</script>

{#if entries.length > 0}
  {#if heading}<h3>{heading}</h3>{/if}
  <ul class="effects" class:compact aria-label={ctx.t("effects.title")} data-testid="effects-list">
    {#each entries as e (e.id)}
      <li class="effect" class:inactive={!e.active} data-testid={"effects-list:" + e.id} {...rowMenu(e.id)}>
        <span class="effect-name">{e.name}</span>
        {#if e.origin}
          <span class="effect-origin">{ctx.t("effects.origin", { origin: e.origin })}</span>
        {/if}
        {#if !e.active}
          <span class="effect-state">{ctx.t("effects.inactive")}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
{#if menu}
  <ContextMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => (menu = null)} />
{/if}

<style lang="scss">
  .effects { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--gap-row); }
  .effects.compact { flex-direction: row; flex-wrap: wrap; gap: var(--gap-group); }
  .effect { display: flex; flex-wrap: wrap; gap: var(--gap-group); align-items: baseline; -webkit-touch-callout: none; }
  .effect.inactive .effect-name { opacity: 0.5; text-decoration: line-through; }
  .effect-origin, .effect-state { opacity: 0.7; font-size: var(--font-size-label); }
</style>
