<script lang="ts">
  // The actors module's section of the actor sheet: the GM's token-option editors (bars,
  // nameplate, facing vision, visual) for the actor the sheet shows. `systemPrefix` is the sheet's
  // write root (`/system` or `/embedded/actor/0/system`); the actor node is that prefix without
  // the trailing `/system`.
  import { getAppContext } from "@shadowcat/ui-kit";
  import ActorOptionsEditor from "./ActorOptionsEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let { docId, systemPrefix }: {
    /** The document the sheet edits: the actor, or the token carrying an instanced actor. */
    docId: string;
    /** The sheet's write root for the opaque `system` tree. */
    systemPrefix: string;
  } = $props();
</script>

{#if ctx.role === "gm"}
  <section class="actor-sheet-section" data-testid="actor-sheet-token-options">
    <h3 class="section-title">{t("actors.sheetSection")}</h3>
    <ActorOptionsEditor {docId} basePrefix={systemPrefix.replace(/\/system$/, "")} />
  </section>
{/if}

<style lang="scss">
  .actor-sheet-section {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .section-title { margin-block-start: calc(var(--gap-section) - var(--gap-row)); }
</style>
