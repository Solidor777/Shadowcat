<script lang="ts">
  // Inspector section for the selected token: the per-token controls (owner, rotation, quick
  // edit, light, vision, movement, disposition, identity, emission, bars, visual and the owner
  // ring), then the speak-as control, then (GM only) the actor editors and the delete button. The Inspector panel mounts it for a single selected token.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, confirmDialog, Icon, ICONS } from "@shadowcat/ui-kit";
  import { actorDisplayName, buildUpdate, ownerFloorApplies, resolveTokenActor, type TokenEngine, type WireDocument, type WorldSettingsEngine } from "@shadowcat/core";
  import TokenOwnerControl from "./TokenOwnerControl.svelte";
  import TokenRotationControl from "./TokenRotationControl.svelte";
  import TokenQuickEdit from "./TokenQuickEdit.svelte";
  import TokenRotationLockControl from "./TokenRotationLockControl.svelte";
  import FaceSwapPalette from "./FaceSwapPalette.svelte";
  import TokenLightControl from "./TokenLightControl.svelte";
  import TokenVisionControl from "./TokenVisionControl.svelte";
  import TokenFacingVisionControl from "./TokenFacingVisionControl.svelte";
  import TokenMovementControl from "./TokenMovementControl.svelte";
  import TokenDispositionControl from "./TokenDispositionControl.svelte";
  import TokenIdentityHiddenControl from "./TokenIdentityHiddenControl.svelte";
  import TokenEmissionControl from "./TokenEmissionControl.svelte";
  import TokenBarsControl from "./TokenBarsControl.svelte";
  import TokenVisualControl from "./TokenVisualControl.svelte";
  import TokenActorEditor from "./TokenActorEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let { id }: {
    /** The selected token's document id. */
    id: string;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const token = $derived.by((): WireDocument | null => {
    subscribe();
    return ctx.documents.get(id) ?? null;
  });

  /** The world's owner token control switches; the server refuses a write to a switched-off group
   * from a non-GM, so a hidden control only mirrors that refusal. */
  const ownerControls = $derived.by((): NonNullable<WorldSettingsEngine["ownerTokenControls"]> => {
    subscribe();
    const engine = ctx.documents.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined;
    return engine?.ownerTokenControls ?? {};
  });

  /** Whether the viewer sees a control group: a GM always, anyone else unless the world switched
   * the group off. */
  const showVision = $derived(ctx.role === "gm" || ownerControls.vision !== false);
  /** Whether the viewer sees the movement control; see `showVision`. */
  const showMovement = $derived(ctx.role === "gm" || ownerControls.movement !== false);
  /** Whether the viewer sees the disposition control; see `showVision`. */
  const showDisposition = $derived(ctx.role === "gm" || ownerControls.disposition !== false);
  /** Whether the viewer sees the aura, sound and VFX controls; see `showVision`. */
  const showEffects = $derived(ctx.role === "gm" || ownerControls.effects !== false);

  /** Whether the viewer may plausibly speak as this token: a GM, or its effective owner. Advisory
   * only; the server re-checks the actor ownership when the message is sent. */
  const canSpeakAs = $derived.by((): boolean => {
    subscribe();
    return token !== null && (ctx.role === "gm" || ownerFloorApplies(token, ctx.selfId, ctx.documents));
  });

  /** The stored `engine.show_owner_ring`, the OCC pre-image for the write below; `null` when the
   * token never set it (absent means on). */
  const rawRing = $derived((token?.engine as Partial<TokenEngine> | undefined)?.show_owner_ring ?? null);

  /** Whether the viewer may change the token's mine ring; advisory, the server re-checks. */
  const canEditRing = $derived.by((): boolean => {
    subscribe();
    return token !== null && ctx.canEdit(token, "/engine/show_owner_ring");
  });

  /** Writes `/engine/show_owner_ring`; a no-op when the shown state already equals `next`.
   * @param next Whether the ring shows.
   * @example
   * ```
   * // private helper; wired to the mine ring checkbox
   * setOwnerRing(false);
   * ```
   */
  function setOwnerRing(next: boolean): void {
    const tok = token;
    if (!tok || !canEditRing || next === (rawRing ?? true)) return;
    ctx.dispatchIntent([buildUpdate(tok.id, [{ path: "/engine/show_owner_ring", old: rawRing, value: next }])]);
  }

  /** Whether the Delete button shows: a GM the delete rule allows. The server applies its own
   * delete rule; this only mirrors it. */
  const canDelete = $derived.by((): boolean => {
    subscribe();
    return token !== null && ctx.role === "gm" && ctx.canDelete(token);
  });

  /** Sets the pending speak-as token to the selected one.
   * @example
   * ```
   * // private helper; wired to the speak-as button
   * speakAs();
   * ```
   */
  function speakAs(): void {
    if (canSpeakAs) ctx.speakAsToken.select(id);
  }

  /** Asks for confirmation, then deletes the token with the stored document as the pre-image.
   * @returns Resolves once the dialog is answered and, if confirmed, the intent is dispatched.
   * @example
   * ```
   * // private helper; wired to the delete button
   * await deleteToken();
   * ```
   */
  async function deleteToken(): Promise<void> {
    const doc = token;
    if (!doc) return;
    const effective = resolveTokenActor(doc, ctx.documents);
    const name = effective ? actorDisplayName(effective) : (doc.name ?? "");
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "actors.deleteToken",
        messageKey: "actors.deleteTokenBody",
        messageParams: { name },
        confirmLabelKey: "actors.deleteConfirm",
        cancelLabelKey: "actors.deleteCancel",
        danger: true,
      },
    );
    if (confirmed) ctx.dispatchIntent([{ op: "delete", doc }]);
  }
</script>

{#if token}
  <div class="token-section" data-testid="token-inspector-section">
    <TokenOwnerControl tokenId={id} />
    <TokenRotationControl tokenId={id} />
    <TokenQuickEdit tokenId={id} />
    <TokenRotationLockControl tokenId={id} />
    <FaceSwapPalette tokenId={id} />
    <TokenLightControl tokenId={id} />
    {#if showVision}<TokenVisionControl tokenId={id} />{/if}
    <TokenFacingVisionControl tokenId={id} />
    {#if showMovement}<TokenMovementControl tokenId={id} />{/if}
    {#if showDisposition}<TokenDispositionControl tokenId={id} />{/if}
    <TokenIdentityHiddenControl tokenId={id} />
    {#if showEffects}<TokenEmissionControl tokenId={id} />{/if}
    <TokenBarsControl tokenId={id} />
    <TokenVisualControl tokenId={id} />
    {#if canEditRing}
      <label class="mine-ring">
        <input type="checkbox" data-testid="token-owner-ring" checked={rawRing !== false} onchange={(e) => setOwnerRing(e.currentTarget.checked)} />
        {t("actors.mineRing")}
      </label>
    {/if}
    <button type="button" class="speak-as" data-testid="speak-as-token" disabled={!canSpeakAs} onclick={speakAs}>
      <Icon svg={ICONS.speakAs} />
      {t("actors.speakAs")}
    </button>
    <TokenActorEditor tokenId={id} />
    {#if canDelete}
      <button type="button" class="btn-danger delete" data-testid="token-delete" onclick={deleteToken}>{t("actors.deleteToken")}</button>
    {/if}
  </div>
{/if}

<style lang="scss">
  .token-section {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .speak-as {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    align-self: flex-start;
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
  }
  .mine-ring {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    min-height: var(--input-height-coarse);
  }
  .delete {
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    align-self: flex-start;
  }
</style>
