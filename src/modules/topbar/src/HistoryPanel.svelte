<script lang="ts">
  import { docTypeLabel, EmptyState, getAppContext, scrollFade } from "@shadowcat/ui-kit";
  import type { UndoLabel } from "@shadowcat/core";
  import { notifyUndo } from "./undoNotice";

  const ctx = getAppContext();
  const { t } = ctx;

  const history = $derived(ctx.undo.history);
  /** The items, newest first, each with the number of applied items that ends just after it. */
  const rows = $derived(history.items.map((item, i) => ({ item, after: i + 1 })).reverse());
  /** `true` while a jump waits for the server; the list takes no clicks then. */
  let busy = $state(false);

  /**
   * The short name of a change, such as "Moved Goblin" or "Added 50 effects".
   * @param label What the change did.
   * @returns The translated name.
   * @example
   * ```
   * // private function; not part of the public API
   * describe({ verb: "added", docType: "effect", name: null, count: 50 });
   * ```
   */
  function describe(label: UndoLabel): string {
    const { verb, docType, name, count } = label;
    const subject =
      count > 1 ? t("history.several", { count, types: docTypeLabel(t, docType, true) }) : (name ?? docTypeLabel(t, docType));
    return t(`history.${verb}`, { subject });
  }

  /**
   * Goes to the state with `index` changes applied and tells the person what did not go back.
   * @param index How many changes are to be applied.
   * @returns Resolves once the jump is over.
   * @example
   * ```
   * // private function; wired to every row
   * await jump(0);
   * ```
   */
  async function jump(index: number): Promise<void> {
    if (busy) return;
    busy = true;
    const direction = index < history.current ? "undo" : "redo";
    try {
      notifyUndo(ctx, direction, await ctx.undo.jump(index));
    } finally {
      busy = false;
    }
  }
</script>

{#snippet row(index: number, name: string, time: string)}
  <li class:current={index === history.current} class:undone={index > history.current}>
    <button
      type="button"
      class="btn-ghost"
      data-testid="history-row"
      aria-current={index === history.current ? "step" : undefined}
      aria-disabled={busy}
      onclick={() => void jump(index)}
    >
      <span class="name">{name}</span>
      <span class="time">{time}</span>
    </button>
  </li>
{/snippet}

<div class="history" use:scrollFade>
  {#if history.items.length === 0}
    <EmptyState icon="history" message={t("history.empty")} />
  {:else}
    <ul aria-busy={busy}>
      {#each rows as { item, after } (item.id)}
        {@render row(after, describe(item.label), new Date(item.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}
      {/each}
      {@render row(0, t("history.start"), "")}
    </ul>
  {/if}
</div>

<style lang="scss">
  .history {
    height: 100%;
    overflow-y: auto;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    border-top: 2px solid transparent;
  }
  /* The line at the current point: what is above it has been undone. */
  li.current {
    border-top-color: var(--accent);
  }
  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    width: 100%;
    min-height: var(--input-height-coarse);
    text-align: left;
    cursor: pointer;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .time {
    flex: none;
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .undone button {
    color: var(--text-muted);
  }
</style>
