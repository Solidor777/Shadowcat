<script lang="ts">
  // Per-TOKEN carried-light override control (mounted by ActorsPanel for the selected token):
  // inherit (no override) / suppress (an enabled:false override — the documented suppress path)
  // / custom (a replacement emission). Only a LINKED token takes overrides — an instanced
  // token's embedded copy ignores them and a raw token has no actor to inherit from (mirrors
  // `resolveTokenActor`'s precedence), so both render nothing here.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, LightEmissionEditor, Select } from "@shadowcat/ui-kit";
  import { resolveTokenActor, DEFAULT_LIGHT_EMISSION, buildUpdate, deepEqual, type WireDocument, type TokenEngine, type TokenOverrides, type LightEmission } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  let { tokenId }: {
    /** The currently selected token id, or `null` when no single token is selected — the
     * control renders nothing without a resolvable LINKED token. */
    tokenId: string | null;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const token = $derived.by((): WireDocument | null => {
    subscribe();
    if (!tokenId) return null;
    return ctx.documents.get(tokenId) ?? null;
  });

  /** The token's raw engine body. */
  const engine = $derived(token?.engine as TokenEngine | undefined);
  /** Overrides apply to LINKED tokens only (`resolveTokenActor`'s precedence). */
  const linked = $derived(engine?.actor_id != null);
  /** The raw stored `overrides.light` — the OCC pre-image for every write below. */
  const rawOverride = $derived(engine?.overrides?.light ?? null);
  /** The effective emission after inheritance — the base a suppress/custom override starts
   * from, so flipping a token to "suppress" keeps the actor's radii/color rather than
   * inventing values. */
  const effective = $derived.by((): LightEmission | null => {
    subscribe();
    const tok = token;
    return tok ? (resolveTokenActor(tok, ctx.documents)?.light ?? null) : null;
  });
  /** The override mode the UI shows: absent override = inherit; a disabled override =
   * suppress; an enabled one = custom. */
  const mode = $derived(rawOverride === null ? "inherit" : rawOverride.enabled ? "custom" : "suppress");

  const editable = $derived.by((): boolean => {
    subscribe();
    // GM-only, mirroring the server's carried-light write gate (`carried_light_touched`):
    // an emission joins the shared illumination field, so it is not owner-writable like the
    // sibling override fields. Advisory; the server re-checks authoritatively.
    return token !== null && linked && ctx.role === "gm";
  });

  /** Dispatch a whole-object `/engine/overrides` write with only `light` changed. The whole
   * whitelist object is written (not a nested `/engine/overrides/light` pointer) so the write
   * never depends on nested-pointer intermediate creation; `old` is the RAW stored overrides
   * object (the standing raw-`old` OCC convention).
   * @param next The new override emission, or `null` to inherit the actor's light again.
   * @example
   * ```
   * // private helper; wired to the mode select
   * setOverride(null); // back to inherit
   * ```
   */
  function setOverride(next: LightEmission | null): void {
    const tok = token;
    if (!tok || !editable) return;
    const cur = engine?.overrides ?? null;
    const base: TokenOverrides = cur ?? { name: null, visual: null, size: null, shape: null, vision: null, light: null, movement: null, aura: null, sound: null, vfx: null, disposition: null };
    ctx.dispatchIntent([buildUpdate(tok.id, [{ path: "/engine/overrides", old: cur, value: { ...base, light: next } }])]);
  }

  /** Apply an edit of the custom emission to the token it was made for. The token is read from
   * the store, because a typed field is saved when it is left and another token may be selected
   * by then. Nothing is written when the token or its override is gone or the edit changes nothing.
   * @param target The token id.
   * @param change Maps the stored override emission to the new one.
   * @example
   * ```
   * // private helper; wired to the editor's onCommit
   * changeOverride("tok-1", (now) => ({ ...now, dimRadius: 6 }));
   * ```
   */
  function changeOverride(target: string, change: (now: LightEmission) => LightEmission): void {
    const cur = (ctx.documents.get(target)?.engine as TokenEngine | undefined)?.overrides;
    if (!cur?.light) return;
    const light = change(cur.light);
    if (deepEqual(light, cur.light)) return;
    ctx.dispatchIntent([buildUpdate(target, [{ path: "/engine/overrides", old: cur, value: { ...cur, light } }])]);
  }

  /** The mode select's commit: inherit clears the override; suppress writes the effective (or
   * default) emission disabled; custom writes it enabled.
   * @param next The chosen mode id.
   * @example
   * ```
   * // private helper; wired to the mode select's onchange
   * chooseMode("suppress");
   * ```
   */
  function chooseMode(next: string): void {
    if (next === "inherit") setOverride(null);
    else if (next === "suppress") setOverride({ ...(effective ?? { ...DEFAULT_LIGHT_EMISSION }), enabled: false });
    else setOverride({ ...(rawOverride ?? effective ?? { ...DEFAULT_LIGHT_EMISSION }), enabled: true });
  }
</script>

{#if token && linked && editable}
  <div class="token-light">
    <div>
      {t("actors.tokenLight")}
      <Select
        testid="token-light-mode"
        label={t("actors.tokenLight")}
        options={[
          { value: "inherit", label: t("actors.lightInherit") },
          { value: "suppress", label: t("actors.lightSuppress") },
          { value: "custom", label: t("actors.lightCustom") },
        ]}
        value={mode}
        onchange={chooseMode}
      />
    </div>
    {#if mode === "custom" && rawOverride}
      <LightEmissionEditor target={token.id} value={rawOverride} carriedByToken onCommit={changeOverride} />
    {/if}
  </div>
{/if}

<style lang="scss">
  .token-light {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
</style>
