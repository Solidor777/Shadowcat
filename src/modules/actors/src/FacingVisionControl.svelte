<script lang="ts">
  // Value-only editor for a creature's facing-limited field of view (`FacingVision`): an enable
  // checkbox, the forward arc's width as a slider plus a number field, and the all-round
  // awareness radius in cells. The OWNING surface (an actor row, a token-override control) owns
  // the dispatch, so the raw-`old` OCC pre-image stays at the call site that knows the path.
  // The slider commits on release and the number fields when they are left, so one gesture is one
  // write. A commit names the document it was made for and the edit to apply to its stored value. The bounds match the server's `FacingVision::validate`: the arc is in
  // (0, 360] degrees and the awareness radius is >= 0.
  import { getAppContext, saveOnLeave, longPressLabel } from "@shadowcat/ui-kit";
  import type { FacingVision } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  /** The value a freshly enabled creature starts from: a wide forward arc with a one-cell
   * all-round bubble, so enabling the control never blinds a token to its own neighbours. */
  const ENABLED_DEFAULT: FacingVision = { arc: 120, near: 1 };

  let { target, value, disabled = false, toggleable = true, onCommit }: {
    /** The document the value belongs to; empty for an unsaved draft. */
    target: string;
    /** The value being edited; `null` renders the control disabled-off (all-round sight). */
    value: FacingVision | null;
    /** Read-only mode (a surface the viewer may not edit). */
    disabled?: boolean;
    /** Whether the enable checkbox is offered. A surface whose absent value means something
     * other than "all-round" (a token override, where absent inherits) hides it and passes a
     * non-null `value`; an arc of 360 is then the way to remove the restriction. */
    toggleable?: boolean;
    /** Commit callback: `change` maps the value stored on `target` to the WHOLE new value, `null`
     * when the checkbox is cleared. */
    onCommit: (target: string, change: (now: FacingVision | null) => FacingVision | null) => void;
  } = $props();

  /** Flip the enable checkbox: on commits `ENABLED_DEFAULT`, off commits `null`.
   * @param on Whether the checkbox is now checked.
   * @example
   * ```
   * // private helper; wired to the checkbox's onchange
   * setEnabled(true);
   * ```
   */
  function setEnabled(on: boolean): void {
    onCommit(target, () => (on ? { ...ENABLED_DEFAULT } : null));
  }

  /** Commit a new arc width. A non-finite or non-positive entry is ignored; a width above 360
   * is clamped to the full circle (no restriction).
   * @param doc The document the width was entered for.
   * @param raw The entered width in degrees.
   * @example
   * ```
   * // private helper; wired to the slider and the number field
   * setArc("actor-1", 90);
   * ```
   */
  function setArc(doc: string, raw: number): void {
    if (!Number.isFinite(raw) || raw <= 0) return;
    onCommit(doc, (now) => (now === null ? null : { ...now, arc: Math.min(raw, 360) }));
  }

  /** Commit a new all-round awareness radius. A non-finite or negative entry is ignored.
   * @param doc The document the radius was entered for.
   * @param raw The entered radius in grid cells.
   * @example
   * ```
   * // private helper; wired to the awareness field
   * setNear("actor-1", 2);
   * ```
   */
  function setNear(doc: string, raw: number): void {
    if (!Number.isFinite(raw) || raw < 0) return;
    onCommit(doc, (now) => (now === null ? null : { ...now, near: raw }));
  }

  /** Reads a number field's text; empty is not a number.
   * @param typed The field's text.
   * @returns The number, or `NaN`.
   * @example
   * ```
   * toNumber(""); // NaN
   * ```
   */
  function toNumber(typed: string): number {
    return typed.trim() === "" ? NaN : Number(typed);
  }
</script>

<div class="facing-vision">
  {#if toggleable}
    <label title={t("actors.facingVisionEnabledHint")} use:longPressLabel={{ label: t("actors.facingVisionEnabledHint") }}>
      <input
        type="checkbox"
        data-testid="facing-enabled"
        checked={value !== null}
        {disabled}
        onchange={(e) => setEnabled(e.currentTarget.checked)}
      />
      {t("actors.facingVisionEnabled")}
    </label>
  {/if}
  {#if value !== null}
    <label>
      {t("actors.facingArc")}
      <input
        type="range"
        min="1"
        max="360"
        step="1"
        data-testid="facing-arc-slider"
        aria-label={t("actors.facingArcSlider")}
        value={value.arc}
        {disabled}
        onchange={(e) => setArc(target, e.currentTarget.valueAsNumber)}
      />
      <input
        type="number"
        min="1"
        max="360"
        step="1"
        data-testid="facing-arc"
        {disabled}
        use:saveOnLeave={{ target, value: String(value.arc), save: (doc, typed) => setArc(doc, toNumber(typed)) }}
      />
    </label>
    <label>
      {t("actors.facingNear")}
      <input
        type="number"
        min="0"
        step="0.5"
        data-testid="facing-near"
        {disabled}
        use:saveOnLeave={{ target, value: String(value.near), save: (doc, typed) => setNear(doc, toNumber(typed)) }}
      />
    </label>
  {/if}
</div>

<style lang="scss">
  .facing-vision {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .facing-vision label {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .facing-vision input[type="number"],
  .facing-vision input[type="range"] {
    min-height: 32px;

    @media (pointer: coarse) {
      min-height: 44px;
    }
  }
  .facing-vision input[type="checkbox"] {
    min-width: 24px;
    min-height: 24px;
  }
</style>