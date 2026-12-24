<script lang="ts">
  // Editors for an actor's token options, the fields no actor-sheet control covers: its
  // facing-limited sight, its nameplate and bars, and its visual. The actor is addressed by
  // `docId` plus `basePrefix`, the pointer of the actor node inside that document ("" for a
  // top-level actor, "/embedded/actor/0" for an instanced token's copy). Every write carries the
  // RAW stored value as the OCC pre-image (the server's field-level optimistic-concurrency check
  // rejects an Update whose `old` differs). Role gating belongs to the host.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "@shadowcat/ui-kit";
  import { buildUpdate, deepEqual, getPointer, type ActorEngine, type BarAttribute, type BarDisplayMode, type Condition, type ConditionRegistryEngine, type FacingVision, type TokenVisual, type WireDocument } from "@shadowcat/core";
  import BarModeSelect from "./BarModeSelect.svelte";
  import BarsEditor from "./BarsEditor.svelte";
  import FacingVisionControl from "./FacingVisionControl.svelte";
  import VisualKindEditor from "./VisualKindEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let { docId, basePrefix }: {
    /** The document holding the actor: the actor itself, or the token carrying an instanced copy. */
    docId: string;
    /** The pointer of the actor node inside `docId`; `/engine` lives directly under it. */
    basePrefix: string;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** The document holding the actor, or `undefined` while it is absent from the store. */
  const doc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.get(docId);
  });

  /** The actor's raw engine body. */
  const engine = $derived(doc ? (getPointer(doc, `${basePrefix}/engine`) as ActorEngine | undefined) : undefined);

  const conditionOptions = $derived.by((): [string, Condition][] => {
    subscribe();
    const reg = ctx.documents.query("condition-registry")[0]?.engine as ConditionRegistryEngine | undefined;
    return Object.entries(reg?.conditions ?? {});
  });

  /** Whether the visual editor is open. */
  let editingVisual = $state(false);
  /** The visual editor's last built visual, or `null` while its active kind is incomplete. */
  let editedVisual = $state<TokenVisual | null>(null);

  /** Dispatches a single-path Update on the actor's engine body with the raw stored value as `old`.
   * @param field The field name under `/engine` to write.
   * @param old The raw stored value.
   * @param value The new value.
   * @example
   * ```
   * // private helper; wired to each editor's commit
   * write("bars", null, []);
   * ```
   */
  function write(field: string, old: unknown, value: unknown): void {
    ctx.dispatchIntent([buildUpdate(docId, [{ path: `${basePrefix}/engine/${field}`, old, value }])]);
  }

  /** Writes an edit of an actor's facing-limited field of view.
   * @param target The document the edit was made for.
   * @param change Maps the stored value to the new one, `null` for all-round sight.
   * @example
   * ```
   * // private helper; wired to the facing control
   * commitFacing("actor-1", () => null);
   * ```
   */
  function commitFacing(target: string, change: (now: FacingVision | null) => FacingVision | null): void {
    const current = ctx.documents.get(target);
    if (!current) return;
    const path = `${basePrefix}/engine/facing_vision`;
    const old = (getPointer(current, path) as FacingVision | undefined) ?? null;
    const next = change(old);
    if (deepEqual(next, old)) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path, old, value: next }])]);
  }

  /** Writes the bar list; an empty list is stored as `null`, the canonical absent.
   * @param next The new bar list.
   * @example
   * ```
   * // private helper; wired to the bars editor
   * commitBars([]);
   * ```
   */
  function commitBars(next: BarAttribute[]): void {
    write("bars", engine?.bars ?? null, next.length > 0 ? $state.snapshot(next) : null);
  }

  /** Writes the nameplate mode.
   * @param next The chosen mode.
   * @example
   * ```
   * // private helper; wired to the mode select
   * commitNameplateMode("always");
   * ```
   */
  function commitNameplateMode(next: BarDisplayMode): void {
    write("nameplate_mode", engine?.nameplate_mode ?? null, next);
  }

  /** Writes the editor's built visual and closes the editor. `$state.snapshot` strips the deep
   * reactive proxy a `$state` field puts around an assigned object, which would fail the
   * `structuredClone` a later token placement performs.
   * @example
   * ```
   * // private helper; wired to the apply button
   * applyVisual();
   * ```
   */
  function applyVisual(): void {
    const visual = $state.snapshot(editedVisual);
    if (!visual) return;
    write("visual", engine?.visual ?? null, visual);
    editingVisual = false;
    editedVisual = null;
  }
</script>

{#if engine}
  <div class="actor-options">
    <div class="facing-edit" aria-label={t("actors.facingVision")}>
      <span>{t("actors.facingVision")}</span>
      <FacingVisionControl target={docId} value={engine.facing_vision ?? null} onCommit={commitFacing} />
    </div>
    <div class="bars-edit" aria-label={t("actors.bars")}>
      <span>{t("actors.bars")}</span>
      <div class="field">{t("actors.nameplateMode")}
        <BarModeSelect
          value={engine.nameplate_mode ?? "hover"} label={t("actors.nameplateMode")} testId="actor-nameplate-mode"
          onChange={(mode) => mode !== null && commitNameplateMode(mode)}
        />
      </div>
      <BarsEditor bars={engine.bars ?? []} onCommit={commitBars} />
    </div>
    <button type="button" class="edit-visual" onclick={() => { editingVisual = !editingVisual; editedVisual = null; }}>
      {t("actors.editVisual")}
    </button>
    {#if editingVisual}
      <div class="visual-edit">
        <VisualKindEditor {conditionOptions} initial={engine.visual} onBuild={(v) => (editedVisual = v)} />
        <button type="button" disabled={!editedVisual} onclick={applyVisual}>{t("actors.applyVisual")}</button>
        <button type="button" onclick={() => { editingVisual = false; editedVisual = null; }}>{t("actors.cancelVisual")}</button>
      </div>
    {/if}
  </div>
{/if}

<style lang="scss">
  .actor-options,
  .facing-edit,
  .bars-edit,
  .visual-edit {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .edit-visual,
  .visual-edit button {
    min-height: var(--input-height-coarse);
  }
</style>