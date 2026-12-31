<script lang="ts">
  // Host-rendered template chrome for any doc_type's sheet. Reads provenance/instances
  // from the templates seam; shows a source badge + pull/revert (stamped, authorized) and push
  // (has instances, authorized), and a "New copy" button that stamps a linked copy of a top-level
  // actor or item. The module sheet body never opts in.
  import { longPressLabel } from "./longPressLabel";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "./appContext";

  let { docId, systemPrefix }: {
    /** The sheet's write-target document id this chrome shows provenance/actions for. */
    docId: string;
    /** The write root of the sheet's system body: `/system` for a top-level document, an
     * `/embedded/<collection>/<index>/system` pointer for an embedded child. */
    systemPrefix: string;
  } = $props();
  const ctx = getAppContext();
  const t = ctx.t;

  // Reactive subscription: ctx.documents (OptimisticClient) is a plain-callback store, not a
  // Svelte rune — every $derived.by that reads it directly (or via ctx.templates.*, which reads
  // the same underlying store) must call subscribe() itself, or the derived value freezes at
  // first read and never observes later template/instance edits (mirrors ActorSheet's pattern).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const doc = $derived.by(() => {
    subscribe();
    return ctx.documents.get(docId);
  });
  const template = $derived.by(() => {
    subscribe();
    return doc?.source ? ctx.documents.get(doc.source.id) : undefined;
  });
  const sync = $derived.by(() => {
    subscribe();
    return ctx.templates.syncState(docId);
  });
  const canPull = $derived.by(() => {
    subscribe();
    return ctx.templates.canPull(docId);
  });
  const canPush = $derived.by(() => {
    subscribe();
    return ctx.templates.canPush(docId);
  });
  const hasSource = $derived(!!doc?.source && !!template);
  // A copy is offered for a top-level actor or item the user may create; an embedded child is not
  // a world document of its own.
  const canCopy = $derived.by(() => {
    subscribe();
    return !!doc && systemPrefix === "/system" && (doc.doc_type === "actor" || doc.doc_type === "item") && ctx.canCreate(doc.doc_type);
  });

  /** Stamps a linked copy of the sheet's document (same parent and permissions, the user as
   * owner), creates it and opens it.
   * @example
   * ```
   * // private function; not part of the public API — wired to the New copy button
   * copy();
   * ```
   */
  function copy(): void {
    if (!doc) return;
    const stamped = ctx.templates.stampInstance(doc, {
      worldId: ctx.world,
      ownerId: ctx.selfId,
      parentId: doc.parent_id,
      permissions: doc.permissions,
    });
    ctx.dispatchIntent([{ op: "create", doc: stamped }]);
    ctx.openDocument({ docId: stamped.id });
  }
</script>

{#if hasSource || canPush || canCopy}
  <div class="template-controls">
    {#if hasSource}
      <span class="badge" class:changed={sync === "template_changed"}>
        {t("templates.badge.source", { name: template?.name ?? "" })}
        <span class="state">{sync === "template_changed" ? t("templates.badge.changed") : t("templates.badge.upToDate")}</span>
      </span>
      {#if canPull}
        <button type="button" title={t("templates.action.pullHint")} use:longPressLabel={{ label: t("templates.action.pullHint") }} onclick={() => ctx.templates.pull(docId)}>{t("templates.action.pull")}</button>
        <button type="button" title={t("templates.action.revertHint")} use:longPressLabel={{ label: t("templates.action.revertHint") }} onclick={() => ctx.templates.revert(docId)}>{t("templates.action.revert")}</button>
      {/if}
    {/if}
    {#if canPush}
      <button type="button" title={t("templates.action.pushHint")} use:longPressLabel={{ label: t("templates.action.pushHint") }} onclick={() => ctx.templates.push(docId)}>{t("templates.action.push")}</button>
    {/if}
    {#if canCopy}
      <button type="button" onclick={copy}>{t("templates.action.copy")}</button>
    {/if}
  </div>
{/if}

<style lang="scss">
  .template-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--gap-group); padding: var(--space-1) var(--space-2); border-bottom: 1px solid var(--border); background: var(--surface-base); }
  .badge { display: inline-flex; align-items: center; gap: var(--space-1); font-size: var(--font-size-sm); opacity: 0.85; }
  .badge.changed .state { color: var(--accent); font-weight: var(--font-weight-heading); }
  button { min-height: 44px; padding: 0 var(--space-2); border-radius: var(--radius-1); }
</style>
