<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, Icon, ICONS } from "@shadowcat/ui-kit";
  import { buildSceneDoc, queryScenesInCreationOrder, listAssets, buildUpdate, type WireDocument, type WorldSettingsEngine, type SceneEngine, type SceneLevel } from "@shadowcat/core";
  import type { Asset } from "@shadowcat/types";
  import LevelsEditor from "./LevelsEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let assetList = $state<Asset[]>([]);

  /**
   * Refetches the world's image assets (filtered to `image/*` content types) into `assetList`,
   * feeding the background-picker snippet. Called once at mount and on every `AssetChanged`
   * broadcast, via the `$effect` below.
   * @returns Nothing; assigns the component's own `assetList` `$state`.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the `$effect` below
   * refreshAssets();
   * ```
   */
  function refreshAssets(): void {
    void listAssets(ctx.world).then((a) => {
      assetList = a.filter((x) => x.content_type.startsWith("image/"));
      ctx.assets.reconcile(a);
    });
  }
  $effect(() => {
    refreshAssets();
    return ctx.onAssetChanged(refreshAssets);
  });

  /** The scene id whose background picker is currently open, or `null` when none is. */
  let pickerOpenFor = $state<string | null>(null);
  /** The scene id whose levels editor is currently open, or `null` when none is. */
  let levelsEditorFor = $state<string | null>(null);

  // Reactive bridge (mandatory): register a dependency on the doc store so the list re-renders on
  // create/activate and the viewed/active badges track edits.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const scenes = $derived.by((): WireDocument[] => {
    subscribe();
    return queryScenesInCreationOrder(ctx.documents);
  });
  const ws = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("world-settings")[0];
  });
  const activeSceneId = $derived.by((): string | null => {
    return (ws?.engine as WorldSettingsEngine | undefined)?.activeScene ?? null;
  });
  // The GM's own rendered scene (roam or followed active). Reading the getter tracks the doc store
  // (via subscribe above) + the session's gmViewedScene state.
  const viewedSceneId = $derived.by((): string | null => {
    subscribe();
    return ctx.viewedSceneId;
  });
  const roaming = $derived(viewedSceneId !== null && viewedSceneId !== activeSceneId);

  /**
   * The scene's background asset id, if any — feeds the list row's thumbnail `<img>` src.
   * @param scene The scene document to read `engine.background` from.
   * @returns The background asset id, or `null` if the scene has none.
   * @example
   * ```
   * declare const sceneDoc: WireDocument;
   * // private helper; not part of the public API
   * bgOf(sceneDoc);
   * ```
   */
  function bgOf(scene: WireDocument): string | null {
    return (scene.engine as SceneEngine | undefined)?.background ?? null;
  }

  /**
   * The scene's authored floors, if any — feeds `LevelsEditor`'s `levels` prop.
   * @param scene The scene document to read `engine.levels` from.
   * @returns The declared levels, or an empty array if the scene has none.
   * @example
   * ```
   * declare const sceneDoc: WireDocument;
   * // private helper; not part of the public API
   * levelsOf(sceneDoc);
   * ```
   */
  function levelsOf(scene: WireDocument): SceneLevel[] {
    return (scene.engine as SceneEngine | undefined)?.levels ?? [];
  }

  /**
   * Writes a scene's whole `engine.levels` array, OCC-dispatched with the RAW current stored
   * value as `old` — mirrors `setBackground`'s convention.
   * @param scene The scene document to update.
   * @param next The whole updated levels array (see `LevelsEditor.onCommit`).
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * declare const scene: WireDocument;
   * declare const next: SceneLevel[];
   * // private helper; not part of the public API — invoked from LevelsEditor.onCommit
   * setLevels(scene, next);
   * ```
   */
  function setLevels(scene: WireDocument, next: SceneLevel[]): void {
    ctx.dispatchIntent([buildUpdate(scene.id, [{ path: "/engine/levels", old: levelsOf(scene), value: next }])]);
  }

  /**
   * **Activate** — sets the scene every player (and any non-roaming GM) renders, by updating the
   * world-settings document's `engine.activeScene`. Scope: EVERY connected client, not just this
   * one — distinct from `view` below, which is local to this client only. OCC pre-image is the
   * REAL current activeScene (or `null` when genuinely absent) — never a defaulted value. Silent
   * no-op if world-settings is absent (game-settings seeds it on the same GM Welcome, so this is
   * a narrow startup race, not a steady-state condition).
   * @param sceneId The scene document id to activate.
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * declare const sceneId: string;
   * // private helper; not part of the public API — invoked from a scene row's "activate" button
   * activate(sceneId);
   * ```
   */
  function activate(sceneId: string): void {
    if (!ws) return;
    const old = (ws.engine as WorldSettingsEngine | undefined)?.activeScene ?? null;
    ctx.dispatchIntent([buildUpdate(ws.id, [{ path: "/engine/activeScene", old, value: sceneId }])]);
  }

  /**
   * **Local view** (GM roam) — changes only THIS client's viewed scene, via
   * `ctx.setGmViewedScene`; every other player keeps rendering the world's `activeScene`,
   * unaffected. Distinct from `activate` above, which is world-wide.
   * @param sceneId The scene document id to view locally.
   * @returns Nothing; delegates to `ctx.setGmViewedScene`.
   * @example
   * ```
   * declare const sceneId: string;
   * // private helper; not part of the public API — invoked from a scene row's "view" button
   * view(sceneId);
   * ```
   */
  function view(sceneId: string): void {
    ctx.setGmViewedScene(sceneId);
  }
  /**
   * Stops local roaming and resumes following the world's `activeScene`, by clearing the GM's
   * viewed-scene override (`ctx.setGmViewedScene(null)`). Scope: this client only, same as
   * `view` above — the inverse of entering roam.
   * @returns Nothing; delegates to `ctx.setGmViewedScene`.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the roaming banner's button
   * followActive();
   * ```
   */
  function followActive(): void {
    ctx.setGmViewedScene(null);
  }

  /**
   * **Configure** — deep-links the game-settings panel to this scene's per-scene section.
   * Changes no document and no other client's view, unlike `activate`/`view` above: it only
   * selects the scene in `ctx.sceneSelection` (read by the game-settings panel to choose its
   * section) and opens that panel.
   * @param sceneId The scene document id to deep-link to.
   * @returns Nothing; side effects only (selection + panel open).
   * @example
   * ```
   * declare const sceneId: string;
   * // private helper; not part of the public API — invoked from a scene row's "configure" button
   * configure(sceneId);
   * ```
   */
  function configure(sceneId: string): void {
    ctx.sceneSelection.select(sceneId);
    ctx.panels.open("game-settings:panel");
  }

  /**
   * Creates a new, empty scene document in the current world. Does not activate or view it — a
   * GM must separately `activate`/`view` the new scene once it appears in the list.
   * @returns Nothing; dispatches a create intent as a side effect.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the "create" button
   * create();
   * ```
   */
  function create(): void {
    ctx.dispatchIntent([{ op: "create", doc: buildSceneDoc(ctx.world) }]);
  }

  /**
   * Sets (or clears, when `assetId` is `null`) a scene's `engine.background`, OCC-dispatched with
   * the RAW current stored value (via `bgOf`) as `old` — mirrors `activate()`'s convention.
   * @param scene The scene document to update.
   * @param assetId The new background asset id, or `null` to clear it.
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * declare const scene: WireDocument;
   * // private helper; not part of the public API — invoked from the background picker
   * setBackground(scene, "asset-1");
   * ```
   */
  function setBackground(scene: WireDocument, assetId: string | null): void {
    ctx.dispatchIntent([buildUpdate(scene.id, [{ path: "/engine/background", old: bgOf(scene), value: assetId }])]);
    pickerOpenFor = null;
  }
</script>

<section class="scene-browser" aria-label={t("sceneBrowser.title")} data-tour="scene-browser.panel">
  <h2 class="panel-title">{t("sceneBrowser.title")}</h2>
  {#if scenes.length > 1}
    <div class="roam-slot">
      {#if roaming}
        <p class="hint">
          {t("sceneBrowser.roaming")}
          <button type="button" onclick={followActive}>{t("sceneBrowser.followActive")}</button>
        </p>
      {/if}
    </div>
  {/if}
  <ul class="list" data-tour="scene-browser.list">
    {#each scenes as scene, i (scene.id)}
      <li class:active={scene.id === activeSceneId} class:viewed={scene.id === viewedSceneId}>
        <button
          type="button"
          class="thumb"
          aria-label={t("sceneBrowser.backgroundPicker")}
          onclick={() => (pickerOpenFor = pickerOpenFor === scene.id ? null : scene.id)}
        >
          {#if bgOf(scene)}
            <img src={ctx.assets.url(bgOf(scene)!)} alt="" />
          {:else}
            <span class="placeholder" aria-hidden="true"><Icon svg={ICONS.sceneBrowser} /></span>
          {/if}
        </button>
        {#if pickerOpenFor === scene.id}
          {@render assetPicker(bgOf(scene), (id) => setBackground(scene, id))}
        {/if}
        <span class="label">
          {t("sceneBrowser.sceneLabel", { n: i + 1 })}
          {#if scene.id === activeSceneId}<span class="badge">{t("sceneBrowser.activeBadge")}</span>{/if}
          {#if scene.id === viewedSceneId && scene.id !== activeSceneId}<span class="badge viewing">{t("sceneBrowser.viewingBadge")}</span>{/if}
        </span>
        <div class="actions" data-tour={i === 0 ? "scene-browser.actions" : undefined}>
          <button type="button" onclick={() => activate(scene.id)} disabled={!ws || scene.id === activeSceneId}>{t("sceneBrowser.activate")}</button>
          <button type="button" onclick={() => view(scene.id)}>{t("sceneBrowser.view")}</button>
          <button type="button" onclick={() => configure(scene.id)}>{t("sceneBrowser.configure")}</button>
          <button
            type="button"
            data-testid="levels-toggle"
            onclick={() => (levelsEditorFor = levelsEditorFor === scene.id ? null : scene.id)}
          >
            {t("levels.editorTitle")}
          </button>
        </div>
        {#if levelsEditorFor === scene.id}
          <LevelsEditor levels={levelsOf(scene)} onCommit={(next) => setLevels(scene, next)} />
        {/if}
      </li>
    {/each}
  </ul>
  <button type="button" class="create btn-primary" data-tour="scene-browser.create" onclick={create}>{t("sceneBrowser.create")}</button>
</section>

{#snippet assetPicker(selected: string | null, onPick: (id: string | null) => void)}
  <div class="picker">
    <button type="button" class="clear" onclick={() => onPick(null)}>{t("sceneBrowser.backgroundClear")}</button>
    {#each assetList as a (a.id)}
      <button type="button" aria-pressed={selected === a.id} title={a.original_name} onclick={() => onPick(a.id)}>
        <img src={ctx.assets.url(a.id)} alt={a.original_name} />
      </button>
    {/each}
  </div>
{/snippet}

<style lang="scss">
  .scene-browser {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    display: flex;
    align-items: center;
    gap: var(--gap-group);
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
    gap: var(--gap-group);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
  }
  .list li.viewed {
    border-color: var(--accent);
  }
  .thumb {
    width: 48px;
    height: 48px;
    flex: none;
    border: none;
    border-radius: var(--radius-1);
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }
  .thumb:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .thumb img {
    width: 48px;
    height: 48px;
    object-fit: cover;
    display: block;
  }
  .picker {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .picker button {
    padding: 0;
    border-radius: var(--radius-1);
  }
  .picker button.clear {
    padding: var(--space-1) var(--space-2);
    min-height: 44px;
  }
  .picker img {
    width: 48px;
    height: 48px;
    object-fit: cover;
    display: block;
  }
  .label {
    flex: 1 1 auto;
    min-width: 8ch;
    overflow-wrap: normal;
    color: var(--text-primary);
  }
  /* Reserves the roaming hint's height (its 44px button is the tallest child) so the list does not
   * shift when roaming starts or ends. */
  .roam-slot {
    min-height: 44px;
    display: flex;
    align-items: center;
  }
  .badge {
    margin-left: var(--space-1);
    padding: 0 var(--space-1);
    border-radius: var(--radius-1);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--font-size-caption);
  }
  /* The viewing chip is outlined so it reads as lesser than the filled Active chip. */
  .badge.viewing {
    background: transparent;
    border: 1px solid var(--accent);
    color: var(--accent);
  }
  .actions {
    display: flex;
    gap: var(--gap-group);
    flex-wrap: wrap;
  }
  .actions button,
  .create,
  .hint button {
    min-height: 44px;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-1);
  }
  .actions button {
    white-space: nowrap;
  }
  .actions button:focus-visible,
  .create:focus-visible,
  .hint button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
