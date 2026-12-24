<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, EmissionEditor } from "@shadowcat/ui-kit";
  import { buildUpdate, deepEqual, type WireDocument, type TokenEngine, type TokenOverrides } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  let { tokenId }: {
    /** The currently selected token id, or `null` when no single token is selected — the
     * control renders nothing without a resolvable LINKED token. */
    tokenId: string | null;
  } = $props();

  // Reactive read of the document store (same bridge as Surface): reading
  // `subscribe()` inside the derived registers a dependency so the control re-renders
  // when the token's stored overrides change (locally or from a remote write).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** The selected token, or `null` when absent OR not actor-linked: `TokenOverrides` projects
   * only for a linked token (`resolveTokenActor` reads `overrides` only in its linked branch),
   * so an instanced token's override fields would be inert — the control hides instead. */
  const linkedToken = $derived.by((): WireDocument | null => {
    subscribe();
    if (!tokenId) return null;
    const tok = ctx.documents.get(tokenId) ?? null;
    if (!tok) return null;
    return (tok.engine as TokenEngine | undefined)?.actor_id ? tok : null;
  });

  const editable = $derived.by((): boolean => {
    subscribe();
    const tok = linkedToken;
    return tok !== null && ctx.canEdit(tok, "/engine/overrides");
  });

  /** The RAW stored `TokenOverrides` — the read site for every OCC `old` below; the server's
   * field-level optimistic-concurrency check rejects an Update whose `old` differs from the
   * stored value. Same raw-`old` convention as `/engine/face` (`FaceSwapPalette`).
   * @param tok The selected LINKED token document to read the raw `engine.overrides` from.
   * @returns The token's raw stored override whitelist, or `null` if none is set.
   * @example
   * ```
   * // private helper; not part of the public API
   * declare const tok: WireDocument;
   * rawOverrides(tok); // tok.engine.overrides ?? null
   * ```
   */
  function rawOverrides(tok: WireDocument): TokenOverrides | null {
    return (tok.engine as TokenEngine | undefined)?.overrides ?? null;
  }

  /**
   * Dispatches a `/engine/overrides/<kind>` Update on the token the edit was made for — one
   * emission kind at a time, wholesale per kind (a kind's payload replaces or clears, never
   * merges). The token is read from the store, not from the selection, because a typed field is
   * saved when it is left and another token may be selected by then. Gated by `ctx.canEdit`, the
   * advisory client-side mirror of the server's Update-path capability check. A no-op if the
   * token is gone, the gate refuses or the change leaves the stored value as it is.
   * @param kind Which override field to write (`aura`/`sound`/`vfx`).
   * @param target The token id.
   * @param change Maps the stored override (or `null`) to the new one.
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the EmissionEditor callbacks below
   * write("aura", "tok-1", () => null);
   * ```
   */
  function write<K extends "aura" | "sound" | "vfx">(
    kind: K,
    target: string,
    change: (now: NonNullable<TokenOverrides[K]> | null) => NonNullable<TokenOverrides[K]> | null,
  ): void {
    const tok = ctx.documents.get(target);
    if (!tok || !ctx.canEdit(tok, "/engine/overrides")) return;
    const old = rawOverrides(tok)?.[kind] ?? null;
    const next = change(old);
    if (deepEqual(next, old)) return;
    ctx.dispatchIntent([buildUpdate(tok.id, [{ path: `/engine/overrides/${kind}`, old, value: next }])]);
  }
</script>

{#if linkedToken && editable}
  <div class="token-emissions">
    <p class="hint">{t("actors.tokenEmissionsHint")}</p>
    <EmissionEditor
      target={linkedToken.id}
      aura={rawOverrides(linkedToken)?.aura ?? null}
      sound={rawOverrides(linkedToken)?.sound ?? null}
      vfx={rawOverrides(linkedToken)?.vfx ?? null}
      onAura={(target, change) => write("aura", target, change)}
      onSound={(target, change) => write("sound", target, change)}
      onVfx={(target, change) => write("vfx", target, change)}
    />
  </div>
{/if}

<style lang="scss">
  .token-emissions {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
</style>
