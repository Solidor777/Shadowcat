<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, LightEmissionEditor, Select, escapeCoordinator, ESCAPE_PRIORITY, disabledReason, saveOnLeave } from "@shadowcat/ui-kit";
  import { actorDisplayName, resolveTokenActor, templateToRegionShape, buildUpdate, deepEqual, type WireDocument, type LightEngine, type LightEmission, type WallEngine, type WallProximity, type WallSense, type RegionEngine, type RegionAnchor, type DrawingEngine, type TemplateEngine, type ElevationBand } from "@shadowcat/core";
  import { wallBlocksSound } from "./wall-flags";
  import { MAX_PROXIMITY_CELLS, isValidProximityWithin } from "./server-bounds";
  import { parseElevation } from "./parseElevation";
  import { toolControllerHost } from "./toolControllerHost.svelte";

  /** The props of the scene-entity editor section. */
  interface Props {
    /** The document id of the selected wall, light, region, drawing or template. */
    id: string;
  }
  const { id }: Props = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  // The inspector renders this section only while the rail's controller holds the selection.
  const controller = toolControllerHost.require();
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  // The open editor's target document, resolved live from the shared editing selection
  // (reactive: re-reads on every store commit, so the inputs reflect the server's state).
  const editingDoc = $derived.by((): WireDocument | null => {
    subscribe();
    const sel = controller.editingEntity;
    if (!sel || sel.id !== id) return null;
    const doc = ctx.documents.get(id);
    // A deleted/elsewhere-moved doc drops the selection rather than editing a ghost.
    if (!doc || doc.doc_type !== sel.kind) return null;
    return doc;
  });
  // Keep the controller's selection honest when the target disappears.
  $effect(() => {
    if (controller.editingEntity?.id === id && !editingDoc) controller.editingEntity = null;
  });

  /** Dispatch one field-level update against the entity open in the editor. `old` MUST be the
   * RAW stored value at `path` (the server's field-level optimistic-concurrency check compares
   * against it) — never a resolved/defaulted value. The standing raw-`old` convention.
   * @param path The engine-band JSON pointer being written.
   * @param oldRaw The raw stored value currently at `path` (`null` when absent).
   * @param value The new value to write.
   * @example
   * ```
   * editSelected("/engine/emission/enabled", true, false);
   * ```
   */
  function editSelected(path: string, oldRaw: unknown, value: unknown): void {
    const doc = editingDoc;
    if (!doc) return;
    ctx.dispatchIntent([buildUpdate(doc.id, [{ path, old: oldRaw, value }])]);
  }

  /** Delete the document open in the editor (full pre-image op) and clear the selection.
   * @example
   * ```
   * deleteSelected();
   * ```
   */
  function deleteSelected(): void {
    const doc = editingDoc;
    if (!doc) return;
    ctx.dispatchIntent([{ op: "delete", doc }]);
    controller.editingEntity = null;
  }

  /** Apply an edit of a light's emission to the light it was made for. The light is read from
   * the store, because a typed field is saved when it is left and another entity may be open by
   * then. The whole `/engine/emission` payload is written; nothing when the light is gone or the
   * edit changes nothing.
   * @param target The light document id.
   * @param change Maps the stored emission to the new one.
   * @example
   * ```
   * changeLight("light-1", (now) => ({ ...now, intensity: 0.5 }));
   * ```
   */
  function changeLight(target: string, change: (now: LightEmission) => LightEmission): void {
    const doc = ctx.documents.get(target);
    if (!doc) return;
    const old = (doc.engine as LightEngine).emission;
    const next = change(old);
    if (deepEqual(next, old)) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path: "/engine/emission", old, value: next }])]);
  }

  /** Write a light's `/engine/elevation`. Ground (`0`/empty) normalizes to `null` (canonical
   * absent, matching `elevation_or_ground`'s None = 0 read); `old` is the raw stored value.
   * @param target The light document id.
   * @param raw The elevation input's raw string value.
   * @example
   * ```
   * editLightElevation("light-1", "10"); // 10 units above the ground plane
   * ```
   */
  function editLightElevation(target: string, raw: string): void {
    const doc = ctx.documents.get(target);
    if (!doc) return;
    const parsed = parseElevation(raw);
    if (parsed === undefined) return;
    const next = parsed === 0 ? null : parsed;
    const old = (doc.engine as LightEngine).elevation ?? null;
    if (next === old) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path: "/engine/elevation", old, value: next }])]);
  }

  /** One entry of the "Follows token" picker. */
  interface RegionCarrierOption {
    /** The token document id the option selects. */
    id: string;
    /** The option's visible text. */
    label: string;
  }

  /** The tokens on the edited region's own scene, as `{ id, label }` options for the "Follows
   * token" picker (a carrier must be a token on the region's scene). The label is the
   * redaction-safe display name (`actorDisplayName`), falling back to a short id.
   * @param region The region document open in the editor.
   * @returns The scene's tokens, in document order.
   * @example
   * ```
   * declare const region: WireDocument;
   * regionCarrierOptions(region); // [{ id: "t1", label: "Goblin" }]
   * ```
   */
  function regionCarrierOptions(region: WireDocument): RegionCarrierOption[] {
    return ctx.documents
      .query("token")
      .filter((tok) => tok.parent_id === region.parent_id)
      .map((tok) => ({ id: tok.id, label: actorDisplayName(resolveTokenActor(tok, ctx.documents) ?? {}, tok.id.slice(0, 8)) }));
  }

  /** Apply a "Follows token" edit to the open region: the carrier picker (`tokenId` set; an empty
   * string detaches) or one of the two flag checkboxes (`patch`). The flags are kept when the
   * carrier changes. The shape conversion lives in `ToolController.setRegionAnchor`.
   * @param eng The edited region's engine body (the current anchor is the base of the change).
   * @param tokenId The picked carrier id, `""` to detach, or `undefined` to keep the current one.
   * @param patch Flag changes to merge into the anchor.
   * @example
   * ```
   * declare const eng: RegionEngine;
   * editRegionAnchor(eng, "t1", {}); // attach to token t1
   * ```
   */
  function editRegionAnchor(eng: RegionEngine, tokenId: string | undefined, patch: Partial<RegionAnchor>): void {
    const doc = editingDoc;
    if (!doc) return;
    if (tokenId === "") {
      controller.setRegionAnchor(doc.id, null);
      return;
    }
    const token = tokenId ?? eng.anchor?.token;
    if (!token) return;
    controller.setRegionAnchor(doc.id, { include_carrier: false, follow_rotation: false, ...eng.anchor, ...patch, token });
  }

  /** The senses a region can occlude, in editor order; each is a `RegionOcclusion` key. */
  const OCCLUDE_SENSES = ["sight", "light", "sound"] as const;
  /** The translation key labelling each occlusion checkbox. */
  const OCCLUDE_LABEL = {
    sight: "tools.regionOccludesSight",
    light: "tools.regionOccludesLight",
    sound: "tools.regionOccludesSound",
  } as const;

  /** Write one sense flag of the edited region's `/engine/occludes` block, keeping the other
   * flags. Clearing the last ticked flag writes `null` (an all-false block is rejected by
   * `RegionEngine::validate`, so "blocks nothing" is stored as absent).
   * @param eng The edited region's engine body (the raw stored `occludes` is the write's `old`).
   * @param sense Which sense the checkbox toggles.
   * @param checked The checkbox's new state.
   * @example
   * ```
   * declare const eng: RegionEngine;
   * editRegionOcclusion(eng, "sight", true); // fog bank
   * ```
   */
  function editRegionOcclusion(eng: RegionEngine, sense: (typeof OCCLUDE_SENSES)[number], checked: boolean): void {
    const old = eng.occludes ?? null;
    const flags = { sight: false, light: false, sound: false, ...old, [sense]: checked };
    const next = flags.sight || flags.light || flags.sound ? flags : null;
    editSelected("/engine/occludes", old, next);
  }

  /** Write one end of an edited entity's `/engine/elevation` band, preserving the other end —
   * the shared body behind `editEntityElevation`, the one band editor every band-shaped kind
   * (wall, region, drawing, template) uses: they all carry the identical `Option<ElevationBand>`
   * shape. An emptied end is unbounded (`null`); when BOTH ends are unbounded the whole field
   * resolves to `null` (canonical "every elevation" — an absent band, matching
   * `band_contains`/`wall_occludes`).
   * @param old The raw stored band object (or `null`).
   * @param end Which band end this edit changes; the other end is carried forward unchanged.
   * @param raw The input's raw string value.
   * @returns The next band value, or `undefined` when `raw` doesn't parse (no write).
   * @example
   * ```
   * editElevationBand(null, "bottom", "2"); // { bottom: 2, top: null }
   * ```
   */
  function editElevationBand(
    old: ElevationBand | null,
    end: "bottom" | "top",
    raw: string,
  ): ElevationBand | null | undefined {
    const parsed = parseElevation(raw);
    if (parsed === undefined) return undefined;
    const bottom = end === "bottom" ? parsed : (old?.bottom ?? null);
    const top = end === "top" ? parsed : (old?.top ?? null);
    return bottom === null && top === null ? null : { bottom, top };
  }

  /** Write one end of the edited entity's `/engine/elevation` band, preserving the other end.
   * `old` is the raw stored band object (or `null`). One shared body for every band-shaped kind
   * (wall/region/drawing/template) — they all carry the identical `elevation: ElevationBand |
   * null` engine field, so a per-kind cast would only fork this decision, never change it.
   * @param target The entity's document id.
   * @param end Which band end this edit changes; the other end is carried forward unchanged.
   * @param raw The input's raw string value.
   * @example
   * ```
   * editEntityElevation("wall-1", "bottom", "2"); // band starts at elevation 2, top unchanged
   * ```
   */
  function editEntityElevation(target: string, end: "bottom" | "top", raw: string): void {
    const doc = ctx.documents.get(target);
    if (!doc) return;
    const eng = doc.engine as {
      /** The raw stored elevation band; absent/`null` means "every elevation". */
      elevation?: ElevationBand | null;
    };
    const old = eng.elevation ?? null;
    const next = editElevationBand(old, end, raw);
    if (next === undefined || deepEqual(next, old)) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path: "/engine/elevation", old, value: next }])]);
  }

  /** The senses a wall's proximity tier can open, in the order the editor lists them. */
  const PROXIMITY_SENSES: readonly WallSense[] = ["sight", "light", "sound"];

  /** Write the edited wall's whole `/engine/proximity` value; `old` is the raw stored value
   * (`null` when the wall has no tier). The server validates the tier as one unit, so every edit
   * replaces the object.
   * @param next The tier to store, or `null` to remove it.
   * @example
   * ```
   * editProximity({ within: 2, senses: ["sight"], soundGain: null });
   * ```
   */
  function editProximity(next: WallProximity | null): void {
    const doc = editingDoc;
    if (!doc) return;
    editSelected("/engine/proximity", (doc.engine as WallEngine).proximity ?? null, next);
  }

  /** Write a wall's proximity distance from the input's raw string. A value that is not a finite
   * number in `(0, MAX_PROXIMITY_CELLS]` is not written (the server rejects the whole update for
   * one): the input shows the stored distance again and a warning says why.
   * @param target The wall's document id.
   * @param raw The distance input's text.
   * @returns `false` when the value is refused.
   * @example
   * ```
   * editProximityWithin("wall-1", "2");
   * ```
   */
  function editProximityWithin(target: string, raw: string): false | void {
    const tier = (ctx.documents.get(target)?.engine as WallEngine | undefined)?.proximity;
    if (!tier) return;
    const within = Number(raw);
    if (raw.trim() === "" || !isValidProximityWithin(within)) {
      ctx.notify(t("tools.wallProximityOutOfRange", { max: MAX_PROXIMITY_CELLS }), "warning");
      return false;
    }
    if (within === tier.within) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path: "/engine/proximity", old: tier, value: { ...tier, within } }])]);
  }

  /** Add or remove one sense from the stored tier. Removing `sound` also clears the gain, which
   * the server accepts only alongside the sound sense.
   * @param tier The wall's stored tier.
   * @param sense The sense whose checkbox changed.
   * @param on Whether the sense is now checked.
   * @example
   * ```
   * editProximitySense({ within: 1, senses: ["sight"], soundGain: null }, "light", true);
   * ```
   */
  function editProximitySense(tier: WallProximity, sense: WallSense, on: boolean): void {
    const senses = PROXIMITY_SENSES.filter((s) => (s === sense ? on : tier.senses.includes(s)));
    editProximity({ ...tier, senses, soundGain: senses.includes("sound") ? (tier.soundGain ?? null) : null });
  }

  /** Whether an Escape keystroke is aimed at the canvas selection. Only a canvas-context Escape
   * backs out of the editor: a keydown originating inside a dialog (a floating panel closing on
   * the same keystroke) or a focused form control belongs to that surface.
   * @param event The Escape keydown event.
   * @returns True when the event's origin is neither inside a dialog nor a form control.
   * @example
   * ```
   * isCanvasEscape(new KeyboardEvent("keydown", { key: "Escape" })); // true
   * ```
   */
  function isCanvasEscape(event: KeyboardEvent): boolean {
    const origin = event.target;
    return !(
      origin instanceof Element &&
      (origin.closest('[role="dialog"]') !== null ||
        origin instanceof HTMLInputElement ||
        origin instanceof HTMLSelectElement ||
        origin instanceof HTMLTextAreaElement)
    );
  }

  // Escape backs out of any open scene-entity editor (clears the editing selection) through the
  // shared coordinator, registered only while an editor is open. Tool deactivation itself stays
  // with the rail's re-select-clears rule (`controller.toggle`).
  $effect(() => {
    if (!controller.editingEntity) return;
    return escapeCoordinator.register(
      ESCAPE_PRIORITY.TOOL,
      () => {
        controller.editingEntity = null;
      },
      isCanvasEscape,
    );
  });

</script>

<!-- Every entity editor below keys off the shared editing selection, not the active tool:
     both the select tool and the light tool can open one. The light editor reuses
     `LightEmissionEditor` (the same field set every emission surface edits) and commits the
     WHOLE `/engine/emission` payload with the raw stored emission as `old` — the same
     whole-payload convention the actor/sheet/token surfaces use. The wall/region/drawing/
     template editors share `editElevationBand` for their `/engine/elevation` band inputs. -->
{#if editingDoc && controller.editingEntity?.kind === "light"}
  {@const eng = editingDoc.engine as LightEngine}
  <div class="controls" data-testid="light-editor">
    <LightEmissionEditor target={editingDoc.id} value={eng.emission} onCommit={changeLight} />
    <!-- The light's own elevation (absent = ground): a raised light shines over any wall
         whose band ends below it (`wall_occludes`'s source-elevation band test). -->
    <label>
      {t("tools.lightElevation")}
      <input
        type="number"
        step="1"
        data-testid="light-elevation"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation ?? 0), save: editLightElevation }}
      />
    </label>
    <button type="button" class="tool btn-danger" data-testid="light-delete" onclick={deleteSelected}>{t("tools.delete")}</button>
  </div>
{:else if editingDoc && controller.editingEntity?.kind === "wall"}
  <!-- `?? null` on each flag read: `WallEngine`'s flags are optional on the wire, so an
       absent key reads `undefined` at runtime — and `undefined` is dropped by JSON
       serialization, which would corrupt the OCC pre-image (the raw-`old` convention). -->
  {@const eng = editingDoc.engine as WallEngine}
  <div class="controls" data-testid="wall-editor">
    <label>
      <input
        type="checkbox"
        data-testid="wall-blocks-sight"
        checked={eng.blocksSight}
        onchange={(e) => editSelected("/engine/blocksSight", eng.blocksSight ?? null, e.currentTarget.checked)}
      />
      {t("tools.blocksSight")}
    </label>
    <label>
      <input
        type="checkbox"
        data-testid="wall-blocks-move"
        checked={eng.blocksMove}
        onchange={(e) => editSelected("/engine/blocksMove", eng.blocksMove ?? null, e.currentTarget.checked)}
      />
      {t("tools.blocksMove")}
    </label>
    <label>
      <input
        type="checkbox"
        data-testid="wall-blocks-light"
        checked={eng.blocksLight}
        onchange={(e) => editSelected("/engine/blocksLight", eng.blocksLight ?? null, e.currentTarget.checked)}
      />
      {t("tools.blocksLight")}
    </label>
    <!-- `blocksSound` absent = inherits the wall's door-resolved blocksSight server-side
         (`WallEngine::effective_flags`); the checkbox authors an explicit override only. -->
    <label>
      <input
        type="checkbox"
        data-testid="wall-blocks-sound"
        checked={wallBlocksSound(eng)}
        onchange={(e) => editSelected("/engine/blocksSound", eng.blocksSound ?? null, e.currentTarget.checked)}
      />
      {t("tools.blocksSound")}
    </label>
    <!-- One-way walls: `direction` carries the sign naming the SOLID side of the segment
         (`WallDirection.blockingSide`, ±1 — the cross-product convention is documented on
         that type). The checkbox writes `{ blockingSide: 1 }` / removes the field; the flip
         button negates the stored sign. Sight and movement only — light/sound stay
         symmetric. -->
    <label>
      <input
        type="checkbox"
        data-testid="wall-one-way"
        checked={eng.direction != null}
        onchange={(e) =>
          editSelected("/engine/direction", eng.direction ?? null, e.currentTarget.checked ? { blockingSide: 1 } : null)}
      />
      {t("tools.wallOneWay")}
    </label>
    {#if eng.direction}
      <button
        type="button"
        class="tool"
        data-testid="wall-flip-side"
        onclick={() =>
          editSelected("/engine/direction", eng.direction ?? null, { blockingSide: -(eng.direction?.blockingSide ?? 1) })}
      >
        {t("tools.wallFlipSide")}
      </button>
    {/if}
    <!-- `sightTier: "limited"`: a sight ray may cross this one wall and stops at the next
         crossing ("see through one such wall, not two"). Sight only. -->
    <label>
      <input
        type="checkbox"
        data-testid="wall-limited"
        checked={eng.sightTier === "limited"}
        onchange={(e) =>
          editSelected("/engine/sightTier", eng.sightTier ?? null, e.currentTarget.checked ? "limited" : null)}
      />
      {t("tools.wallLimited")}
    </label>
    <!-- `proximity`: the wall is absent for a sight ray, light or sound whose origin lies
         within `within` cells of it. The last remaining sense cannot be unchecked (a tier
         names at least one sense); the toggle removes the tier. The gain slider exists only
         with the sound sense (`soundGain` is rejected without it). -->
    <label>
      <input
        type="checkbox"
        data-testid="wall-proximity"
        checked={eng.proximity != null}
        onchange={(e) =>
          editProximity(e.currentTarget.checked ? { within: 1, senses: ["sight"], soundGain: null } : null)}
      />
      {t("tools.wallProximity")}
    </label>
    {#if eng.proximity}
      {@const tier = eng.proximity}
      <label>
        {t("tools.wallProximityWithin")}
        <input
          type="number"
          min="0"
          max={MAX_PROXIMITY_CELLS}
          step="0.5"
          data-testid="wall-proximity-within"
          use:saveOnLeave={{ target: editingDoc.id, value: String(tier.within), save: editProximityWithin }}
        />
      </label>
      {#each PROXIMITY_SENSES as sense (sense)}
        <label>
          <input
            type="checkbox"
            data-testid={`wall-proximity-${sense}`}
            checked={tier.senses.includes(sense)}
            disabled={tier.senses.length === 1 && tier.senses.includes(sense)}
            onchange={(e) => editProximitySense(tier, sense, e.currentTarget.checked)}
          />
          {t(`tools.wallProximity.${sense}`)}
        </label>
      {/each}
      {#if tier.senses.includes("sound")}
        <label>
          {t("tools.wallProximityGain")}
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            data-testid="wall-proximity-gain"
            value={tier.soundGain ?? 1}
            onchange={(e) => editProximity({ ...tier, soundGain: Number(e.currentTarget.value) })}
          />
          <output data-testid="wall-proximity-gain-value">{Math.round((tier.soundGain ?? 1) * 100)}%</output>
        </label>
      {/if}
    {/if}
    <!-- The door state: `none` (an ordinary wall — writes `null`, removing the door) or
         `closed`/`open`/`locked`. This select is the GM's authoring surface (and the ONLY
         way onto or off `locked`); the player-facing flip is the select tool's
         click-to-toggle (`toggleDoorAt`), which never routes through this editor. -->
    <div>
      {t("tools.doorToggle")}
      <Select
        testid="wall-door"
        label={t("tools.doorToggle")}
        options={[
          { value: "none", label: "—" },
          { value: "closed", label: t("tools.doorState.closed") },
          { value: "open", label: t("tools.doorState.open") },
          { value: "locked", label: t("tools.doorState.locked") },
        ]}
        value={eng.door ?? "none"}
        onchange={(next) => editSelected("/engine/door", eng.door ?? null, next === "none" ? null : next)}
      />
    </div>
    <!-- The elevation band the wall's sight/light occlusion applies to; both ends empty =
         unbounded (stored as an absent band, which occludes every elevation). -->
    <label>
      {t("tools.wallElevationBottom")}
      <input
        type="number"
        step="1"
        data-testid="wall-elevation-bottom"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.bottom ?? ""), save: (doc, typed) => editEntityElevation(doc, "bottom", typed) }}
      />
    </label>
    <label>
      {t("tools.wallElevationTop")}
      <input
        type="number"
        step="1"
        data-testid="wall-elevation-top"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.top ?? ""), save: (doc, typed) => editEntityElevation(doc, "top", typed) }}
      />
    </label>
    <button type="button" class="tool btn-danger" data-testid="wall-delete" onclick={deleteSelected}>{t("tools.delete")}</button>
  </div>
{:else if editingDoc && controller.editingEntity?.kind === "region"}
  <!-- The elevation band a region's geometry occupies; both ends empty = unbounded
       (stored as an absent band, occupying every level — `band_contains`). -->
  {@const eng = editingDoc.engine as RegionEngine}
  <div class="controls" data-testid="region-editor">
    <label>
      {t("tools.regionElevationBottom")}
      <input
        type="number"
        step="1"
        data-testid="region-elevation-bottom"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.bottom ?? ""), save: (doc, typed) => editEntityElevation(doc, "bottom", typed) }}
      />
    </label>
    <label>
      {t("tools.regionElevationTop")}
      <input
        type="number"
        step="1"
        data-testid="region-elevation-top"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.top ?? ""), save: (doc, typed) => editEntityElevation(doc, "top", typed) }}
      />
    </label>
    {#each OCCLUDE_SENSES as sense (sense)}
      <label>
        <input
          type="checkbox"
          data-testid={`region-editor-occludes-${sense}`}
          checked={eng.occludes?.[sense] ?? false}
          onchange={(e) => editRegionOcclusion(eng, sense, e.currentTarget.checked)}
        />
        {t(OCCLUDE_LABEL[sense])}
      </label>
    {/each}
    <!-- Attach the region to a token on this scene. Picking a token or ticking a flag
         re-expresses the stored shape so the region does not move on the canvas. A list
         (not a pointer gesture) so it works on touch. -->
    <div>
      {t("tools.regionFollowToken")}
      <Select
        testid="region-follow-token"
        label={t("tools.regionFollowToken")}
        options={[
          { value: "", label: t("tools.regionFollowNone") },
          ...regionCarrierOptions(editingDoc).map((opt) => ({ value: opt.id, label: opt.label })),
        ]}
        value={eng.anchor?.token ?? ""}
        onchange={(next) => editRegionAnchor(eng, next, {})}
      />
    </div>
    {#if eng.anchor}
      <label>
        <input
          type="checkbox"
          data-testid="region-follow-include-carrier"
          checked={eng.anchor.include_carrier}
          onchange={(e) => editRegionAnchor(eng, undefined, { include_carrier: e.currentTarget.checked })}
        />
        {t("tools.regionFollowIncludeCarrier")}
      </label>
      <label>
        <input
          type="checkbox"
          data-testid="region-follow-rotation"
          checked={eng.anchor.follow_rotation}
          onchange={(e) => editRegionAnchor(eng, undefined, { follow_rotation: e.currentTarget.checked })}
        />
        {t("tools.regionFollowRotation")}
      </label>
    {/if}
    <button type="button" class="tool btn-danger" data-testid="region-delete" onclick={deleteSelected}>{t("tools.delete")}</button>
  </div>
{:else if editingDoc && controller.editingEntity?.kind === "drawing"}
  <!-- The elevation band a drawing's geometry occupies; both ends empty = unbounded. -->
  {@const eng = editingDoc.engine as DrawingEngine}
  <div class="controls" data-testid="drawing-editor">
    <label>
      {t("tools.drawingElevationBottom")}
      <input
        type="number"
        step="1"
        data-testid="drawing-elevation-bottom"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.bottom ?? ""), save: (doc, typed) => editEntityElevation(doc, "bottom", typed) }}
      />
    </label>
    <label>
      {t("tools.drawingElevationTop")}
      <input
        type="number"
        step="1"
        data-testid="drawing-elevation-top"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.top ?? ""), save: (doc, typed) => editEntityElevation(doc, "top", typed) }}
      />
    </label>
    <button type="button" class="tool btn-danger" data-testid="drawing-delete" onclick={deleteSelected}>{t("tools.delete")}</button>
  </div>
{:else if editingDoc && controller.editingEntity?.kind === "template"}
  <!-- The elevation band a template's geometry occupies; both ends empty = unbounded. -->
  {@const eng = editingDoc.engine as TemplateEngine}
  <div class="controls" data-testid="template-editor">
    <label>
      {t("tools.templateElevationBottom")}
      <input
        type="number"
        step="1"
        data-testid="template-elevation-bottom"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.bottom ?? ""), save: (doc, typed) => editEntityElevation(doc, "bottom", typed) }}
      />
    </label>
    <label>
      {t("tools.templateElevationTop")}
      <input
        type="number"
        step="1"
        data-testid="template-elevation-top"
        use:saveOnLeave={{ target: editingDoc.id, value: String(eng.elevation?.top ?? ""), save: (doc, typed) => editEntityElevation(doc, "top", typed) }}
      />
    </label>
    <!-- Conversion needs both create (region) and delete (template) rights; a shape with no
         region equivalent shows its reason as text, since a tooltip is unreachable on touch. -->
    {#if ctx.canCreate("region") && ctx.canDelete(editingDoc)}
      {@const conversion = templateToRegionShape(eng.shape)}
      <button
        type="button"
        class="tool"
        data-testid="template-make-region"
        use:disabledReason={{ disabled: !conversion.ok, reason: conversion.ok ? "" : t(conversion.reason === "zero_width_line" ? "tools.templateMakeRegionZeroWidth" : "tools.templateMakeRegionUnknownShape") }}
        onclick={() => {
          if (conversion.ok) controller.convertTemplateToRegion(editingDoc);
        }}
      >{t("tools.templateMakeRegion")}</button>
      {#if !conversion.ok}
        <span data-testid="template-make-region-reason">{t(conversion.reason === "zero_width_line" ? "tools.templateMakeRegionZeroWidth" : "tools.templateMakeRegionUnknownShape")}</span>
      {/if}
    {/if}
    <button type="button" class="tool btn-danger" data-testid="template-delete" onclick={deleteSelected}>{t("tools.delete")}</button>
  </div>
{/if}

<style lang="scss">
  .tool {
    /* Touch target floor (WCAG 2.5.5 / iOS HIG). */
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    max-width: 100%;
    box-sizing: border-box;
    padding: var(--space-1);
    border-radius: var(--radius-1);
  }
  .tool:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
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
</style>
