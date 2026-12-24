<script lang="ts">
  import { getAppContext, Select } from "@shadowcat/ui-kit";
  import { createSubscriber } from "svelte/reactivity";
  import { onDestroy } from "svelte";
  import { buildUpdate, deepEqual, type SceneEngine, type SceneLevel, type RegionTrigger, type TriggerEvent, type NoticeAudience, type AmbientLightMode } from "@shadowcat/core";
  import { type ToolController, type DrawMode, type TemplateMode, type RegionShapeMode, type RegionBehaviorMode } from "./controller.svelte";
  import AssetPicker from "./AssetPicker.svelte";
  import LevelsEditor from "./LevelsEditor.svelte";
  import RegionTriggerTeleportEditor from "./RegionTriggerTeleportEditor.svelte";
  import DormantRegionList from "./DormantRegionList.svelte";
  import { MAX_OVERLAY_DISPLAY_CHARS } from "@shadowcat/render";
  import { parseElevation } from "./parseElevation";
  import { startHoldRepeat, type GridEditKey } from "./gridEdit";

  /** The props of the tool options body. */
  interface Props {
    /** The rail's tool controller whose active tool's options this renders. */
    controller: ToolController;
  }
  const { controller }: Props = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  // Authoring tools are GM-only; the branch cannot render for a non-GM even if one became active.
  const isGm = ctx.role === "gm";

  // Reactive bridge: the levels editor re-reads the viewed scene when its document changes.
  const subscribeDocuments = createSubscriber((update) => ctx.documents.subscribe(update));
  /** The viewed scene document the levels tool edits, or `undefined` when no scene is viewed. */
  const viewedScene = $derived.by(() => {
    subscribeDocuments();
    const id = ctx.viewedSceneId;
    return id === null ? undefined : ctx.documents.query("scene").find((s) => s.id === id);
  });
  /** The viewed scene's authored levels. */
  const viewedLevels = $derived((viewedScene?.engine as SceneEngine | undefined)?.levels ?? []);

  /** Writes a scene's whole `engine.levels` array, OCC-dispatched with the stored value as `old`.
   * The scene is named by the editor, because a typed field is saved when it is left and another
   * scene may be viewed by then. Nothing is written when the scene is gone or nothing changes.
   * @param scene The scene document id.
   * @param change Maps the stored levels to the new ones.
   * @example
   * ```
   * changeLevels("scene-1", (now) => now.slice(1));
   * ```
   */
  function changeLevels(scene: string, change: (now: SceneLevel[]) => SceneLevel[]): void {
    const doc = ctx.documents.get(scene);
    if (!doc) return;
    const old = (doc.engine as SceneEngine).levels ?? [];
    const next = change(old);
    if (deepEqual(next, old)) return;
    ctx.dispatchIntent([buildUpdate(scene, [{ path: "/engine/levels", old, value: next }])]);
  }

  /** One on-screen grid edit button. */
  interface GridButton {
    /** The step the button applies. */
    key: GridEditKey;
    /** The symbol drawn on the button. */
    glyph: string;
    /** The accessible name. */
    label: string;
  }
  /** The grid edit buttons that move the map, in the order the pad lists them. */
  const gridMoveKeys: GridButton[] = [
    { key: "left", glyph: "←", label: t("tools.gridStep.left") },
    { key: "up", glyph: "↑", label: t("tools.gridStep.up") },
    { key: "down", glyph: "↓", label: t("tools.gridStep.down") },
    { key: "right", glyph: "→", label: t("tools.gridStep.right") },
  ];
  /** The grid edit buttons that resize the cells. */
  const gridSizeKeys: GridButton[] = [
    { key: "sizeDown", glyph: "−", label: t("tools.gridStep.sizeDown") },
    { key: "sizeUp", glyph: "+", label: t("tools.gridStep.sizeUp") },
  ];
  /** The grid edit buttons that scale the map. */
  const gridScaleKeys: GridButton[] = [
    { key: "scaleDown", glyph: "−", label: t("tools.gridStep.scaleDown") },
    { key: "scaleUp", glyph: "+", label: t("tools.gridStep.scaleUp") },
  ];

  /** Stops the held step button's repeat, or `null` while no step button is held. */
  let stopHold: (() => void) | null = null;

  /** Ends the held step button's repeat.
   * @example
   * ```
   * releaseGridStep();
   * ```
   */
  function releaseGridStep(): void {
    stopHold?.();
    stopHold = null;
  }

  /** Takes a grid step now and keeps repeating it while the pointer stays down. The Coarse toggle
   * picks the step size, read at each repeat so toggling mid-hold takes effect.
   * @param key The step the pressed button takes.
   * @example
   * ```
   * pressGridStep("left");
   * ```
   */
  function pressGridStep(key: GridEditKey): void {
    releaseGridStep();
    controller.stepGrid(key, controller.gridCoarse);
    stopHold = startHoldRepeat(() => controller.stepGrid(key, controller.gridCoarse));
  }

  /** Takes one grid step for a keyboard or assistive-technology click. A pointer press already
   * stepped on pointer-down, and its click carries a nonzero `detail`.
   * @param key The step the activated button takes.
   * @param e The click event.
   * @example
   * ```
   * declare const e: MouseEvent;
   * clickGridStep("left", e);
   * ```
   */
  function clickGridStep(key: GridEditKey, e: MouseEvent): void {
    if (e.detail === 0) controller.stepGrid(key, controller.gridCoarse);
  }

  // The repeat ends with the mode: a Keep, Cancel or tool switch while a button is held must not
  // leave a timer stepping a draft that no longer exists.
  $effect(() => {
    if (controller.gridDraft === null) releaseGridStep();
  });
  onDestroy(releaseGridStep);

  const drawModes: DrawMode[] = ["freehand", "rect", "ellipse", "line"];
  const templateModes: TemplateMode[] = ["circle", "cone", "rect", "line"];
  const regionShapeModes: RegionShapeMode[] = ["rect", "circle", "polygon"];
  const regionBehaviors: RegionBehaviorMode[] = ["terrain", "impassable", "arrest", "ambient_light"];
  const ambientLightModes: AmbientLightMode[] = ["darken", "brighten", "override"];


  const triggerEvents: TriggerEvent[] = ["enter", "arrest", "exit", "turn_start", "turn_end", "round_start", "round_end"];
  /** The `TriggerEffect` discriminant vocabulary, mirroring the server's serde `type` tag. */
  type TriggerEffectType = RegionTrigger["effect"]["type"];
  const triggerEffectTypes: TriggerEffectType[] = ["condition_add", "condition_remove", "resource_delta", "chat_notice", "teleport", "scrolling_text"];
  const noticeAudiences: NoticeAudience[] = ["public", "gm_only", "owner"];

  /** Append a blank trigger row (a `condition_add` on `enter`) to the region tool's authored
   * list, persisted onto the next region the tool creates.
   * @example
   * ```
   * addRegionTrigger();
   * ```
   */
  function addRegionTrigger(): void {
    controller.regionTriggers.push({ on: "enter", effect: { type: "condition_add", condition: "" } });
  }

  /** Append a blank per-tag cost row (empty tag, cost 1) to the region tool's authored
   * `regionCostByTag` list, persisted onto the next region the tool creates.
   * @example
   * ```
   * addRegionCostByTagRow();
   * ```
   */
  function addRegionCostByTagRow(): void {
    controller.regionCostByTag.push({ tag: "", cost: 1 });
  }

  /** Arm the compound-region gesture: the region tool's drags then STAGE parts into the
   * `regionParts` list instead of persisting a single-shape region. A second click with
   * nothing staged yet cancels the gesture (the only escape hatch before the first drag —
   * an armed-but-empty list commits nothing either way).
   * @example
   * ```
   * toggleRegionCompound();
   * ```
   */
  function toggleRegionCompound(): void {
    if (controller.regionCompound && controller.regionParts.length === 0) {
      controller.discardRegionParts();
    } else {
      controller.regionCompound = true;
    }
  }

  /** Re-seat a row's effect when its type select changes. Each effect kind carries disjoint
   * fields, so a kind switch starts that row's payload fresh rather than carrying stale keys.
   * @param trig The trigger row being edited.
   * @param type The newly selected `TriggerEffect` discriminant.
   * @example
   * ```
   * declare const trig: RegionTrigger;
   * setRegionTriggerEffectType(trig, "chat_notice");
   * ```
   */
  function setRegionTriggerEffectType(trig: RegionTrigger, type: string): void {
    if (trig.effect.type === type) return;
    switch (type) {
      case "condition_remove": trig.effect = { type: "condition_remove", condition: "" }; break;
      case "resource_delta": trig.effect = { type: "resource_delta", resource: "", amount: 0 }; break;
      case "chat_notice": trig.effect = { type: "chat_notice", text: "", audience: "gm_only" }; break;
      case "teleport": trig.effect = { type: "teleport", target: { scene: null, x: 0, y: 0, elevation: null, vfx: null } }; break;
      case "scrolling_text": trig.effect = { type: "scrolling_text", text: "" }; break;
      default: trig.effect = { type: "condition_add", condition: "" };
    }
  }

  /** Parse an amount field into a `Formula`: a finite numeric literal stays a number, anything
   * else is kept as formula source text (the server parse-checks it at ingress).
   * @param trig The trigger row being edited (a no-op unless it is a `resource_delta`).
   * @param raw The raw text the amount input reports.
   * @example
   * ```
   * declare const trig: RegionTrigger;
   * setRegionTriggerAmount(trig, "1d6");
   * ```
   */
  function setRegionTriggerAmount(trig: RegionTrigger, raw: string): void {
    if (trig.effect.type !== "resource_delta") return;
    const n = Number(raw);
    trig.effect.amount = raw.trim() !== "" && Number.isFinite(n) ? n : raw;
  }
</script>

{#if isGm && controller.active === "place"}
  <AssetPicker {controller} />
{:else if isGm && controller.active === "levels" && viewedScene}
  <LevelsEditor target={viewedScene.id} levels={viewedLevels} onCommit={changeLevels} />
{:else if isGm && controller.active === "grid" && controller.gridDraft}
  {@const draft = controller.gridDraft}
  <div class="controls grid-controls" data-testid="grid-controls">
    <p class="hint">
      {t("tools.gridHint")}
      <span data-testid="grid-detect-hint">{t("tools.gridDetectHint")}</span>
      {#if controller.gridDetect === "none"}<strong role="status" data-testid="grid-detect-none">{t("tools.gridDetectNone")}</strong>{/if}
    </p>
    <div class="grid-row">
      <span class="grid-label">{t("tools.gridOffset")}</span>
      <output data-testid="grid-readout-offset">{draft.offsetX}, {draft.offsetY}</output>
      <div class="grid-pad">
        {#each gridMoveKeys as step (step.key)}
          <button
            type="button"
            class="grid-step grid-step-{step.key}"
            data-testid="grid-step-{step.key}"
            aria-label={step.label}
            title={step.label}
            onpointerdown={() => pressGridStep(step.key)}
            onpointerup={releaseGridStep}
            onpointerleave={releaseGridStep}
            onpointercancel={releaseGridStep}
            oncontextmenu={(e) => e.preventDefault()}
            onclick={(e) => clickGridStep(step.key, e)}
          >{step.glyph}</button>
        {/each}
      </div>
    </div>
    <div class="grid-row">
      <span class="grid-label">{t("tools.gridCell")}</span>
      <output data-testid="grid-readout-size">{draft.size}</output>
      <div class="grid-pair">
        {#each gridSizeKeys as step (step.key)}
          <button
            type="button"
            data-testid="grid-step-{step.key}"
            aria-label={step.label}
            title={step.label}
            onpointerdown={() => pressGridStep(step.key)}
            onpointerup={releaseGridStep}
            onpointerleave={releaseGridStep}
            onpointercancel={releaseGridStep}
            oncontextmenu={(e) => e.preventDefault()}
            onclick={(e) => clickGridStep(step.key, e)}
          >{step.glyph}</button>
        {/each}
      </div>
    </div>
    <div class="grid-row">
      <span class="grid-label">{t("tools.gridScale")}</span>
      <span><output data-testid="grid-readout-scale">{Math.round(draft.scale * 100)}</output>%</span>
      <div class="grid-pair">
        {#each gridScaleKeys as step (step.key)}
          <button
            type="button"
            data-testid="grid-step-{step.key}"
            aria-label={step.label}
            title={step.label}
            onpointerdown={() => pressGridStep(step.key)}
            onpointerup={releaseGridStep}
            onpointerleave={releaseGridStep}
            onpointercancel={releaseGridStep}
            oncontextmenu={(e) => e.preventDefault()}
            onclick={(e) => clickGridStep(step.key, e)}
          >{step.glyph}</button>
        {/each}
      </div>
    </div>
    <div class="grid-row grid-actions">
      <button
        type="button"
        data-testid="grid-coarse"
        aria-pressed={controller.gridCoarse}
        onclick={() => (controller.gridCoarse = !controller.gridCoarse)}
      >{controller.gridCoarse ? t("tools.gridCoarse") : t("tools.gridFine")}</button>
      <button type="button" data-testid="grid-detect" disabled={controller.gridDetect === "busy"} onclick={() => void controller.detectGrid()}>{t("tools.gridDetect")}</button>
      <button type="button" data-testid="grid-keep" onclick={() => controller.keepGrid()}>{t("tools.gridKeep")}</button>
      <button type="button" data-testid="grid-cancel" onclick={() => controller.cancelGrid()}>{t("tools.gridCancel")}</button>
    </div>
  </div>
{:else if isGm && controller.active === "draw"}
  <div class="controls">
    <Select
      testid="draw-mode"
      label={t("tools.shape")}
      options={drawModes.map((m) => ({ value: m, label: m }))}
      value={controller.drawMode}
      onchange={(next) => (controller.drawMode = next as DrawMode)}
    />
    <input type="color" data-testid="draw-color" aria-label={t("tools.color")} bind:value={controller.strokeColor} />
  </div>
{:else if isGm && controller.active === "template"}
  <div class="controls">
    <Select
      testid="template-mode"
      label={t("tools.shape")}
      options={templateModes.map((m) => ({ value: m, label: m }))}
      value={controller.templateMode}
      onchange={(next) => (controller.templateMode = next as TemplateMode)}
    />
    <input type="color" data-testid="template-color" aria-label={t("tools.color")} bind:value={controller.templateColor} />
    {#if controller.templateMode === "cone"}
      <!-- Cone full aperture, degrees; empty persists an absent `shape.angle` (the render
           layer's own DEFAULT_CONE_ANGLE_DEGREES). `min`/`max` bound the authorable range to
           `TemplateEngine::validate`'s own EXCLUSIVE `(0.0, 180.0)` — `conePoints`' 3-point
           wedge is collinear at 180° and opens away from `direction` past it. These native
           attributes are advisory only (they neither clamp a typed value nor block `change`);
           `isValidTemplateAngle` in the controller is the real gate at dispatch time. -->
      <input
        type="number"
        step="0.1"
        min="0.1"
        max="179.9"
        data-testid="template-angle"
        aria-label={t("tools.templateAngle")}
        value={controller.templateAngle ?? ""}
        onchange={(e) => {
          const parsed = parseElevation(e.currentTarget.value);
          if (parsed !== undefined) controller.templateAngle = parsed;
        }}
      />
    {/if}
    {#if controller.templateMode === "line" || controller.templateMode === "rect"}
      <!-- A line's thickness, or a rect's second dimension alongside `size`; empty persists
           an absent `shape.width` (zero-width line / forced-square rect). -->
      <input
        type="number"
        step="1"
        min="0"
        data-testid="template-width"
        aria-label={t("tools.templateWidth")}
        value={controller.templateWidth ?? ""}
        onchange={(e) => {
          const parsed = parseElevation(e.currentTarget.value);
          if (parsed !== undefined) controller.templateWidth = parsed;
        }}
      />
    {/if}
  </div>
{:else if isGm && controller.active === "region"}
  <div class="controls">
    <Select
      testid="region-shape"
      label={t("tools.shape")}
      options={regionShapeModes.map((m) => ({ value: m, label: m }))}
      value={controller.regionShapeMode}
      onchange={(next) => (controller.regionShapeMode = next as RegionShapeMode)}
    />
    <Select
      testid="region-behavior"
      label={t("tools.behavior")}
      options={regionBehaviors.map((b) => ({ value: b, label: b }))}
      value={controller.regionBehavior}
      onchange={(next) => (controller.regionBehavior = next as RegionBehaviorMode)}
    />
    <input type="number" data-testid="region-cost" aria-label={t("tools.cost")} min="1" step="0.5" bind:value={controller.regionCost} disabled={controller.regionBehavior !== "terrain"} />
    {#if controller.regionBehavior === "terrain"}
      <!-- Per-movement-tag cost overrides: the flat `regionCost` above stays the fallback
           for a mover whose tags match none of these rows. -->
      {#each controller.regionCostByTag as row, i (i)}
        <div class="trigger-row" data-testid="region-cost-by-tag-row">
          <input
            data-testid="region-cost-by-tag-tag"
            aria-label={t("tools.regionCostByTag")}
            bind:value={row.tag}
          />
          <input
            type="number"
            data-testid="region-cost-by-tag-cost"
            aria-label={t("tools.cost")}
            min="1"
            step="0.5"
            bind:value={row.cost}
          />
          <button
            type="button"
            data-testid="region-cost-by-tag-remove"
            aria-label={t("tools.removeTagCost")}
            title={t("tools.removeTagCost")}
            onclick={() => controller.regionCostByTag.splice(i, 1)}
          >×</button>
        </div>
      {/each}
      <button type="button" data-testid="region-cost-by-tag-add" onclick={addRegionCostByTagRow}>{t("tools.addTagCost")}</button>
    {/if}
    {#if controller.regionBehavior === "ambient_light"}
      <Select
        testid="region-ambient-mode"
        label={t("tools.regionAmbientLight")}
        options={ambientLightModes.map((m) => ({ value: m, label: m === "darken" ? t("tools.ambientDarken") : m === "brighten" ? t("tools.ambientBrighten") : t("tools.ambientOverride") }))}
        value={controller.regionAmbientMode}
        onchange={(next) => (controller.regionAmbientMode = next as AmbientLightMode)}
      />
      <input type="number" data-testid="region-ambient-level" aria-label={t("tools.ambientLevel")} min="0" max={controller.regionAmbientMode === "override" ? 1 : undefined} step="0.05" bind:value={controller.regionAmbientLevel} />
    {/if}
    <label>
      <input type="checkbox" data-testid="region-occludes-sight" bind:checked={controller.regionOccludesSight} />
      {t("tools.regionOccludesSight")}
    </label>
    <label>
      <input type="checkbox" data-testid="region-occludes-light" bind:checked={controller.regionOccludesLight} />
      {t("tools.regionOccludesLight")}
    </label>
    <label>
      <input type="checkbox" data-testid="region-occludes-sound" bind:checked={controller.regionOccludesSound} />
      {t("tools.regionOccludesSound")}
    </label>
    <label>
      <input type="checkbox" data-testid="region-secret" bind:checked={controller.regionSecret} />
      {t("tools.secret")}
    </label>
    <button type="button" data-testid="region-part-add" onclick={toggleRegionCompound}>{t("tools.regionPartAdd")}</button>
    {#if controller.regionCompound || controller.regionParts.length > 0}
      <!-- The compound part-list gesture: each row is one staged drag (additive unless its
           hole checkbox is set); nothing exists as a document until commit folds the
           whole list into ONE compound region. -->
      {#each controller.regionParts as part, i (i)}
        <div class="trigger-row">
          <span data-testid="region-part-kind">{t(`tools.regionPartKind.${part.shape.kind}`)}</span>
          <label>
            <input type="checkbox" data-testid="region-part-hole" checked={part.hole} onchange={(e) => controller.setRegionPartHole(i, e.currentTarget.checked)} />
            {t("tools.regionPartHole")}
          </label>
          <button type="button" data-testid="region-part-remove" aria-label={t("tools.regionPartRemove")} title={t("tools.regionPartRemove")} onclick={() => controller.removeRegionPartAt(i)}>×</button>
        </div>
      {/each}
      <button
        type="button"
        data-testid="region-create-commit"
        disabled={controller.regionParts.length === 0}
        onclick={() => controller.commitRegionParts()}
      >{t("tools.regionCreateCommit")}</button>
    {/if}
    {#each controller.regionTriggers as trig, i (i)}
      <div class="trigger-row">
        <Select
          testid="region-trigger-on"
          label={t("tools.triggerOn")}
          options={triggerEvents.map((ev) => ({ value: ev, label: ev }))}
          value={trig.on}
          onchange={(next) => (trig.on = next as TriggerEvent)}
        />
        <Select
          testid="region-trigger-effect"
          label={t("tools.triggerEffect")}
          options={triggerEffectTypes.map((et) => ({ value: et, label: et }))}
          value={trig.effect.type === "portal_choice" ? "teleport" : trig.effect.type}
          onchange={(next) => setRegionTriggerEffectType(trig, next)}
        />
        {#if trig.effect.type === "condition_add" || trig.effect.type === "condition_remove"}
          <input data-testid="region-trigger-condition" aria-label={t("tools.triggerCondition")} bind:value={trig.effect.condition} />
        {:else if trig.effect.type === "resource_delta"}
          <input data-testid="region-trigger-resource" aria-label={t("tools.triggerResource")} bind:value={trig.effect.resource} />
          <input
            data-testid="region-trigger-amount"
            aria-label={t("tools.triggerAmount")}
            value={String(trig.effect.amount)}
            onchange={(e) => setRegionTriggerAmount(trig, e.currentTarget.value)}
          />
        {:else if trig.effect.type === "chat_notice"}
          <input data-testid="region-trigger-text" aria-label={t("tools.triggerText")} bind:value={trig.effect.text} />
          <Select
            testid="region-trigger-audience"
            label={t("tools.triggerAudience")}
            options={noticeAudiences.map((a) => ({ value: a, label: a }))}
            value={trig.effect.audience}
            onchange={(next) => {
              if (trig.effect.type === "chat_notice") trig.effect.audience = next as NoticeAudience;
            }}
          />
        {:else if trig.effect.type === "teleport" || trig.effect.type === "portal_choice"}
          <RegionTriggerTeleportEditor bind:effect={trig.effect} row={i} {controller} />
        {:else if trig.effect.type === "scrolling_text"}
          <input
            data-testid="region-trigger-scrolling-text"
            aria-label={t("tools.triggerScrollingText")}
            bind:value={trig.effect.text}
          />
          <span class="hint" data-testid="region-trigger-scrolling-text-hint">{t("tools.triggerScrollingTextHint", { max: MAX_OVERLAY_DISPLAY_CHARS })}</span>
        {/if}
        <button type="button" data-testid="region-trigger-remove" title={t("tools.removeTrigger")} onclick={() => controller.regionTriggers.splice(i, 1)}>×</button>
      </div>
    {/each}
    <button type="button" data-testid="region-trigger-add" onclick={addRegionTrigger}>{t("tools.addTrigger")}</button>
  </div>
  <DormantRegionList {controller} />
{:else if controller.active === "ping"}
  <p class="hint" data-testid="ping-hint">{t("tools.pingHint")}</p>
{:else}
  <p class="hint" data-testid="tool-options-empty">{t("tools.noOptions")}</p>
{/if}

<style lang="scss">
  .controls {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .controls :global(.sc-select),
  .controls input:where(:not([type="checkbox"], [type="radio"])) {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;

    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  @media (pointer: fine) {
    .controls :global(.sc-select),
    .controls input:where(:not([type="checkbox"], [type="radio"])) {
      min-height: 32px;
    }
  }
  /* Every button in the controls (add and remove rows included) meets the touch target floor;
   * the remove buttons carry a single glyph and would otherwise be narrow. */
  .controls button {
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    box-sizing: border-box;
  }
  /* Every grid edit button meets the touch target floor on every pointer; the step glyphs are
   * single characters and would otherwise be narrow. */
  .grid-controls button {
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    box-sizing: border-box;
    touch-action: manipulation;
    user-select: none;
  }
  .grid-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .grid-label {
    min-width: 4em;
    color: var(--text-muted);
  }
  .grid-pad,
  .grid-pair,
  .grid-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .hint {
    flex-basis: 100%;
    overflow-wrap: anywhere;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
  .trigger-row {
    display: flex;
    flex-wrap: wrap;
    flex-direction: row;
    gap: var(--gap-group);
    align-items: center;
  }
  /* Text and number fields share the row's width; a choice box keeps the fixed size the global
   * choice-box rule gives it, because a flex basis of zero would shrink it out of sight. */
  .trigger-row input:not([type="checkbox"], [type="radio"]) {
    min-width: 0;
    flex: 1;
  }
</style>
