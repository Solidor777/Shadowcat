<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, setField, setFields, Select, disabledReason, scrollFade, TextBox } from "@shadowcat/ui-kit";
  import { getPointer, firstChannel, type WireDocument, type TableEngine, type TableRow, type DrawRule, type WireAudience } from "@shadowcat/core";
  import { addRow, removeRow, moveRow, setRow, normalizeRowsForDraw } from "./rowOps";
  import RowEditor from "./RowEditor.svelte";

  // Rollable-table sheet: name/description/draw-rule fields, a rows editor (whole-array
  // replace on every mutation — `set_pointer` cannot grow arrays), and a Draw affordance that
  // posts a chat draw. Reads the OPTIMISTIC store; every write's `old` is the RAW current
  // stored value. `readOnly` gates every write control; Draw is gated separately by
  // `channel === null` (a missing channel-registry, independent of write permission).
  let {
    docId,
    systemPrefix,
  }: {
    /** The table document this sheet edits (a table is never embedded, never parented). */
    docId: string;
    /** The write root for the opaque `system` tree; `basePrefix`/`enginePrefix`/`namePrefix`
     * below are derived from it, same pattern as every other sheet. */
    systemPrefix: string;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  const basePrefix = $derived(systemPrefix.replace(/\/system$/, ""));
  const enginePrefix = $derived(`${basePrefix}/engine`);
  const namePrefix = $derived(`${basePrefix}/name`);
  const rowsPath = $derived(`${enginePrefix}/rows`);
  const drawPath = $derived(`${enginePrefix}/draw`);
  const descriptionPath = $derived(`${enginePrefix}/description`);

  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const doc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.get(docId);
  });
  const name = $derived.by((): string | null => (doc ? (getPointer(doc, namePrefix) as string | null | undefined) ?? null : null));
  const engine = $derived.by((): TableEngine | undefined => (doc ? (getPointer(doc, enginePrefix) as TableEngine | undefined) : undefined));
  const readOnly = $derived(!doc || !ctx.canEdit(doc, enginePrefix));
  const channel = $derived.by((): string | null => {
    subscribe();
    return firstChannel(ctx.documents);
  });

  let drawCount = $state(1);
  // Who may read the next draw; never stored on the table. Quick draw and chat table links
  // stay public.
  let drawAudience = $state<"public" | "gm_only" | "blind">("public");

  /** Update the envelope `name` field.
   * @param value The new name.
   * @example
   * ```
   * // private function; not part of the public API — wired to the name input
   * setName("Random Encounters");
   * ```
   */
  function setName(value: string): void {
    if (!doc) return;
    setField(ctx, docId, namePrefix, name, value);
  }

  /** Update `engine/description`.
   * @param value The new description.
   * @example
   * ```
   * // private function; not part of the public API — wired to the description textarea
   * setDescription("A table of minor magic items.");
   * ```
   */
  function setDescription(value: string): void {
    if (!doc || !engine) return;
    setField(ctx, docId, descriptionPath, engine.description, value);
  }

  /** Update `engine/draw` (the whole rule object) together with `engine/rows`, reshaped for
   * the new rule via `normalizeRowsForDraw` — `TableEngine::validate` requires `range: None`
   * under `Weighted` and `range: Some` under `Formula` for EVERY row, checked against the
   * whole post-image, so switching rules while an existing row's `range` disagrees would be
   * rejected by the server. Dispatched as ONE atomic Update (`setFields`) carrying both
   * `FieldChange`s so the post-image is never a rule/rows mismatch.
   * @param value The replacement draw rule.
   * @example
   * ```
   * // private function; not part of the public API — wired to the draw-rule select
   * setDraw({ kind: "weighted" });
   * ```
   */
  function setDraw(value: DrawRule): void {
    if (!doc || !engine) return;
    setFields(ctx, docId, [
      { path: drawPath, old: engine.draw, value },
      { path: rowsPath, old: engine.rows, value: normalizeRowsForDraw(engine.rows, value) },
    ]);
  }

  /** Update `engine/rows` (the whole array).
   * @param value The replacement rows array.
   * @example
   * ```
   * // private function; not part of the public API — wired to every row mutation below
   * declare const rows: TableRow[];
   * setRows(rows);
   * ```
   */
  function setRows(value: TableRow[]): void {
    if (!doc || !engine) return;
    setField(ctx, docId, rowsPath, engine.rows, value);
  }

  /** Draws `drawCount` rows into chat over `channel` to the picked audience. Surfaces the server's
   * player-presentable refusal reason (over-cap count, empty table, cycle, missing asset, rate
   * limit) via `ctx.notify` — the count input carries no client-side maximum, matching the
   * server's own definition of the cap.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Draw button
   * draw();
   * ```
   */
  function draw(): void {
    if (channel === null) return;
    ctx.chat.drawTable({ tableId: docId, channel, count: drawCount, audience: { kind: drawAudience } satisfies WireAudience }).catch((e) => {
      ctx.notify(String(e instanceof Error ? e.message : e), "error");
    });
  }
</script>

<div class="sheet" role="dialog" aria-label={t("sheets.title")} use:scrollFade>
  <div class="sheet-header">
    <h2 class="panel-title">{name ?? t("sheetTable.title")}</h2>
  </div>

  {#if doc && engine}
    <label>{t("sheetTable.title")}
      <input data-testid="table-name" aria-label={t("sheetTable.title")} value={name ?? ""} disabled={readOnly}
        onchange={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></label>

    <div class="draw-controls">
      <label>{t("sheetTable.drawCount")}
        <input data-testid="table-draw-count" type="number" min="1" aria-label={t("sheetTable.drawCount")}
          value={drawCount} onchange={(e) => {
            const v = Number((e.currentTarget as HTMLInputElement).value);
            if (!Number.isNaN(v) && v > 0) drawCount = v;
          }} /></label>
      <label>{t("sheetTable.audience")}
        <Select
          label={t("sheetTable.audience")}
          options={[
            { value: "public", label: t("sheetTable.audienceEveryone") },
            { value: "gm_only", label: t("sheetTable.audienceGm") },
            { value: "blind", label: t("sheetTable.audienceBlind") },
          ]}
          value={drawAudience}
          onchange={(picked) => { drawAudience = picked as typeof drawAudience; }}
          testid="table-audience"
        /></label>
      <button type="button" data-testid="table-draw" use:disabledReason={{ disabled: channel === null, reason: t("sheetTable.noChannel") }} onclick={draw}>{t("sheetTable.draw")}</button>
      {#if channel === null}<span class="no-channel">{t("sheetTable.noChannel")}</span>{/if}
    </div>

    <label>{t("sheetTable.description")}
      <TextBox data-testid="table-description" aria-label={t("sheetTable.description")} disabled={readOnly}
        value={engine.description} onchange={(e) => setDescription((e.currentTarget as HTMLTextAreaElement).value)} /></label>

    <label>{t("sheetTable.drawRule")}
      <Select
        label={t("sheetTable.drawRule")}
        options={[{ value: "weighted", label: t("sheetTable.weighted") }, { value: "formula", label: t("sheetTable.formula") }]}
        value={engine.draw.kind}
        onchange={(picked) => {
        const kind = picked;
        setDraw(kind === "formula" ? { kind: "formula", notation: "1d20" } : { kind: "weighted" });
        }}
        testid="table-draw-rule"
        disabled={readOnly}
      /></label>

    {#if engine.draw.kind === "formula"}
      <label>{t("sheetTable.notation")}
        <input data-testid="table-notation" aria-label={t("sheetTable.notation")} disabled={readOnly}
          value={engine.draw.notation} onchange={(e) => setDraw({ kind: "formula", notation: (e.currentTarget as HTMLInputElement).value })} /></label>
    {/if}

    <h3 class="section-title">{t("sheetTable.rows")}</h3>
    {#each engine.rows as row, i (i)}
      <RowEditor
        {row}
        draw={engine.draw}
        disabled={readOnly}
        onChange={(next) => i < engine!.rows.length && setRows(setRow(engine!.rows, i, next))}
        onRemove={() => setRows(removeRow(engine!.rows, i))}
        onMoveUp={i > 0 ? () => setRows(moveRow(engine!.rows, i, -1)) : undefined}
        onMoveDown={i < engine.rows.length - 1 ? () => setRows(moveRow(engine!.rows, i, 1)) : undefined}
      />
    {/each}
    <button type="button" data-testid="table-add-row" disabled={readOnly} onclick={() => setRows(addRow(engine!.rows, engine!.draw, t("sheetTable.newRowLabel")))}>{t("sheetTable.addRow")}</button>
  {:else}
    <p class="missing">{t("sheets.missing")}</p>
  {/if}
</div>

<style lang="scss">
  .sheet { display: flex; flex-direction: column; gap: var(--gap-row); height: 100%; overflow: auto; }
  .section-title { margin-block-start: calc(var(--gap-section) - var(--gap-row)); }
  .sheet-header { display: flex; align-items: center; justify-content: space-between; }
  // Each field stacks its label text above its control. The row and entry editors are child
  // components whose own scoped styles do not reach this sheet, so their labels are matched through
  // :global under the sheet root.
  label,
  .sheet :global(.row > label),
  .sheet :global(.entry > label) { display: flex; flex-direction: column; gap: var(--gap-group); }
  .draw-controls { display: flex; align-items: center; gap: var(--gap-group); }
  .no-channel { opacity: 0.7; font-style: italic; }
  .missing { opacity: 0.7; font-style: italic; }
</style>