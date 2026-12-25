<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import {
    getAppContext,
    createArrowGroup,
    Icon,
    ICONS,
    ContextMenu,
    RowMenuButton,
    createContextMenuTrigger,
    backupMenuItems,
    deleteMenuItems,
    sceneDisplayName,
    type ContextMenuItem,
    type ContextMenuRequest,
    type ContextMenuTrigger,
  } from "@shadowcat/ui-kit";
  import { buildSceneDoc, queryScenesInCreationOrder, listAssets, buildUpdate, boundsEditForPicture, type WireDocument, type WorldSettingsEngine, type SceneEngine } from "@shadowcat/core";
  import type { Asset } from "@shadowcat/types";

  /** The gesture handlers one scene row carries: the context-menu trigger plus the row's click (view) and double-click (activate). */
  type RowHandlers = ContextMenuTrigger & {
    /** Views the scene unless the click landed on a control marked `no-row-click`. */
    onclick: (e: MouseEvent) => void;
    /** Activates the scene unless the double-click landed on a control marked `no-row-click`. */
    ondblclick: (e: MouseEvent) => void;
  };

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
   * Opens the levels tool on a scene: the levels editor edits the scene this client views, so a
   * different scene is viewed first, then the tool is requested (which also opens the options panel).
   * @param sceneId The scene whose levels to edit.
   * @returns Nothing; views the scene and requests the tool as side effects.
   * @example
   * ```
   * declare const sceneId: string;
   * // private helper; not part of the public API — invoked from the "Levels…" menu entry
   * openLevels(sceneId);
   * ```
   */
  function openLevels(sceneId: string): void {
    if (sceneId !== viewedSceneId) view(sceneId);
    ctx.scene.requestTool("levels");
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
    const name = sceneDisplayName(scenes.find((s) => s.id === sceneId)?.name, scenes.findIndex((s) => s.id === sceneId), t);
    // The notice offers Undo only when a scene was active to go back to.
    ctx.notify(
      t("sceneBrowser.activated", { name }),
      "info",
      undefined,
      old === null ? undefined : { label: t("sceneBrowser.undo"), run: () => reactivate(old), key: "scene-activated" },
    );
  }

  /**
   * Makes the given scene the active one for everyone; the Undo button of the activation notice runs it.
   * The OCC pre-image is the scene active when the button is pressed, so a switch made in between is
   * overwritten on purpose. A scene deleted since the notice appeared is never made active.
   * @param sceneId The scene document id to make active.
   * @returns Nothing; dispatches an intent as a side effect.
   * @example
   * ```
   * declare const sceneId: string;
   * // private helper; not part of the public API — invoked from the activation notice's Undo button
   * reactivate(sceneId);
   * ```
   */
  function reactivate(sceneId: string): void {
    if (!ws || !scenes.some((s) => s.id === sceneId)) return;
    ctx.dispatchIntent([buildUpdate(ws.id, [{ path: "/engine/activeScene", old: activeSceneId, value: sceneId }])]);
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
   * Changes no document and no other client's view, unlike `activate`/`view` above: it selects
   * the scene in `ctx.sceneSelection` (read by the game-settings panel to choose its scene),
   * requests the `scene` category through `ctx.settingsNav`, and opens that panel.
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
    ctx.settingsNav.open("game-settings:panel", "scene");
    ctx.panels.open("game-settings:panel");
  }

  /**
   * Creates a new, empty scene document in the current world and marks it as the fresh row, which
   * scrolls into view and is highlighted for a moment, and a notice with a View button shows it
   * on this client. Does not activate it — a GM must separately `activate` the new scene.
   * @returns Nothing; dispatches a create intent as a side effect.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the "create" button
   * create();
   * ```
   */
  function create(): void {
    const doc = buildSceneDoc(ctx.world);
    freshSceneId = doc.id;
    // The new scene is last in creation order, so its list index is the count before the create. The
    // count is read before dispatching because the store applies the create optimistically at once.
    const index = scenes.length;
    ctx.dispatchIntent([{ op: "create", doc }]);
    ctx.notify(t("sceneBrowser.created", { name: sceneDisplayName(doc.name, index, t) }), "info", undefined, {
      label: t("sceneBrowser.view"),
      run: () => view(doc.id),
      key: "scene-created",
    });
  }

  /** The id of the scene just created, while its row is highlighted; `null` when none is. */
  let freshSceneId = $state<string | null>(null);
  /** How long the new row stays highlighted, in milliseconds. */
  const FRESH_HIGHLIGHT_MS = 2500;
  // Once the created scene's row exists, scroll it into view and clear the highlight after a pause.
  $effect(() => {
    const id = freshSceneId;
    // Reading `scenes` re-runs this when the created scene reaches the store.
    const row = id === null || !scenes.some((s) => s.id === id) ? undefined : [...(listEl?.children ?? [])].find((li) => (li as HTMLElement).dataset.sceneId === id);
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    const timer = setTimeout(() => (freshSceneId = null), FRESH_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  });

  /**
   * Sets (or clears, when `assetId` is `null`) a scene's `engine.background`, OCC-dispatched with
   * the RAW current stored value (via `bgOf`) as `old` — mirrors `activate()`'s convention.
   * A picked picture of known pixel size also rewrites `engine.bounds` to cover that picture on the scene's grid
   * (`boundsEditForPicture`) and removes `backgroundOffset` / `backgroundScale` (both are tuned to
   * the previous picture, and a leftover offset or scale would push the new one past the bounds),
   * all in the same update so the scene never shows the new picture under the old bounds.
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
    const changes: Parameters<typeof buildUpdate>[1] = [{ path: "/engine/background", old: bgOf(scene), value: assetId }];
    const picked = assetId === null ? undefined : assetList.find((a) => a.id === assetId);
    if (picked && picked.width && picked.height) {
      const eng = scene.engine as SceneEngine;
      changes.push(boundsEditForPicture(eng, picked.width, picked.height));
      if (eng.backgroundOffset != null) changes.push({ path: "/engine/backgroundOffset", old: eng.backgroundOffset, remove: true });
      if (eng.backgroundScale != null) changes.push({ path: "/engine/backgroundScale", old: eng.backgroundScale, remove: true });
    }
    ctx.dispatchIntent([buildUpdate(scene.id, changes)]);
    pickerOpenFor = null;
  }

  /** The open row menu, or `null` when none is. */
  let contextMenu = $state<ContextMenuRequest | null>(null);
  /** Per-image-URL load outcome; a URL with no entry is still loading. */
  let thumbStatus = $state<Record<string, "loaded" | "error">>({});
  /** Per-scene retry counter appended to the thumbnail URL, so a retry requests the image again. */
  let thumbBust = $state<Record<string, number>>({});
  /** Handlers per scene id; a row keeps one trigger so its long-press timer survives re-renders. */
  const rowHandlerCache = new Map<string, RowHandlers>();

  /** Whether this client may activate a scene (GM with world settings present). */
  const canActivate = $derived(ctx.role === "gm" && !!ws);

  /**
   * The URL a scene's thumbnail loads from: the background asset URL plus the retry counter.
   * @param scene The scene document.
   * @returns The image URL, or `null` when the scene has no background.
   * @example
   * ```
   * declare const sceneDoc: WireDocument;
   * // private helper; not part of the public API
   * thumbSrc(sceneDoc);
   * ```
   */
  function thumbSrc(scene: WireDocument): string | null {
    const bg = bgOf(scene);
    if (!bg) return null;
    const base = ctx.assets.url(bg);
    const n = thumbBust[scene.id] ?? 0;
    return n === 0 ? base : base + (base.includes("?") ? "&" : "?") + "retry=" + n;
  }

  /**
   * The load state of a thumbnail URL.
   * @param src The thumbnail URL, or `null` for a scene with no background.
   * @returns `none` with no URL, `loading` until the image reports an outcome, else that outcome.
   * @example
   * ```
   * // private helper; not part of the public API
   * thumbState(null);
   * ```
   */
  function thumbState(src: string | null): "none" | "loading" | "loaded" | "error" {
    if (!src) return "none";
    return thumbStatus[src] ?? "loading";
  }

  /**
   * Reloads a scene's thumbnail by bumping its cache key.
   * @param sceneId The scene whose thumbnail failed.
   * @returns Nothing; changes the scene's thumbnail URL.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the error tile's Retry button
   * retryThumb("scene-1");
   * ```
   */
  function retryThumb(sceneId: string): void {
    thumbBust[sceneId] = (thumbBust[sceneId] ?? 0) + 1;
  }

  /**
   * The row menu's entries for one scene. Activate turns into a disabled "Already active" entry
   * for the active scene.
   * @param sceneId The scene the menu acts on.
   * @returns The items in menu order.
   * @example
   * ```
   * // private helper; not part of the public API
   * menuItems("scene-1");
   * ```
   */
  function menuItems(sceneId: string): ContextMenuItem[] {
    const isActive = sceneId === activeSceneId;
    const scene = scenes.find((s) => s.id === sceneId);
    return [
      {
        id: "activate",
        labelKey: isActive ? "sceneBrowser.alreadyActive" : "sceneBrowser.activate",
        disabled: isActive || !canActivate,
        action: () => activate(sceneId),
      },
      { id: "view", labelKey: "sceneBrowser.view", action: () => view(sceneId) },
      { id: "configure", labelKey: "sceneBrowser.configure", action: () => configure(sceneId) },
      { id: "background", labelKey: "sceneBrowser.backgroundMenu", action: () => (pickerOpenFor = pickerOpenFor === sceneId ? null : sceneId) },
      { id: "levels", labelKey: "sceneBrowser.levelsMenu", action: () => openLevels(sceneId) },
      ...(scene ? [...backupMenuItems(ctx, scene), ...deleteMenuItems(ctx, scene)] : []),
    ];
  }

  /**
   * Whether an event came from a control inside a row that handles its own click.
   * @param e The click or double-click event.
   * @returns `true` when the row's own handler must ignore the event.
   * @example
   * ```
   * declare const e: MouseEvent;
   * // private helper; not part of the public API
   * fromOwnControl(e);
   * ```
   */
  function fromOwnControl(e: MouseEvent): boolean {
    return e.target instanceof Element && e.target.closest(".no-row-click") !== null;
  }

  /**
   * The cached gesture handlers for one scene row: right-click and long press open the menu, a
   * click views the scene unless it is already the viewed one, a double-click activates it (GM only).
   * @param sceneId The row's scene id.
   * @returns The handlers to spread onto the row element.
   * @example
   * ```
   * // private helper; not part of the public API
   * rowHandlers("scene-1");
   * ```
   */
  function rowHandlers(sceneId: string): RowHandlers {
    let handlers = rowHandlerCache.get(sceneId);
    if (!handlers) {
      const trigger = createContextMenuTrigger({
        getItems: () => menuItems(sceneId),
        onOpen: (request) => (contextMenu = request),
      });
      handlers = {
        ...trigger,
        onclick: (e) => {
          if (fromOwnControl(e) || sceneId === viewedSceneId) return;
          view(sceneId);
        },
        ondblclick: (e) => {
          if (fromOwnControl(e) || ctx.role !== "gm") return;
          activate(sceneId);
        },
      };
      rowHandlerCache.set(sceneId, handlers);
    }
    return handlers;
  }

  /** The row list element, for the arrow-key group. */
  let listEl = $state<HTMLElement | null>(null);
  // The row list is one Tab stop: arrow keys move between the rows' name buttons.
  $effect(() => {
    const list = listEl;
    if (list === null) return;
    return createArrowGroup({ getItems: () => [...list.querySelectorAll<HTMLElement>(".row > .name")], orientation: "vertical" }).attach(list);
  });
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
  <ul class="list" data-tour="scene-browser.list" bind:this={listEl}>
    {#each scenes as scene, i (scene.id)}
      {@const src = thumbSrc(scene)}
      {@const status = thumbState(src)}
      <li data-scene-id={scene.id} class:active={scene.id === activeSceneId} class:viewed={scene.id === viewedSceneId} class:fresh={scene.id === freshSceneId}>
        <div class="row" {...rowHandlers(scene.id)}>
          <div class="thumb" aria-busy={status === "loading" ? "true" : undefined}>
            {#if src}
              <img
                {src}
                alt=""
                class:hidden={status !== "loaded"}
                onload={() => (thumbStatus[src] = "loaded")}
                onerror={() => (thumbStatus[src] = "error")}
              />
            {/if}
            {#if status === "error"}
              <button type="button" class="retry no-row-click btn-ghost" aria-label={t("sceneBrowser.retry")} title={t("sceneBrowser.retry")} onclick={() => retryThumb(scene.id)}>
                <Icon svg={ICONS.warning} />
              </button>
            {:else if status !== "loaded"}
              <span class="placeholder" aria-hidden="true"><Icon svg={status === "loading" ? ICONS.image : ICONS.sceneBrowser} /></span>
              {#if status === "loading"}<span class="spinner" aria-hidden="true"></span>{/if}
            {/if}
          </div>
          <button type="button" class="name btn-ghost">
            <span class="label">{sceneDisplayName(scene.name, i, t)}</span>
            {#if scene.id === activeSceneId}<span class="badge">{t("sceneBrowser.activeBadge")}</span>{/if}
            {#if scene.id === viewedSceneId && scene.id !== activeSceneId}<span class="badge viewing">{t("sceneBrowser.viewingBadge")}</span>{/if}
          </button>
          <span class="menu-slot no-row-click" data-tour={i === 0 ? "scene-browser.actions" : undefined}>
            <RowMenuButton getItems={() => menuItems(scene.id)} label={t("sceneBrowser.actions")} onOpen={(request) => (contextMenu = request)} />
          </span>
        </div>
        {#if pickerOpenFor === scene.id}
          {@render assetPicker(bgOf(scene), (id) => setBackground(scene, id))}
        {/if}
      </li>
    {/each}
  </ul>
  <button type="button" class="create btn-primary" data-tour="scene-browser.create" onclick={create}>{t("sceneBrowser.create")}</button>
  {#if contextMenu}
    <ContextMenu items={contextMenu.items} x={contextMenu.x} y={contextMenu.y} onClose={() => (contextMenu = null)} />
  {/if}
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
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
  }
  .list li.viewed {
    border-color: var(--accent);
  }
  /* The just-created row: a filled accent ring, shown without motion. */
  .list li.fresh {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    cursor: pointer;
    // A held touch opens the row menu, so the browser's own callout must not claim the gesture.
    -webkit-touch-callout: none;
  }
  @media (hover: hover) and (pointer: fine) {
    .row:hover {
      background: var(--surface-base);
    }
  }
  .thumb {
    position: relative;
    width: 48px;
    height: 48px;
    flex: none;
    border-radius: var(--radius-1);
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .thumb img {
    width: 48px;
    height: 48px;
    object-fit: cover;
    display: block;
  }
  .thumb img.hidden {
    display: none;
  }
  .retry {
    width: 100%;
    height: 100%;
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    color: var(--danger);
    cursor: pointer;
  }
  .retry:focus-visible,
  .name:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .spinner {
    position: absolute;
    right: 2px;
    bottom: 2px;
    width: 14px;
    height: 14px;
    box-sizing: border-box;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
  }
  @keyframes sc-scene-thumb-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-reduced-motion])) .spinner {
      animation: sc-scene-thumb-spin 0.8s linear infinite;
    }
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
  .name {
    flex: 1 1 auto;
    min-width: 8ch;
    min-height: var(--input-height-coarse);
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-1);
    text-align: left;
    color: var(--text-primary);
  }
  .menu-slot {
    flex: none;
    display: flex;
  }
  /* Reserves the roaming hint's height (its 44px button is the tallest child) so the list does not
   * shift when roaming starts or ends. */
  .roam-slot {
    min-height: 44px;
    display: flex;
    align-items: center;
  }
  .badge {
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
  .create,
  .hint button {
    min-height: 44px;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-1);
  }
  .create:focus-visible,
  .hint button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
