<script lang="ts">
  import type { Component } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { INSPECTOR_SECTION_CONTRACT, type InspectorSectionMeta } from "@shadowcat/core";
  import { getAppContext, effectiveTokenFor } from "@shadowcat/ui-kit";
  import { toolControllerHost } from "./toolControllerHost.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  // The document store and the contribution registry change independently, and neither is
  // a Svelte rune, so each gets its own subscriber bridge.
  const subscribeDocuments = createSubscriber((update) => ctx.documents.subscribe(update));
  const subscribeContributions = createSubscriber((update) => ctx.contributions.subscribe(update));

  /** The object the inspector shows. */
  interface SelectedObject {
    /** The object's document id. */
    id: string;
    /** The object's type, matched against each section's `appliesTo`. */
    type: InspectorSectionMeta["appliesTo"];
  }

  /** The props an inspector section component receives. */
  interface SectionProps {
    /** The selected object's document id. */
    id: string;
  }

  /** The selected object: the scene entity the rail's controller is editing, else the effective
   * token (the one selected token, or the one a player implicitly means with nothing selected);
   * `null` when no single token is meant. */
  const selected = $derived.by((): SelectedObject | null => {
    subscribeDocuments();
    const entity = toolControllerHost.current?.editingEntity;
    if (entity) return { id: entity.id, type: entity.kind };
    const tokenId = effectiveTokenFor(ctx);
    if (tokenId === null) return null;
    return ctx.documents.get(tokenId)?.doc_type === "token" ? { id: tokenId, type: "token" } : null;
  });

  /** The contributed sections for the selected object's type, in ascending `order`. */
  const sections = $derived.by(() => {
    subscribeContributions();
    const type = selected?.type;
    return ctx.contributions
      .entriesFor(INSPECTOR_SECTION_CONTRACT)
      .map((e) => e.contribution)
      .filter((c) => c.inspectorSection?.appliesTo === type)
      .sort((a, b) => (a.inspectorSection?.order ?? 0) - (b.inspectorSection?.order ?? 0));
  });
</script>

<div class="inspector" data-testid="inspector-panel">
  {#if selected && sections.length > 0}
    {#each sections as section (section.id)}
      {@const SectionComponent = section.component as Component<SectionProps>}
      <section data-testid="inspector-section-{section.id}">
        <h3>{t(section.inspectorSection!.labelKey)}</h3>
        <SectionComponent id={selected.id} />
      </section>
    {/each}
  {:else}
    <p class="hint" data-testid="inspector-empty">{t("tools.nothingSelected")}</p>
  {/if}
</div>

<style lang="scss">
  .inspector {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-2);
  }
  h3 {
    margin: 0 0 var(--space-1);
    font-size: var(--font-size-label);
  }
  .hint {
    overflow-wrap: anywhere;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
</style>
