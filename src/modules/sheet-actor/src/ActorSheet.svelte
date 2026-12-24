<script lang="ts">
  import type { Component } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, SystemTreeEditor, setField, LightEmissionEditor, EmissionEditor, VisionAssignmentsEditor, MovementTagsEditor, EffectsList, Select, scrollFade, saveOnLeave, ContextMenu, createRowMenuTriggers, deleteEmbeddedMenuItems, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import { ACTOR_SHEET_SECTION_CONTRACT, deepEqual, getPointer, actorDisplayName, resolveVisionModes, DEFAULT_LIGHT_EMISSION, type WireDocument, type ActorEngine, type FactionRegistryEngine, type VisionMode, type VisionAssignment } from "@shadowcat/core";

  // Actor sheet: envelope `name` + engine-known fields (displayName, faction, shape, size)
  // as real controls + the opaque `system` body as a tree editor + the embedded-items
  // inventory (opens each via openDocument). Reads the OPTIMISTIC store (per-recipient
  // redaction + OwnerOrGm naming are free). Every edit's `old` is the RAW current stored
  // value. `systemPrefix` (from `resolveDocRef`'s `writePrefix`) always ends in `/system`
  // (top-level `/system`, or `/embedded/actor/0/system` for an instanced token) — the
  // engine/name bands live at the SAME node, so `basePrefix` (the prefix with the trailing
  // `/system` stripped) is the sibling root for `/engine` and `/name`.
  let {
    docId,
    systemPrefix,
  }: {
    /** The actor document (or its parent token, for an instanced actor) this sheet edits. */
    docId: string;
    /** The write root for the opaque `system` tree; `basePrefix`/`enginePrefix`/`namePrefix`
     * below are all derived from it — see the module-level comment. */
    systemPrefix: string;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  const basePrefix = $derived(systemPrefix.replace(/\/system$/, ""));
  const enginePrefix = $derived(`${basePrefix}/engine`);
  const namePrefix = $derived(`${basePrefix}/name`);

  // Reactive subscription: ctx.documents (OptimisticClient) is a plain-callback store, not a
  // Svelte rune — every $derived.by that reads it directly must call subscribe() itself
  // (mirrors GameSettingsPanel's ws/lgDoc/vmDoc/scenes pattern), or the derived value freezes
  // at first read and never observes later edits, corrupting the OCC `old` on any second edit.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const doc = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.get(docId);
  });
  const name = $derived.by((): string | null => (doc ? (getPointer(doc, namePrefix) as string | null | undefined) ?? null : null));
  const engine = $derived.by((): ActorEngine | undefined => (doc ? (getPointer(doc, enginePrefix) as ActorEngine | undefined) : undefined));
  // The genuinely game-system-owned `system` body (untouched by the three-band re-root),
  // still the SystemTreeEditor's root — distinct from the engine band above.
  const sysBody = $derived.by((): unknown => (doc ? getPointer(doc, systemPrefix) : undefined));
  const readOnly = $derived(!doc || !ctx.canEdit(doc, systemPrefix));

  const factions = $derived.by((): [string, {
    /** The faction's display label, shown in the `<select>` option below. */
    name: string;
  }][] => {
    subscribe();
    const reg = ctx.documents.query("faction-registry")[0]?.engine as FactionRegistryEngine | undefined;
    return Object.entries(reg?.factions ?? {});
  });

  /** The resolved vision-mode registry entries the assignment editor's mode select offers. */
  const visionModes = $derived.by((): VisionMode[] => {
    subscribe();
    return Object.values(resolveVisionModes(ctx.documents));
  });

  /** The props an actor-sheet section component receives: the sheet's own write-site props. */
  interface SectionProps {
    /** The document the sheet edits. */
    docId: string;
    /** The sheet's write root for the opaque `system` tree. */
    systemPrefix: string;
  }

  // Contributed sections (`ACTOR_SHEET_SECTION_CONTRACT`) in the registry's `entriesFor` order
  // (ascending `order`, then insertion); the registry is not a Svelte rune, so it gets its own
  // subscriber bridge.
  const subscribeContributions = createSubscriber((update) => ctx.contributions.subscribe(update));
  const sections = $derived.by(() => {
    subscribeContributions();
    return ctx.contributions
      .entriesFor(ACTOR_SHEET_SECTION_CONTRACT)
      .map((e) => e.contribution);
  });

  // Inventory: only embedded items directly under an actor doc (systemPrefix "/system")
  // are one-level openable via openDocument; a deeply-nested (instanced-token) actor fails
  // safe and shows no inventory section. `/embedded/item/<i>` is the openDocument embedded ref.
  const inventory = $derived.by((): {
    /** The embedded item's document id. */
    id: string;
    /** The embedded item's display label, or a fallback i18n string when unnamed. */
    name: string;
    /** The `openDocument` embedded ref (`/embedded/item/<i>`) — see the comment above. */
    path: string;
  }[] => {
    subscribe();
    if (!doc || systemPrefix !== "/system") return [];
    return (doc.embedded?.item ?? []).map((it, i) => ({
      id: it.id,
      name: it.name ?? t("sheetActor.unnamedItem"),
      path: `/embedded/item/${i}`,
    }));
  });

  /** The open inventory menu, or `null` when none is. */
  let menu = $state<ContextMenuRequest | null>(null);
  /** Right-click and long press on an inventory row, by item id. */
  const itemMenu = createRowMenuTriggers(
    (id) => {
      const current = ctx.documents.get(docId);
      return current ? deleteEmbeddedMenuItems(ctx, current, id) : [];
    },
    (request) => (menu = request),
  );

  /** Update an engine-owned field (`/engine/<field>`).
   * @param field The field name under `/engine` to write (e.g. `"displayName"`).
   * @param value The new value for that field.
   * @example
   * ```
   * // private function; not part of the public API — wired to each field
   * // control's onchange below
   * setEngine("displayName", "Ancient Red Dragon");
   * ```
   */
  function setEngine(field: string, value: unknown): void {
    if (!doc) return;
    const path = `${enginePrefix}/${field}`;
    setField(ctx, docId, path, getPointer(doc, path), value);
  }

  /** Apply an emission editor's change to the engine field of the document it was made for,
   * reading the stored value from the store: a typed field is saved when it is left, which can be
   * as the sheet closes. Nothing is written when the document is gone or nothing changes.
   * @param target The document id the editor showed.
   * @param field The field name under `/engine`.
   * @param change Maps the stored value (`null` when absent) to the new one.
   * @example
   * ```
   * // private function; wired to the emission editors below
   * changeEngine("actor-1", "aura", () => null);
   * ```
   */
  function changeEngine<T>(target: string, field: string, change: (now: T) => T): void {
    const current = ctx.documents.get(target);
    if (!current) return;
    const path = `${enginePrefix}/${field}`;
    const old = getPointer(current, path) ?? null;
    const next = change(old as T);
    if (deepEqual(next, old)) return;
    setField(ctx, target, path, old, next);
  }

  /** Saves a typed token size to the actor it was typed for.
   * @param target The document id.
   * @param axis Which dimension the field holds.
   * @param raw The field's text.
   * @example
   * ```
   * saveSize("actor-1", "w", "2");
   * ```
   */
  function saveSize(target: string, axis: "w" | "h", raw: string): void {
    const value = Number(raw);
    if (Number.isNaN(value)) return;
    changeEngine<ActorEngine["size"]>(target, "size", (now) => ({ w: now?.w ?? 1, h: now?.h ?? 1, [axis]: value }));
  }

  /** Applies an edit of a document's vision assignments; an emptied list is stored as null.
   * @param target The document id.
   * @param change Maps the stored assignments to the new ones.
   * @example
   * ```
   * commitVision("actor-1", (now) => now.slice(1));
   * ```
   */
  function commitVision(target: string, change: (now: VisionAssignment[]) => VisionAssignment[]): void {
    changeEngine<VisionAssignment[] | null>(target, "vision", (now) => {
      const next = change(now ?? []);
      return next.length > 0 ? next : null;
    });
  }

  /** Update the envelope `name` field.
   * @param value The new name.
   * @example
   * ```
   * // private function; not part of the public API — wired to the name
   * // input's onchange above
   * setName("Ancient Red Dragon");
   * ```
   */
  function setName(value: string): void {
    if (!doc) return;
    setField(ctx, docId, namePrefix, name, value);
  }
</script>

<div class="sheet" role="dialog" aria-label={t("sheets.title")} use:scrollFade>
  <div class="sheet-header">
    <h2 class="panel-title">{engine ? actorDisplayName({ name, displayName: engine.displayName }) : t("sheets.title")}</h2>
  </div>

  {#if doc && engine}
    <div class="fields">
      <label>{t("sheetActor.name")}
        <input aria-label={t("sheetActor.name")} value={name ?? ""} disabled={readOnly}
          onchange={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></label>
      <label>{t("sheetActor.displayName")}
        <input aria-label={t("sheetActor.displayName")} value={engine.displayName ?? ""} disabled={readOnly}
          onchange={(e) => setEngine("displayName", (e.currentTarget as HTMLInputElement).value)} /></label>
      {#if ctx.role === "gm" && systemPrefix === "/system"}
        <!-- Ownership is assigned once, on the actor: every linked token resolves through it
             server-side (`effective_owner`), so re-assigning re-owns all of them with no per-token
             write. `old` is the raw stored `owner`, which the server's field-level OCC check compares. -->
        <label>{t("sheetActor.owner")}
          <Select
            label={t("sheetActor.owner")}
            options={[{ value: "", label: t("sheetActor.ownerNobody") }, ...[...ctx.members.entries()].map(([uid, uname]) => ({ value: uid, label: uname }))]}
            value={doc.owner ?? ""}
            onchange={(picked) => setField(ctx, docId, "/owner", doc.owner ?? null, picked || null)}
          /></label>
      {/if}
      <label>{t("sheetActor.faction")}
        <Select
          label={t("sheetActor.faction")}
          options={[{ value: "", label: t("sheetActor.noFaction") }, ...factions.map(([id, f]) => ({ value: id, label: f.name }))]}
          value={engine.faction ?? ""}
          onchange={(picked) => setEngine("faction", picked || null)}
          disabled={readOnly}
        /></label>
      <label>{t("sheetActor.shape")}
        <Select
          label={t("sheetActor.shape")}
          options={[{ value: "square", label: t("actors.shapeSquare") }, { value: "circle", label: t("actors.shapeCircle") }]}
          value={engine.shape}
          onchange={(picked) => setEngine("shape", picked)}
          disabled={readOnly}
        /></label>
      <label>{t("sheetActor.sizeW")}
        <input type="number" min="0" step="0.5" aria-label={t("sheetActor.sizeW")} disabled={readOnly}
          use:saveOnLeave={{ target: docId, value: String(engine.size?.w ?? 1), save: (doc, typed) => saveSize(doc, "w", typed) }} /></label>
      <label>{t("sheetActor.sizeH")}
        <input type="number" min="0" step="0.5" aria-label={t("sheetActor.sizeH")} disabled={readOnly}
          use:saveOnLeave={{ target: docId, value: String(engine.size?.h ?? 1), save: (doc, typed) => saveSize(doc, "h", typed) }} /></label>
      <!-- Vision assignments are owner-writable like the fields above (self-scoped per the
           server's write-gate posture — only `light` joins the shared field and carries the
           GM-only gate). An emptied list commits null, the canonical absent. -->
      <div class="vision-field">
        <span>{t("actors.visionModes")}</span>
        <VisionAssignmentsEditor target={docId} value={engine.vision ?? []} modes={visionModes} disabled={readOnly}
          onCommit={commitVision} />
      </div>
      <!-- Movement-type tags share vision's owner-writable posture (only `light` carries the
           GM-only gate). Unlike `vision` the field is a required non-null array, so an emptied
           list commits as [], never null. `?? []` covers a genuinely absent key — display-only;
           the write's `old` stays the RAW stored value via `setEngine`. -->
      <div class="movement-field">
        <span>{t("actors.movementTags")}</span>
        <MovementTagsEditor value={engine.movement ?? []} disabled={readOnly}
          onCommit={(next) => setEngine("movement", next)} />
      </div>
      <label><input type="checkbox" aria-label={t("actors.carriedLight")} checked={engine.light != null} disabled={readOnly || ctx.role !== "gm"}
        onchange={(e) => setEngine("light", (e.currentTarget as HTMLInputElement).checked ? { ...DEFAULT_LIGHT_EMISSION } : null)} />
        {t("actors.carriedLight")}</label>
      {#if engine.light}
        <!-- GM-only like the server's carried-light write gate (`carried_light_touched`):
             an emission edits the SHARED illumination field, unlike the owner-writable fields
             above. -->
        <LightEmissionEditor target={docId} value={engine.light} carriedByToken disabled={readOnly || ctx.role !== "gm"} onCommit={(target, change) => changeEngine(target, "light", change)} />
      {/if}
      <!-- Aura/sound/VFX emissions: owner-writable like the fields above — unlike `light`
           just above (a shared, GM-only field), `aura`/`sound`/`vfx` carry no GM gate. -->
      <fieldset class="emissions" disabled={readOnly}>
        <legend>{t("sheetActor.emissions")}</legend>
        <EmissionEditor
          target={docId}
          aura={engine.aura ?? null}
          sound={engine.sound ?? null}
          vfx={engine.vfx ?? null}
          onAura={(target, change) => changeEngine(target, "aura", change)}
          onSound={(target, change) => changeEngine(target, "sound", change)}
          onVfx={(target, change) => changeEngine(target, "vfx", change)}
          disabled={readOnly}
        />
      </fieldset>
    </div>

    {#if inventory.length > 0}
      <h3 class="section-title">{t("sheetActor.inventory")}</h3>
      <ul class="inventory">
        {#each inventory as item (item.id)}
          <li {...itemMenu(item.id)}><button type="button" onclick={() => ctx.openDocument({ docId, embeddedPath: item.path })}>{item.name}</button></li>
        {/each}
      </ul>
    {/if}

    <EffectsList host={doc} heading={t("sheetActor.effects")} />

    {#each sections as section (section.id)}
      {@const SectionComponent = section.component as Component<SectionProps>}
      <SectionComponent {docId} {systemPrefix} />
    {/each}

    <details>
      <summary>{t("sheetActor.system")}</summary>
      <SystemTreeEditor {doc} basePath={systemPrefix} root={sysBody} {readOnly} />
    </details>
  {:else}
    <p class="missing">{t("sheets.missing")}</p>
  {/if}
</div>
{#if menu}
  <ContextMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => (menu = null)} />
{/if}

<style lang="scss">
  .sheet { display: flex; flex-direction: column; gap: var(--gap-row); height: 100%; overflow: auto; }
  .section-title { margin-block-start: calc(var(--gap-section) - var(--gap-row)); }
  .sheet-header { display: flex; align-items: center; justify-content: space-between; }
  .fields { display: flex; flex-direction: column; gap: var(--gap-row); }
  .emissions { border: 1px solid var(--border); border-radius: var(--radius-1); padding: var(--space-1); }
  label, .vision-field, .movement-field { display: flex; flex-direction: column; gap: var(--gap-group); }
  .inventory { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--gap-row); }
  .inventory li { display: flex; flex-direction: column; -webkit-touch-callout: none; }
  .inventory button { min-height: 44px; text-align: left; }
  .inventory button:focus-visible { outline: 2px solid var(--accent); }
  .missing { opacity: 0.7; font-style: italic; }
</style>