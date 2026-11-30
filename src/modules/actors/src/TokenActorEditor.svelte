<script lang="ts">
  // GM-only editors for the selected token's LINKED actor, the fields no actor-sheet control
  // covers: its facing-limited sight, its nameplate and bars, and its visual.
  // Every write targets the actor document with the RAW stored value as the OCC pre-image (the
  // server's field-level optimistic-concurrency check rejects an Update whose `old` differs).
  // A raw or instanced token has no shared actor, so the section renders nothing for it.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "@shadowcat/ui-kit";
  import { buildUpdate, type ActorEngine, type BarAttribute, type BarDisplayMode, type Condition, type ConditionRegistryEngine, type FacingVision, type TokenEngine, type TokenVisual, type WireDocument } from "@shadowcat/core";
  import BarModeSelect from "./BarModeSelect.svelte";
  import BarsEditor from "./BarsEditor.svelte";
  import FacingVisionControl from "./FacingVisionControl.svelte";
  import VisualKindEditor from "./VisualKindEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let { tokenId }: {
    /** The selected token's id, or `null` when no single token is selected. */
    tokenId: string | null;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** The linked actor of the selected token, or `null` when there is none to edit. */
  const actor = $derived.by((): WireDocument | null => {
    subscribe();
    if (!tokenId) return null;
    const actorId = (ctx.documents.get(tokenId)?.engine as TokenEngine | undefined)?.actor_id;
    return actorId ? (ctx.documents.get(actorId) ?? null) : null;
  });

  /** The actor's raw engine body. */
  const engine = $derived(actor?.engine as ActorEngine | undefined);

  const conditionOptions = $derived.by((): [string, Condition][] => {
    subscribe();
    const reg = ctx.documents.query("condition-registry")[0]?.engine as ConditionRegistryEngine | undefined;
    return Object.entries(reg?.conditions ?? {});
  });

  /** Whether the visual editor is open. */
  let editingVisual = $state(false);
  /** The visual editor's last built visual, or `null` while its active kind is incomplete. */
  let editedVisual = $state<TokenVisual | null>(null);

  /** Dispatches a single-path Update on the actor with the raw stored value as `old`.
   * @param path The pointer to write.
   * @param old The raw stored value.
   * @param value The new value.
   * @example
   * ```
   * // private helper; wired to each editor's commit
   * write("/engine/bars", null, []);
   * ```
   */
  function write(path: string, old: unknown, value: unknown): void {
    if (!actor) return;
    ctx.dispatchIntent([buildUpdate(actor.id, [{ path, old, value }])]);
  }

  /** Writes the facing-limited field of view.
   * @param next The new value, or `null` for all-round sight.
   * @example
   * ```
   * // private helper; wired to the facing control
   * commitFacing(null);
   * ```
   */
  function commitFacing(next: FacingVision | null): void {
    write("/engine/facing_vision", engine?.facing_vision ?? null, next);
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
    write("/engine/bars", engine?.bars ?? null, next.length > 0 ? $state.snapshot(next) : null);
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
    write("/engine/nameplate_mode", engine?.nameplate_mode ?? null, next);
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
    write("/engine/visual", engine?.visual ?? null, visual);
    editingVisual = false;
    editedVisual = null;
  }
</script>

{#if ctx.role === "gm" && actor && engine}
  <section class="token-actor" data-testid="token-actor-editor">
    <h4 class="section-title">{t("actors.actorSection")}</h4>
    <div class="facing-edit" aria-label={t("actors.facingVision")}>
      <span>{t("actors.facingVision")}</span>
      <FacingVisionControl value={engine.facing_vision ?? null} onCommit={commitFacing} />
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
  </section>
{/if}

<style lang="scss">
  .token-actor,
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
