<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, createArrowGroup, LightEmissionEditor, EmissionEditor, VisionAssignmentsEditor, MovementTagsEditor, Select, ContextMenu, backupMenuItems, deleteMenuItems, type ContextMenuItem, type ContextMenuRequest, longPressLabel } from "@shadowcat/ui-kit";
  import { actorDisplayName, ACTOR_DOC_TYPE, buildActorDoc, setNameHidden, resolveVisionModes, DEFAULT_LIGHT_EMISSION, buildUpdate, type ActorEngine, type TokenEngine, type LightEmission, type VisionAssignment, type VisionMode, type FacingVision, type WireDocument, type FactionRegistryEngine, type Faction, type TokenVisual, type ConditionRegistryEngine, type Condition, type WireSearchHit, type SubscriptionHandle, type AuraEmission, type SoundEmission, type VfxEmission, type BarAttribute, type BarDisplayMode } from "@shadowcat/core";
  import VisualKindEditor from "./VisualKindEditor.svelte";
  import ActorRow from "./ActorRow.svelte";
  import FacingVisionControl from "./FacingVisionControl.svelte";
  import BarsEditor from "./BarsEditor.svelte";
  import BarModeSelect from "./BarModeSelect.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  // Reactive read of the document store (same bridge as Surface): reading
  // `subscribe()` inside the derived registers a dependency so the list re-renders on create.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const actorDocs = $derived.by(() => {
    subscribe();
    return ctx.documents.query("actor");
  });

  // Live FTS search. Empty query renders the existing reactive full actor list;
  // a non-empty query drives a top-N subscription keyed on the query string, torn down/recreated
  // on every query change and on unmount (D-c: search is NOT reconnect-resilient, unlike scene
  // subscriptions — a reconnect mid-search leaves the last-known hits until the next keystroke).
  let query = $state("");
  let searchHits = $state<WireDocument[]>([]);
  $effect(() => {
    const q = query.trim();
    if (!q) { searchHits = []; return; }
    let handle: SubscriptionHandle | null = null;
    let cancelled = false;
    void ctx
      .searchDocuments(q, { limit: 20, docTypes: ["actor"] }, (hits: WireSearchHit[]) => {
        // INVARIANT: subscribeSearch's initial page resolves `onUpdate` SYNCHRONOUSLY, inside the
        // pending-resolve handler, BEFORE `resolve({unsubscribe})` runs — so it fires before the
        // `.then()` below (and thus before `cancelled`/`handle` teardown) ever executes. A stale
        // query's callback can therefore still fire after this effect has re-run for a newer query
        // and its own subscription is already active; guard `cancelled` here, not just in `.then()`.
        if (cancelled) return;
        // The server-side `docTypes: ["actor"]` filter is the ONE filter — no
        // client-side re-filter, which would be the forked-decision shape.
        searchHits = hits.map((h) => h.document);
      })
      .then((h) => { if (cancelled) h.unsubscribe(); else handle = h; })
      .catch(() => { /* no transport: leave last hits, re-subscribe on next keystroke */ });
    return () => { cancelled = true; handle?.unsubscribe(); };
  });
  // The viewer's own actors come first, then the rest by display name, so the order is the same
  // for the full list, a search and every device (store and search order are not stable).
  const visibleActors = $derived(
    [...(query.trim() ? searchHits : actorDocs)].sort(
      (x, y) =>
        Number(ownsActor(y)) - Number(ownsActor(x)) ||
        displayNameOf(x).localeCompare(displayNameOf(y)) ||
        x.id.localeCompare(y.id),
    ),
  );

  let name = $state("");
  let displayName = $state("");
  let instanceOnDrop = $state(true);
  let hideName = $state(false);
  let faction = $state<string | null>(null);
  let shape = $state<"square" | "circle">("square");
  /** The two footprint shapes, offered by the per-row and create-form shape selects. */
  const shapeOptions = $derived([
    { value: "square", label: t("actors.shapeSquare") },
    { value: "circle", label: t("actors.shapeCircle") },
  ]);
  let sizeW = $state(1);
  let sizeH = $state(1);
  /** The create form's pending vision-mode assignments (empty = the new actor has no senses).
   * Read via `$state.snapshot` at create time, same anti-Proxy rule as `pendingVisual`. */
  let pendingVision = $state<VisionAssignment[]>([]);
  /** The create form's pending facing-limited field of view (`null` = the new actor sees all
   * round). Read via `$state.snapshot` at create time, same anti-Proxy rule as `pendingVisual`. */
  let pendingFacing = $state<FacingVision | null>(null);
  /** The create form's pending carried light (`null` = the new actor emits nothing). Read via
   * `$state.snapshot` at create time, same anti-Proxy rule as `pendingVisual`. */
  let pendingLight = $state<LightEmission | null>(null);
  /** The create form's pending movement-type tags (empty = the new actor has none). Read via
   * `$state.snapshot` at create time, same anti-Proxy rule as `pendingVisual`. */
  let pendingMovement = $state<string[]>([]);
  /** The create form's pending attribute bars (empty = the new actor draws none). Read via
   * `$state.snapshot` at create time, same anti-Proxy rule as `pendingVisual`. */
  let pendingBars = $state<BarAttribute[]>([]);
  /** The create form's pending nameplate mode (`null` = the server default, hover). */
  let pendingNameplateMode = $state<BarDisplayMode | null>(null);

  // The visual-kind editor is a child component; it reports its current built visual (or null
  // when incomplete) via `onBuild`, and the host consumes it at create time + resets it after.
  let pendingVisual = $state<TokenVisual | null>(null);
  let visualEditor = $state<{
    /** Clears the child editor's own form state back to defaults; called after a successful
     * `create()` via `bind:this`. */
    reset: () => void;
  }>();

  // The emission editor is a controlled child component: this panel OWNS the three pending
  // emission values, fed by its `onAura`/`onSound`/`onVfx` callbacks, and consumes them at
  // create time (snapshotted like `pendingVisual` — see that field's read-site comment).
  let pendingAura = $state<AuraEmission | null>(null);
  let pendingSound = $state<SoundEmission | null>(null);
  let pendingVfx = $state<VfxEmission | null>(null);

  const conditionOptions = $derived.by((): [string, Condition][] => {
    subscribe();
    const reg = ctx.documents.query("condition-registry")[0]?.engine as ConditionRegistryEngine | undefined;
    return Object.entries(reg?.conditions ?? {});
  });

  /** The id of the first token on the viewed scene linked to each actor (`engine.actor_id`), keyed
   * by actor id; an actor with no token there has no entry. One token query per recompute, read by
   * every row's "locate on scene" action and its enablement. */
  const locatedTokenIds = $derived.by((): Map<string, string> => {
    subscribe();
    const located = new Map<string, string>();
    const sceneId = ctx.viewedSceneId;
    if (sceneId === null) return located;
    for (const tok of ctx.documents.query("token")) {
      const actorId = (tok.engine as TokenEngine | undefined)?.actor_id;
      if (tok.parent_id === sceneId && actorId && !located.has(actorId)) located.set(actorId, tok.id);
    }
    return located;
  });

  const factionOptions = $derived.by((): [string, Faction][] => {
    subscribe();
    const reg = ctx.documents.query("faction-registry")[0]?.engine as FactionRegistryEngine | undefined;
    return Object.entries(reg?.factions ?? {});
  });

  /** The resolved vision-mode registry entries the assignment editors' mode selects offer,
   * reactively re-read so a registry edit (game-settings panel) reaches the rows. */
  const visionModes = $derived.by((): VisionMode[] => {
    subscribe();
    return Object.values(resolveVisionModes(ctx.documents));
  });

  // Rows come from two sources — a store-resolved document and a search hit
  // (`WireSearchHit.document`, a full `WireDocument` clone) — and `permissions` is non-optional on
  // both. Structural guarantee at each end: server-side, ingress
  // (`validation::validate_property_overrides`) rejects any override pointer
  // `permission::redaction_target` cannot classify, which is everything outside the four content
  // bands (`/name`, `/engine`, `/system`, `/base`), so no stored override can ask egress to null or
  // strip the permissions envelope off a redacted copy; client-side, `SearchHitSchema` parses the
  // hit through `DocumentSchema`, whose `permissions` key is required. No hedge is warranted here.
  const isHidden = (a: WireDocument): boolean => a.permissions.property_overrides["/name"] === "owner_or_gm";

  /**
   * Toggles the `OwnerOrGm` visibility override on `/permissions/property_overrides["/name"]` —
   * the same redaction mechanism `setNameHidden` (`@shadowcat/core`) applies at create time,
   * applied here as a targeted property-override Update instead of a whole-doc rebuild. `old`
   * carries the full pre-image object, matching the server's field-level OCC check.
   * @param a The actor document to toggle name-hiding on.
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the per-row "hide name" button
   * declare const actorDoc: WireDocument;
   * toggleHidden(actorDoc);
   * ```
   */
  function toggleHidden(a: WireDocument): void {
    const cur = a.permissions.property_overrides;
    const next = { ...cur };
    if (next["/name"] === "owner_or_gm") delete next["/name"];
    else next["/name"] = "owner_or_gm";
    ctx.dispatchIntent([buildUpdate(a.id, [{ path: "/permissions/property_overrides", old: cur, value: next }])]);
  }

  /**
   * Creates a new actor from the form's current fields plus the visual editor's last built
   * `pendingVisual` — a no-op if either the name or the visual is missing, mirroring the submit
   * button's own `disabled` condition. Resets every form field on success, including the visual
   * editor via its exposed `reset()`.
   * @returns Nothing; dispatches a create intent and resets local form state as side effects.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the form's `onsubmit`
   * create();
   * ```
   */
  function create(): void {
    // `$state.snapshot` strips the deep-reactive Proxy wrapping that `pendingVisual` (itself a
    // `$state`) applies to any object/array assigned into it — an unwrapped reactive value
    // embedded in the document would later fail `structuredClone` (the instanced-token
    // deep-copy path in `buildTokenFromActor`), which cannot clone a Proxy. Safe on `null`:
    // Svelte returns non-object values from `$state.snapshot` unchanged.
    const visual = $state.snapshot(pendingVisual);
    if (!name || !visual) return;
    const engine: ActorEngine = {
      displayName: displayName || name,
      visual,
      size: { w: sizeW, h: sizeH },
      shape,
      faction,
      conditions: [],
      prototype: instanceOnDrop,
      vision: pendingVision.length > 0 ? $state.snapshot(pendingVision) : null,
      light: pendingLight ? $state.snapshot(pendingLight) : null,
      movement: $state.snapshot(pendingMovement),
      // Emissions are optional (null = none); snapshotted out of `$state` for the same
      // Proxy/structuredClone reason as `visual` above (emission payloads are flat, but the
      // `$state.snapshot` read-site convention stays uniform).
      aura: $state.snapshot(pendingAura),
      sound: $state.snapshot(pendingSound),
      vfx: $state.snapshot(pendingVfx),
      ...(pendingFacing ? { facing_vision: $state.snapshot(pendingFacing) } : {}),
      ...(pendingBars.length > 0 ? { bars: $state.snapshot(pendingBars) } : {}),
      ...(pendingNameplateMode ? { nameplate_mode: pendingNameplateMode } : {}),
    };
    const doc = buildActorDoc(ctx.world, name, engine);
    if (hideName) setNameHidden(doc, true);
    ctx.dispatchIntent([{ op: "create", doc }]);
    name = "";
    displayName = "";
    hideName = false;
    faction = null;
    shape = "square";
    sizeW = 1;
    sizeH = 1;
    pendingVision = [];
    pendingFacing = null;
    pendingLight = null;
    pendingMovement = [];
    pendingBars = [];
    pendingNameplateMode = null;
    pendingAura = null;
    pendingSound = null;
    pendingVfx = null;
    visualEditor?.reset();
  }

  /** The open row menu, or `null` when none is open. One menu serves every row. */
  let contextMenu = $state<ContextMenuRequest | null>(null);

  /** The name a row shows for `a`: its authored display name, else its envelope name.
   * @param a The actor to name.
   * @returns The display name.
   * @example
   * ```
   * // private helper; the sort key of the actor list
   * declare const a: WireDocument;
   * displayNameOf(a);
   * ```
   */
  function displayNameOf(a: WireDocument): string {
    return actorDisplayName({ name: a.name, displayName: (a.engine as ActorEngine | undefined)?.displayName });
  }

  /** Whether the viewer owns `a`: the actor's own `owner` is the viewer.
   * @param a The actor to test.
   * @returns `true` when the actor's `owner` is the viewer.
   * @example
   * ```
   * // private helper; gates the player-only Default menu item
   * declare const a: WireDocument;
   * ownsActor(a);
   * ```
   */
  function ownsActor(a: WireDocument): boolean {
    return a.owner === ctx.selfId;
  }

  /** The row menu's items for `a`: locate on scene, then (GM) hide name, then (a player who owns
   * the actor) the default-actor toggle, then Delete when permitted. Read when the gesture fires, so each reflects live state.
   * @param a The actor the menu is for.
   * @returns The items in display order.
   * @example
   * ```
   * // private helper; passed to each row as its menu source
   * declare const a: WireDocument;
   * menuItems(a);
   * ```
   */
  function menuItems(a: WireDocument): ContextMenuItem[] {
    const locatedId = locatedTokenIds.get(a.id) ?? null;
    const items: ContextMenuItem[] = [
      {
        id: "locate",
        labelKey: "actors.locateOnScene",
        icon: "locate",
        disabled: locatedId === null,
        action: () => locatedId !== null && ctx.scene.panToToken(locatedId, { flash: true }),
      },
    ];
    if (ctx.role === "gm") {
      items.push({ id: "hide-name", labelKey: "actors.hideName", checked: isHidden(a), action: () => toggleHidden(a) });
    } else if (ownsActor(a)) {
      const isDefault = ctx.defaultActor.get() === a.id;
      items.push({ id: "default", labelKey: "actors.defaultActor", checked: isDefault, action: () => ctx.defaultActor.set(isDefault ? null : a.id) });
    }
    items.push(...backupMenuItems(ctx, a), ...deleteMenuItems(ctx, a));
    return items;
  }

  /** The row list element, for the arrow-key group. */
  let listEl = $state<HTMLElement | null>(null);
  // The row list is one Tab stop: arrow keys move between the rows' name buttons.
  $effect(() => {
    const list = listEl;
    if (list === null) return;
    return createArrowGroup({ getItems: () => [...list.querySelectorAll<HTMLElement>(".actor-row .name")], orientation: "vertical" }).attach(list);
  });
</script>
<section class="actors" data-tour="actors.panel">
  <h2 class="panel-title">{t("actors.title")}</h2>
  <input
    class="actor-search"
    data-tour="actors.search"
    type="search"
    placeholder={t("actors.search")}
    aria-label={t("actors.search")}
    bind:value={query}
  />
  <ul class="list" data-tour="actors.list" bind:this={listEl}>
    {#each visibleActors as a (a.id)}
      <li>
        <ActorRow
          actor={a}
          owned={ownsActor(a)}
          onOpen={(id) => ctx.openDocument({ docId: id })}
          getMenuItems={() => menuItems(a)}
          onMenu={(request) => (contextMenu = request)}
        />
      </li>
    {/each}
  </ul>
  <label class="keep" title={t("actors.keepAfterPlaceHint")} use:longPressLabel={{ label: t("actors.keepAfterPlaceHint") }}>
    <input
      type="checkbox"
      checked={ctx.actorSelection.keepAfterPlace}
      onchange={(e) => ctx.actorSelection.setKeepAfterPlace(e.currentTarget.checked)}
    />
    {t("actors.keepAfterPlace")}
  </label>
  {#if ctx.canCreate(ACTOR_DOC_TYPE)}
  <form onsubmit={(e) => { e.preventDefault(); create(); }}>
    <input placeholder={t("actors.name")} aria-label={t("actors.name")} bind:value={name} />
    <input placeholder={t("actors.displayName")} aria-label={t("actors.displayName")} title={t("actors.displayNameHint")} use:longPressLabel={{ label: t("actors.displayNameHint") }} bind:value={displayName} />
    <label title={t("actors.instanceOnDropHint")} use:longPressLabel={{ label: t("actors.instanceOnDropHint") }}><input type="checkbox" bind:checked={instanceOnDrop} /> {t("actors.instanceOnDrop")}</label>
    <label title={t("actors.hideNameHint")} use:longPressLabel={{ label: t("actors.hideNameHint") }}><input type="checkbox" bind:checked={hideName} /> {t("actors.hideName")}</label>
    <div class="field">{t("actors.faction")}
      <Select
        label={t("actors.faction")}
        options={[{ value: "", label: "—" }, ...factionOptions.map(([id, f]) => ({ value: id, label: f.name }))]}
        value={faction ?? ""}
        onchange={(next) => (faction = next || null)}
      />
    </div>
    <div class="field">{t("actors.shape")}
      <Select label={t("actors.shape")} options={shapeOptions} value={shape} onchange={(next) => (shape = next as typeof shape)} />
    </div>
    <label>{t("actors.size")}
      <input type="number" min="0.5" step="0.5" aria-label={t("actors.width")} bind:value={sizeW} />
      <input type="number" min="0.5" step="0.5" aria-label={t("actors.height")} bind:value={sizeH} />
    </label>
    <div class="vision-edit">
      <span>{t("actors.visionModes")}</span>
      <VisionAssignmentsEditor target="" value={pendingVision} modes={visionModes} onCommit={(_, change) => (pendingVision = change(pendingVision))} />
    </div>
    <div class="facing-edit">
      <span>{t("actors.facingVision")}</span>
      <FacingVisionControl target="" value={pendingFacing} onCommit={(_, change) => (pendingFacing = change(pendingFacing))} />
    </div>
    <div class="movement-edit">
      <span>{t("actors.movementTags")}</span>
      <MovementTagsEditor value={pendingMovement} onCommit={(next) => (pendingMovement = next)} />
    </div>
    <div class="bars-edit">
      <span>{t("actors.bars")}</span>
      <div class="field">{t("actors.nameplateMode")}
        <BarModeSelect
          value={pendingNameplateMode ?? "hover"} label={t("actors.nameplateMode")} testId="create-nameplate-mode"
          onChange={(mode) => (pendingNameplateMode = mode)}
        />
      </div>
      <BarsEditor bars={pendingBars} onCommit={(next) => (pendingBars = next)} />
    </div>
    {#if ctx.role === "gm"}
      <label>
        <input
          type="checkbox"
          aria-label={t("actors.carriedLight")}
          checked={pendingLight !== null}
          onchange={(e) => (pendingLight = e.currentTarget.checked ? { ...DEFAULT_LIGHT_EMISSION } : null)}
        />
        {t("actors.carriedLight")}
      </label>
      {#if pendingLight}
        <LightEmissionEditor target="new" value={pendingLight} carriedByToken onCommit={(_, change) => (pendingLight = pendingLight && change(pendingLight))} />
      {/if}
    {/if}
    <VisualKindEditor bind:this={visualEditor} conditionOptions={conditionOptions} onBuild={(v) => (pendingVisual = v)} />
    <EmissionEditor
      target="new"
      aura={pendingAura}
      sound={pendingSound}
      vfx={pendingVfx}
      onAura={(_, change) => (pendingAura = change(pendingAura))}
      onSound={(_, change) => (pendingSound = change(pendingSound))}
      onVfx={(_, change) => (pendingVfx = change(pendingVfx))}
    />
    <button type="submit" class="btn-primary" disabled={!name || !pendingVisual}>{t("actors.create")}</button>
  </form>
  {/if}
</section>
{#if contextMenu}
  <ContextMenu items={contextMenu.items} x={contextMenu.x} y={contextMenu.y} onClose={() => (contextMenu = null)} />
{/if}

<style lang="scss">
  .actors {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .actor-search {
    min-height: 44px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .vision-edit,
  .facing-edit {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .bars-edit,
  .movement-edit {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  input:where(:not([type="checkbox"], [type="radio"])),
  label,
  .field,
  button[type="submit"] {
    min-height: 32px;
  }
  // A scoped min-height outranks the global coarse-pointer rule, so touch re-states the target size here.
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    label,
    .field {
      min-height: var(--input-height-coarse);
    }
  }
</style>
