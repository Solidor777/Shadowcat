<script lang="ts">
  // Selection-driven condition toggle palette: a chip (glyph and name) per registry condition toggles that
  // condition on every selected token whose conditions the current user may edit. Mounted by
  // both the conditions panel and the token quick-edit section, so the displayed state and the
  // click's mutated set come from this one component.
  import { longPressLabel } from "./longPressLabel";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "./appContext";
  import { conditionTarget, buildUpdate, type Condition, type ConditionRegistryEngine, type ConditionTarget, type WireDocument, type WireOperation } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const conditionEntries = $derived.by((): [string, Condition][] => {
    subscribe();
    const sys = ctx.documents.query("condition-registry")[0]?.engine as ConditionRegistryEngine | undefined;
    return Object.entries(sys?.conditions ?? {});
  });

  const selectedTokens = $derived.by((): WireDocument[] => {
    subscribe();
    const ids = ctx.tokenSelection.ids;
    return ctx.documents.query("token").filter((tok) => ids.has(tok.id));
  });

  /** The canEdit-gated target set both `isActive` and `toggle` read: every selected token that
   * resolves a conditions target (`conditionTarget` — a token whose actor link is dangling, or
   * that has neither a link nor an embedded actor, is excluded) AND whose target the current
   * user may edit (`AppContext.canEdit`, GM or token owner — a client-advisory gate only; the
   * server independently re-checks each Update). A single shared symbol, so the palette's
   * displayed state and its click's mutated set can never diverge on which tokens count.
   * @returns Every editable conditions target in the current selection.
   * @example
   * ```
   * // private function; not part of the public API
   * const targets = editableTargets();
   * ```
   */
  function editableTargets(): ConditionTarget[] {
    return selectedTokens
      .map((tok) => conditionTarget(tok, ctx.documents))
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .filter((tgt) => ctx.canEdit(tgt.doc, tgt.path));
  }

  /** Whether `conditionId` is set on every `editableTargets` entry — the same canEdit-gated set
   * `toggle` mutates, so the palette's active/mixed chip state always reflects what a click can
   * actually change.
   * @param conditionId The registry key to check.
   * @returns `true` only when at least one editable target exists and every one of them
   * currently has the condition set.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the chip's
   * // class:active/aria-pressed bindings
   * isActive("prone");
   * ```
   */
  function isActive(conditionId: string): boolean {
    const targets = editableTargets();
    return targets.length > 0 && targets.every((tgt) => tgt.conditions.includes(conditionId));
  }

  /** Toggles a condition across `editableTargets` — the same set `isActive` reads. Direction is
   * decided by `isActive`'s verdict over that identical set: when uniformly active, this REMOVES
   * the condition from each target that currently has it; otherwise (mixed or none), this ADDS it
   * to each target currently missing it — a target that already has it is left untouched in that
   * second branch. The writes go as one change; linked tokens share their actor, so each
   * document is written once. A player's selection larger than the server takes in one change is
   * sent in as few changes as fit.
   * @param conditionId The registry key to toggle.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the chip's onclick
   * toggle("prone");
   * ```
   */
  function toggle(conditionId: string): void {
    const active = isActive(conditionId);
    const writes = new Map<string, WireOperation>();
    for (const tgt of editableTargets()) {
      const has = tgt.conditions.includes(conditionId);
      if (active !== has) continue;
      const next = has ? tgt.conditions.filter((c) => c !== conditionId) : [...tgt.conditions, conditionId];
      writes.set(`${tgt.doc.id} ${tgt.path}`, buildUpdate(tgt.doc.id, [{ path: tgt.path, old: tgt.conditions, value: next }]));
    }
    // The server's limits on operations per request, for a GM and for a player.
    const limit = ctx.role === "gm" ? 500 : 16;
    const ops = [...writes.values()];
    for (let start = 0; start < ops.length; start += limit) ctx.dispatchIntent(ops.slice(start, start + limit));
  }
</script>

{#if selectedTokens.length > 0}
  <div class="palette">
    {#each conditionEntries as [id, c] (id)}
      <button type="button" aria-pressed={isActive(id)} title={t("conditions.toggleHint", { name: c.name })} use:longPressLabel={{ label: t("conditions.toggleHint", { name: c.name }) }} onclick={() => toggle(id)}>
        <span class="icon" aria-hidden="true">{c.icon}</span>
        <span class="name">{c.name}</span>
      </button>
    {/each}
  </div>
{:else}
  <p class="hint">{t("conditions.selectHint")}</p>
{/if}

<style lang="scss">
  .hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
  .palette {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .palette button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 44px;
    min-height: 44px;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-1);
    cursor: pointer;
  }
  .icon {
    font-size: var(--font-size-icon);
  }
  .name {
    font-size: var(--font-size-label);
  }
</style>
