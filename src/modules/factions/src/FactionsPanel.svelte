<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, MovementTagsEditor, Select } from "@shadowcat/ui-kit";
  import { randomUuid, resolveTokenActor, buildUpdate, type Faction, type FactionRegistryEngine, type WireDocument } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const registry = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("faction-registry")[0];
  });
  const factionEntries = $derived.by((): [string, Faction][] => {
    const sys = registry?.engine as FactionRegistryEngine | undefined;
    return Object.entries(sys?.factions ?? {});
  });

  // The faction registry is server-seeded (world creation / world join) with
  // the engine's default three factions; this panel only reads and edits it.

  /** GM registry editor: patches one or more fields of a faction entry, dispatching one
   * `update` op per changed field. `old` reads the RAW currently-stored value (never a
   * resolved/defaulted one) — the server's field-level optimistic-concurrency check
   * (`apply_intent`) rejects an `Update` whose `old` doesn't match the actual stored value,
   * so a hardcoded `old: null` would only be valid for the field's first write.
   * @param id The faction's registry key.
   * @param patch The fields to change (name, color, stance, and/or movement).
   * @example
   * ```
   * // private function; not part of the public API — invoked from the GM editor row's
   * // name/color/stance inputs
   * update("hostile", { name: "Hostile" });
   * ```
   */
  function update(id: string, patch: Partial<Faction>): void {
    if (!registry) return;
    // `old` must be the field's REAL current stored value (or null when genuinely absent): the
    // server's apply_intent enforces field-level OCC (actual != change.old -> Conflict), so a
    // hardcoded `old: null` is only valid once and is rejected on every subsequent edit once the
    // field holds a non-null value (mirrors GameSettingsPanel's `set` helper fix).
    const eng = registry.engine as FactionRegistryEngine;
    const current = eng.factions[id] as Partial<Faction> | undefined;
    for (const [k, v] of Object.entries(patch)) {
      const old = current?.[k as keyof Faction] ?? null;
      ctx.dispatchIntent([buildUpdate(registry.id, [{ path: `/engine/factions/${id}/${k}`, old, value: v }])]);
    }
  }
  /** GM registry editor: appends a new faction entry under a fresh random id, with a
   * placeholder name/color and neutral stance for the GM to rename in place.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the "Add" button
   * add();
   * ```
   */
  function add(): void {
    if (!registry) return;
    const id = randomUuid();
    const f: Faction = { name: "New faction", color: "#9e9e9e", stance: "neutral", movement: [] };
    ctx.dispatchIntent([buildUpdate(registry.id, [{ path: `/engine/factions/${id}`, old: null, value: f }])]);
  }
  /** GM registry editor: deletes a faction entry from the registry map.
   * @param id The faction's registry key to remove.
   * @example
   * ```
   * // private function; not part of the public API — invoked from each row's remove button
   * remove("hostile");
   * ```
   */
  function remove(id: string): void {
    const sys = registry?.engine as FactionRegistryEngine | undefined;
    if (!registry || !sys) return;
    const next = { ...sys.factions };
    delete next[id];
    ctx.dispatchIntent([buildUpdate(registry.id, [{ path: "/engine/factions", old: sys.factions, value: next }])]);
  }
  /** GM registry editor: replaces the current token selection with every scene token whose
   * effective actor (`resolveTokenActor`) is assigned to `factionId` — a read-only selection
   * change, no document write, so it needs no `canEdit`/GM gate of its own beyond the
   * surrounding `{#if ctx.role === "gm"}` template block this button lives in.
   * @param factionId The faction's registry key to select tokens by.
   * @example
   * ```
   * // private function; not part of the public API — invoked from each row's "select tokens"
   * // button
   * selectTokens("hostile");
   * ```
   */
  function selectTokens(factionId: string): void {
    const ids = ctx.documents.query("token").filter((tok) => resolveTokenActor(tok, ctx.documents)?.faction === factionId).map((tok) => tok.id);
    ctx.tokenSelection.set(ids);
  }
</script>

<section class="factions">
  <h2 class="panel-title">{t("factions.title")}</h2>
  <ul class="list">
    {#each factionEntries as [id, f] (id)}
      <li>
        <span class="swatch" style="background:{f.color}"></span>
        {#if ctx.role === "gm"}
          <input aria-label={t("factions.name")} value={f.name} onchange={(e) => update(id, { name: e.currentTarget.value })} />
          <input type="color" aria-label={t("factions.color")} value={f.color} onchange={(e) => update(id, { color: e.currentTarget.value })} />
          <Select
            label={t("factions.stance")}
            options={[{ value: "friendly", label: t("factions.friendly") }, { value: "neutral", label: t("factions.neutral") }, { value: "hostile", label: t("factions.hostile") }]}
            value={f.stance}
            onchange={(picked) => update(id, { stance: picked as Faction["stance"] })}
          />
          <!-- Per-row movement-tag editor; `update` reads the raw stored list as the OCC
               pre-image (whole-array write, one op). -->
          <MovementTagsEditor value={f.movement ?? []} onCommit={(next) => update(id, { movement: next })} />
          <button type="button" onclick={() => remove(id)}>{t("factions.remove")}</button>
          <button type="button" onclick={() => selectTokens(id)}>{t("factions.selectTokens")}</button>
        {:else}
          <span>{f.name}</span>
        {/if}
      </li>
    {/each}
  </ul>
  {#if ctx.role === "gm"}
    <button type="button" onclick={add}>{t("factions.add")}</button>
  {/if}
</section>

<style lang="scss">
  .factions {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .list li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .swatch {
    width: 16px;
    height: 16px;
    border-radius: var(--radius-1);
    border: 1px solid var(--border);
    flex: 0 0 auto;
  }
  input:where(:not([type="checkbox"], [type="radio"])),
  :global(.sc-select),
  button {
    min-height: 32px;
  }
  // A scoped min-height outranks the global coarse-pointer rule, so touch re-states the target size here.
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    :global(.sc-select) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
