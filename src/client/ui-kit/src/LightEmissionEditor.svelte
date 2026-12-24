<script lang="ts">
  // Shared carried-light emission editor: the field set for one `LightEmission` payload
  // (enabled / color / intensity / radii / falloff). Deliberately value-only — the OWNING
  // surface (actor row, actor sheet, token-override control) decides what `null` means around
  // it (no emission vs. inherit) and owns the dispatch, so the raw-`old` OCC pre-image read
  // stays at the call site that knows the document path.
  import { getAppContext } from "./appContext";
  import Select from "./Select.svelte";
  import { saveOnLeave } from "./saveOnLeave";
  import type { LightEmission, FalloffCurve } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  let { target, value, disabled = false, carriedByToken = false, onCommit }: {
    /** The id of the document whose emission this is. */
    target: string;
    /** The emission being edited (never `null` — the parent renders this component only when an
     * emission exists and handles the absent/inherit states itself). */
    value: LightEmission;
    /** Read-only mode (a sheet the viewer may not edit). */
    disabled?: boolean;
    /** Whether the emission is carried by a token (actor row, actor sheet, token override). Only
     * then is the "follow token facing" control shown: a standalone light has no token to follow. */
    carriedByToken?: boolean;
    /** Called on every edit with the edited document and a change to apply to its stored
     * emission; the result replaces the whole emission (one nested payload, one `/light` write).
     * A typed field may be saved after another document is shown. */
    onCommit: (target: string, change: (now: LightEmission) => LightEmission) => void;
  } = $props();

  const falloffCurves: FalloffCurve[] = ["linear", "quadratic", "none"];

  /**
   * Locale label for a falloff curve option.
   * @param f The curve id.
   * @returns The localized display label.
   * @example
   * ```
   * // private helper; wired to the falloff select's options
   * falloffLabel("quadratic"); // localized "Quadratic"
   * ```
   */
  const falloffLabel = (f: FalloffCurve): string =>
    f === "linear" ? t("tools.falloffLinear") : f === "quadratic" ? t("tools.falloffQuadratic") : t("tools.falloffNone");

  /** Commit some fields of the emission, preserving the rest.
   * @param doc The document to change.
   * @param patch The field(s) to change.
   * @example
   * ```
   * // private helper; wired to every control
   * commit("doc-1", { intensity: 0.5 });
   * ```
   */
  function commit(doc: string, patch: Partial<LightEmission>): void {
    onCommit(doc, (now) => ({ ...now, ...patch }));
  }

  /** Remove one optional field of the emission.
   * @param doc The document to change.
   * @param key The field to drop.
   * @example
   * ```
   * // private helper; wired to the two option checkboxes
   * drop("doc-1", "angle");
   * ```
   */
  function drop(doc: string, key: "activeBelowEnv" | "angle"): void {
    onCommit(doc, (now) => {
      const next = { ...now };
      delete next[key];
      return next;
    });
  }

  /** Commit a numeric field from a number input, ignoring a non-finite parse.
   * @param doc The document to change.
   * @param key The emission field to write.
   * @param raw The input's raw string value.
   * @example
   * ```
   * // private helper; wired to the number inputs
   * commitNumber("doc-1", "brightRadius", "2.5");
   * ```
   */
  function commitNumber(doc: string, key: "intensity" | "brightRadius" | "dimRadius", raw: string): void {
    // An emptied field (`Number("") === 0`, not NaN) must not silently write 0 — no commit.
    if (raw.trim() === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    commit(doc, { [key]: n });
  }

  /** The default darkness threshold written when "activates only in darkness" is first checked. */
  const DEFAULT_DARKNESS_THRESHOLD = 0.5;
  /** The default cone width, in degrees, written when "cone" is first checked. */
  const DEFAULT_CONE_ANGLE = 90;

  /** Toggle the darkness-activation window. Unchecking drops the field (absent = always active).
   * @param on Whether the window is enabled.
   * @example
   * ```
   * // private helper; wired to the darkness checkbox
   * setDarknessWindow(true);
   * ```
   */
  function setDarknessWindow(on: boolean): void {
    if (on) {
      commit(target, { activeBelowEnv: DEFAULT_DARKNESS_THRESHOLD });
      return;
    }
    drop(target, "activeBelowEnv");
  }

  /** Commit the darkness threshold, clamped into `[0, 1]`; a non-numeric or empty edit is ignored.
   * @param doc The document to change.
   * @param raw The slider's raw string value.
   * @example
   * ```
   * // private helper; wired to the threshold slider
   * commitThreshold("doc-1", "1.5"); // commits 1
   * ```
   */
  function commitThreshold(doc: string, raw: string): void {
    if (raw.trim() === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    commit(doc, { activeBelowEnv: Math.min(1, Math.max(0, n)) });
  }

  /** Toggle the cone shape. Unchecking drops the angle (absent = the full-circle radial light).
   * @param on Whether the light is a cone.
   * @example
   * ```
   * // private helper; wired to the cone checkbox
   * setCone(true);
   * ```
   */
  function setCone(on: boolean): void {
    if (on) {
      commit(target, { angle: DEFAULT_CONE_ANGLE });
      return;
    }
    drop(target, "angle");
  }

  /** Commit the cone width, clamped into `(0, 360]` (the server refuses 0 and anything over a
   * full turn); a non-numeric or empty edit is ignored.
   * @param doc The document to change.
   * @param raw The input's raw string value.
   * @example
   * ```
   * // private helper; wired to the cone width input
   * commitAngle("doc-1", "400"); // commits 360
   * ```
   */
  function commitAngle(doc: string, raw: string): void {
    if (raw.trim() === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    commit(doc, { angle: Math.min(360, n) });
  }

  /** Commit the cone direction in degrees; any finite value is legal. A non-numeric or empty
   * edit is ignored.
   * @param doc The document to change.
   * @param raw The input's raw string value.
   * @example
   * ```
   * // private helper; wired to the cone direction input
   * commitRotation("doc-1", "90");
   * ```
   */
  function commitRotation(doc: string, raw: string): void {
    if (raw.trim() === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    commit(doc, { rotation: n });
  }
</script>

<div class="light-emission-editor">
  <label>
    <input
      type="checkbox"
      data-testid="emission-enabled"
      checked={value.enabled}
      {disabled}
      onchange={(e) => commit(target, { enabled: e.currentTarget.checked })}
    />
    {t("tools.enabled")}
  </label>
  <input
    type="color"
    data-testid="emission-color"
    aria-label={t("tools.color")}
    {disabled}
    use:saveOnLeave={{ target, value: /^#[0-9a-fA-F]{6}$/.test(value.color) ? value.color : "#ffffff", onChange: true, save: (doc, typed) => commit(doc, { color: typed }) }}
  />
  <label>
    {t("tools.intensity")}
    <input
      type="number"
      data-testid="emission-intensity"
      min="0"
      max="1"
      step="0.05"
      {disabled}
      use:saveOnLeave={{ target, value: String(value.intensity), save: (doc, typed) => commitNumber(doc, "intensity", typed) }}
    />
  </label>
  <label>
    {t("tools.brightRadius")}
    <input
      type="number"
      data-testid="emission-bright"
      min="0"
      step="0.5"
      {disabled}
      use:saveOnLeave={{ target, value: String(value.brightRadius), save: (doc, typed) => commitNumber(doc, "brightRadius", typed) }}
    />
  </label>
  <label>
    {t("tools.dimRadius")}
    <input
      type="number"
      data-testid="emission-dim"
      min="0"
      step="0.5"
      {disabled}
      use:saveOnLeave={{ target, value: String(value.dimRadius), save: (doc, typed) => commitNumber(doc, "dimRadius", typed) }}
    />
  </label>
  <Select
    testid="emission-falloff"
    label={t("tools.falloff")}
    options={falloffCurves.map((f) => ({ value: f, label: falloffLabel(f) }))}
    value={value.falloff?.curve ?? "linear"}
    {disabled}
    onchange={(next) => commit(target, { falloff: { curve: next as FalloffCurve } })}
  />
  <label>
    <input
      type="checkbox"
      data-testid="emission-darkness-only"
      checked={value.activeBelowEnv != null}
      {disabled}
      onchange={(e) => setDarknessWindow(e.currentTarget.checked)}
    />
    {t("tools.darknessOnly")}
  </label>
  {#if value.activeBelowEnv != null}
    <label>
      {t("tools.darknessThreshold")}
      <input
        type="range"
        data-testid="emission-darkness-threshold"
        min="0"
        max="1"
        step="0.05"
        {disabled}
        use:saveOnLeave={{ target, value: String(value.activeBelowEnv), onChange: true, save: commitThreshold }}
      />
    </label>
  {/if}
  <label>
    <input
      type="checkbox"
      data-testid="emission-cone"
      checked={value.angle != null}
      {disabled}
      onchange={(e) => setCone(e.currentTarget.checked)}
    />
    {t("tools.cone")}
  </label>
  {#if value.angle != null}
    <label>
      {t("tools.coneAngle")}
      <input
        type="number"
        data-testid="emission-cone-angle"
        min="1"
        max="360"
        step="5"
        {disabled}
        use:saveOnLeave={{ target, value: String(value.angle), save: commitAngle }}
      />
    </label>
    <label>
      {t("tools.coneRotation")}
      <input
        type="number"
        data-testid="emission-cone-rotation"
        step="5"
        {disabled}
        use:saveOnLeave={{ target, value: String(value.rotation), save: commitRotation }}
      />
    </label>
    {#if carriedByToken}
      <label>
        <input
          type="checkbox"
          data-testid="emission-follow-token"
          checked={value.followTokenRotation}
          {disabled}
          onchange={(e) => commit(target, { followTokenRotation: e.currentTarget.checked })}
        />
        {t("tools.followTokenFacing")}
      </label>
    {/if}
  {/if}
</div>

<style lang="scss">
  .light-emission-editor {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .light-emission-editor input:where(:not([type="checkbox"], [type="radio"])) {
    min-height: 32px;

    @media (pointer: coarse) {
      min-height: 44px;
    }
  }
</style>
