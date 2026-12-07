<script lang="ts">
  // GM-only editors for the selected token's LINKED actor: the shared `ActorOptionsEditor`
  // addressed at that actor's own document. A raw or instanced token has no shared actor, so the
  // section renders nothing for it.
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "@shadowcat/ui-kit";
  import type { TokenEngine } from "@shadowcat/core";
  import ActorOptionsEditor from "./ActorOptionsEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let { tokenId }: {
    /** The selected token's id, or `null` when no single token is selected. */
    tokenId: string | null;
  } = $props();

  // Reactive read of the document store (same bridge as the sibling per-token controls).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** The id of the selected token's linked actor, or `null` when there is none to edit. */
  const actorId = $derived.by((): string | null => {
    subscribe();
    if (!tokenId) return null;
    const id = (ctx.documents.get(tokenId)?.engine as TokenEngine | undefined)?.actor_id;
    return id && ctx.documents.get(id) ? id : null;
  });
</script>

{#if ctx.role === "gm" && actorId}
  <section class="token-actor" data-testid="token-actor-editor">
    <h4 class="section-title">{t("actors.actorSection")}</h4>
    <ActorOptionsEditor docId={actorId} basePrefix="" />
  </section>
{/if}

<style lang="scss">
  .token-actor {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
</style>
