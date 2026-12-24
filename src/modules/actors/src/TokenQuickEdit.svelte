<script lang="ts">
  // Quick-edit section for the single selected token: elevation, condition toggles and a nudge
  // row per attribute bar, in one compact block. Every part reuses an existing control or the
  // ordinary Update path: elevation is `TokenElevationControl`, the palette is
  // `ConditionTogglePalette`, and a bar nudge writes the `system` leaf the bar's `current` formula
  // names. The rows come from the server's `"bars"` channel, the same redacted delivery the canvas
  // draws, so a bar this viewer is not sent never appears here.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, ConditionTogglePalette, disabledReason, saveOnLeave } from "@shadowcat/ui-kit";
  import { buildUpdate, getPointer, type WireDocument } from "@shadowcat/core";
  import TokenElevationControl from "./TokenElevationControl.svelte";
  import { resolveQuickBars, type QuickBar } from "./barQuickEdit";

  const ctx = getAppContext();
  const t = ctx.t;

  let { tokenId }: {
    /** The single selected token's id, or `null` when no single token is selected — the section
     * renders nothing then. */
    tokenId: string | null;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const token = $derived.by((): WireDocument | null => {
    subscribe();
    if (!tokenId) return null;
    return ctx.documents.get(tokenId) ?? null;
  });

  const rows = $derived.by((): QuickBar[] => {
    subscribe();
    return token ? resolveQuickBars(token, ctx.documents, ctx.bars) : [];
  });

  /** How much a `−`/`+` press changes a bar by. */
  let step = $state(1);

  /** Whether the viewer may write the leaf `row` targets (advisory; the server re-checks).
   * @param row The bar row.
   * @returns `true` when the row has a target and the viewer may edit it.
   * @example
   * ```
   * // private helper; read by each row's disabled state
   * declare const row: QuickBar;
   * canWrite(row);
   * ```
   */
  function canWrite(row: QuickBar): boolean {
    return row.target !== null && ctx.canEdit(row.target.doc, row.target.path);
  }

  /** The tooltip that explains a disabled row, or `undefined` for an editable one.
   * @param row The bar row.
   * @returns The explanation text, or `undefined`.
   * @example
   * ```
   * // private helper; read by each row's title attribute
   * declare const row: QuickBar;
   * whyDisabled(row);
   * ```
   */
  function whyDisabled(row: QuickBar): string | undefined {
    if (row.target === null) return t("actors.quickBarComputed");
    return canWrite(row) ? undefined : t("actors.quickBarReadOnly");
  }

  /** Writes `value` to the row's leaf with the delivered current value as the pre-image.
   * @param row The bar row.
   * @param value The new value.
   * @example
   * ```
   * // private helper; wired to the nudge buttons and the value input
   * declare const row: QuickBar;
   * setValue(row, 4);
   * ```
   */
  function setValue(row: QuickBar, value: number): void {
    if (row.target === null || !canWrite(row) || !Number.isFinite(value) || value === row.current) return;
    ctx.dispatchIntent([buildUpdate(row.target.doc.id, [{ path: row.target.path, old: row.current, value }])]);
  }

  /** The save function of a row's value field. It holds the leaf the row targets, so text typed
   * for one token is written there after another token is selected. Anything that is not a
   * number is ignored.
   * @param row The bar row the text is typed into.
   * @returns A save function that writes the typed number to the row's leaf.
   * @example
   * ```
   * // private helper; wired to the value input
   * declare const row: QuickBar;
   * valueSaver(row)("actor-1#/system/hp", "4");
   * ```
   */
  function valueSaver(row: QuickBar): (target: string, raw: string) => void {
    const leaf = row.target;
    return (_target, raw) => {
      if (!leaf || raw.trim() === "") return;
      const doc = ctx.documents.get(leaf.doc.id);
      if (!doc) return;
      const current = getPointer(doc, leaf.path);
      if (typeof current === "number") setValue({ ...row, current, target: { doc, path: leaf.path } }, Number(raw));
    };
  }
</script>

{#if token}
  <section class="token-quick-edit" data-testid="token-quick-edit" data-tour="actors.quick-edit">
    <h4 class="section-title">{t("actors.quickEdit")}</h4>
    <TokenElevationControl {tokenId} />
    <ConditionTogglePalette />
    {#if rows.length > 0}
      <label class="step">
        {t("actors.quickBarStep")}
        <input type="number" min="0" step="any" data-testid="quick-bar-step" bind:value={step} />
      </label>
      {#each rows as row, i (i)}
        {@const reason = whyDisabled(row)}
        <div class="bar-row" data-testid="quick-bar-row">
          <span class="label">{row.label}</span>
          <button type="button" data-testid="quick-bar-dec" title={reason} aria-label={t("actors.quickBarDecrease", { label: row.label })} use:disabledReason={{ disabled: reason !== undefined, reason: reason ?? "" }} onclick={() => setValue(row, row.current - step)}>−</button>
          <input
            type="number" step="any" data-testid="quick-bar-value" title={reason} aria-label={t("actors.quickBarValue", { label: row.label })}
            disabled={reason !== undefined}
            use:saveOnLeave={{ target: `${row.target?.doc.id ?? tokenId}#${row.target?.path ?? i}`, value: String(row.current), save: valueSaver(row) }}
          />
          <button type="button" data-testid="quick-bar-inc" title={reason} aria-label={t("actors.quickBarIncrease", { label: row.label })} use:disabledReason={{ disabled: reason !== undefined, reason: reason ?? "" }} onclick={() => setValue(row, row.current + step)}>+</button>
          <span class="max">/ {row.max}</span>
        </div>
      {/each}
    {/if}
  </section>
{/if}

<style lang="scss">
  .token-quick-edit {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .bar-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .label {
    flex: 1 1 6em;
  }
  .bar-row input:where(:not([type="checkbox"], [type="radio"])),
  .step input:where(:not([type="checkbox"], [type="radio"])),
  .bar-row button {
    min-height: 44px;
  }
  .bar-row button {
    min-width: 44px;
  }
  .bar-row input:where(:not([type="checkbox"], [type="radio"])) {
    width: 6em;
  }
</style>