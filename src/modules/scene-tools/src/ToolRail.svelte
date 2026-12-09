<script lang="ts">
  import { onDestroy } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, sizeClass, escapeCoordinator, ESCAPE_PRIORITY, createArrowGroup, scrollFade, Icon, ICONS, longPressLabel, ownedTokenIds, disabledReason, type IconName } from "@shadowcat/ui-kit";
  import { resolveSceneSettings, sessionFreezes, SessionPausedError, ownerFloorApplies, buildUpdate, SCENE_TOOL_CONTRACT, type WireDocument, type TokenEngine, type SceneEngine, type SceneToolMeta } from "@shadowcat/core";
  import { ToolController, toolAllowed, type HostToolContext, type ToolId, type ViewedLevelBand } from "./controller.svelte";
  import { portalTokens } from "./portal-use";
  import type { SnapMode } from "@shadowcat/render";
  import { toolControllerHost } from "./toolControllerHost.svelte";
  import { toolLabelsPreference } from "./toolLabels.svelte";

  const ctx = getAppContext();

  /**
   * Resolves the `SceneLevel` `ctx.viewedLevel` names on the viewed scene, or `null` (no scene,
   * no viewed level, or the level id no longer names a declared level).
   * @returns The resolved `SceneLevel`, or `null`.
   * @example
   * ```
   * // private helper; not part of the public API — read by viewedLevelBand/viewedLevelBottom
   * resolvedViewedLevel();
   * ```
   */
  function resolvedViewedLevel(): ViewedLevelBand | null {
    const sceneId = ctx.viewedSceneId;
    const level = ctx.viewedLevel;
    if (sceneId === null || level === null) return null;
    const scene = ctx.documents.query("scene").find((s) => s.id === sceneId);
    const levels = (scene?.engine as SceneEngine | undefined)?.levels ?? [];
    const found = levels.find((l) => l.id === level);
    return found ? { bottom: found.bottom, top: found.top } : null;
  }

  // The controller is fixed per ToolRail instance; capturing the context once is intended.
  // `satisfies HostToolContext` makes every AppContext-supplied ToolContext member mandatory
  // here, so a seam the host has can never be left out of this literal without a type error.
  // The two viewedLevel* fields below are ToolContext-only (no AppContext counterpart), so they
  // sit OUTSIDE this checked literal — spread in below — rather than widening the check itself.
  const hostToolContext = {
    scene: ctx.scene,
    actorSelection: ctx.actorSelection,
    tokenSelection: ctx.tokenSelection,
    dispatchIntent: ctx.dispatchIntent,
    documents: ctx.documents,
    assets: ctx.assets,
    world: ctx.world,
    role: ctx.role,
    sendPing: ctx.sendPing,
    shareRuler: ctx.shareRuler,
    sendRulerUpdate: ctx.sendRulerUpdate,
    pathfind: ctx.pathfind,
    moveRequest: ctx.moveRequest,
    toggleDoor: ctx.toggleDoor,
    notify: ctx.notify,
    selfId: ctx.selfId,
    combat: ctx.combat,
    viewedSceneId: () => ctx.viewedSceneId,
    footprints: () => ctx.footprints,
    t: ctx.t,
    setGmViewedScene: ctx.setGmViewedScene,
  } satisfies HostToolContext;
  const controller = new ToolController({
    ...hostToolContext,
    viewedLevelBand: () => resolvedViewedLevel(),
    viewedLevelBottom: () => resolvedViewedLevel()?.bottom ?? null,
    movesFrozen: () => movesFrozen,
  });
  // Other modules turn a tool on by id through the scene bridge; the options panel opens so the
  // requested tool's options show.
  $effect(() =>
    ctx.scene.onToolRequest((id) => {
      const ok = controller.requestTool(id);
      if (ok) ctx.panels.open("scene-tools:options");
      return ok;
    }),
  );
  // Escape cancels the grid edit mode. The rail owns the registration so it holds while the options
  // panel is closed; the TOOL band loses to any open menu, dialog or popover.
  $effect(() => {
    if (controller.active !== "grid") return;
    return escapeCoordinator.register(ESCAPE_PRIORITY.TOOL, () => controller.cancelGrid());
  });
  // The options and inspector panels render this controller's state; they read it from the host.
  toolControllerHost.current = controller;
  // The rail's unmount (a world session ending included) deactivates the active tool, so a live
  // shared ruler's keepalive timer stops with it.
  onDestroy(() => {
    controller.release();
    if (toolControllerHost.current === controller) toolControllerHost.current = null;
  });
  const t = ctx.t;
  // Authoring is GM-gated (the server is authoritative; this hides the controls).
  // Gating is PER TOOL, not per component: the controller is constructed for every user so
  // a player has an active tool at all — without one, a canvas drag falls through to camera pan.
  const isGm = ctx.role === "gm";

  // Compact: the rail renders as a horizontal bottom strip (core-ui repositions
  // it into the compact grid's bottom row); expanded: a vertical side rail.
  const compact = $derived(sizeClass() === "compact");

  // Whether the primary pointer is coarse (touch). Read at mount from `matchMedia` and kept live by
  // its change event; a runtime without `matchMedia` reads as a fine pointer.
  const coarseQuery = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
  let coarse = $state(coarseQuery?.matches ?? false);
  /** Re-reads whether the primary pointer is coarse when the media query flips.
   * @example
   * ```ts
   * onCoarseChange();
   * ```
   */
  const onCoarseChange = (): void => {
    coarse = coarseQuery?.matches ?? false;
  };
  coarseQuery?.addEventListener("change", onCoarseChange);
  onDestroy(() => coarseQuery?.removeEventListener("change", onCoarseChange));
  // On a coarse pointer the `"names"` choice prints a short name under each tool icon and the
  // `"hold"` choice shows the name while a finger rests on the icon; a fine pointer has the
  // `title` tooltip and gets neither.
  const showNames = $derived(coarse && toolLabelsPreference.labels === "names");
  const holdNames = $derived(coarse && toolLabelsPreference.labels === "hold");

  /** The parameters of the `holdName` action. */
  interface HoldNameParams {
    /** The translated name shown on hold. */
    label: string;
    /** Whether the hold behaviour is active. */
    enabled: boolean;
  }

  /**
   * Applies `longPressLabel` to a tool button only while `enabled`, so the hold choice can switch
   * on and off without remounting the button.
   * @param node The tool button.
   * @param params The action parameters.
   * @param params.label The translated name to show on hold.
   * @param params.enabled Whether the hold behaviour is on.
   * @returns The action's `update` and `destroy` hooks.
   * @example
   * ```ts
   * const action = holdName(document.createElement("button"), { label: "Pan", enabled: true });
   * action.destroy();
   * ```
   */
  function holdName(node: HTMLElement, params: HoldNameParams) {
    let inner = params.enabled ? longPressLabel(node, { label: params.label }) : null;
    return {
      update(next: HoldNameParams): void {
        if (next.enabled && inner === null) inner = longPressLabel(node, { label: next.label });
        else if (!next.enabled && inner !== null) {
          inner.destroy();
          inner = null;
        } else inner?.update({ label: next.label });
      },
      destroy(): void {
        inner?.destroy();
      },
    };
  }

  // Reactive subscription mirrors GameSettingsPanel's registry-seed pattern: calling
  // subscribe() inside each $derived.by registers a reactive dependency on the document
  // store so the snap toggle re-resolves as the active scene's doc changes.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const activeScene = $derived.by((): WireDocument | undefined => {
    subscribe();
    const vsid = ctx.viewedSceneId;
    return vsid ? ctx.documents.get(vsid) : undefined;
  });
  const snapToGrid = $derived.by((): boolean => {
    subscribe();
    return resolveSceneSettings(activeScene, ctx.documents).snapToGrid;
  });
  // The whole-session pause freezes a non-GM's token movement. The select and measure tools stay
  // usable (selection, doors, route previews); their move commits are what the controller
  // refuses, and their tooltip says why.
  const movesFrozen = $derived.by((): boolean => {
    subscribe();
    return sessionFreezes(ctx.documents, ctx.role);
  });
  /** The tools whose gestures commit token movement. */
  const MOVE_TOOLS: readonly ToolId[] = ["select", "measure"];

  // Contributed scene tools (SCENE_TOOL_CONTRACT): contribution changes are NOT document-store
  // changes, so this needs its own `ctx.contributions.subscribe` bridge, separate from the
  // document-store `subscribe` above.
  const subscribeContributions = createSubscriber((update) => ctx.contributions.subscribe(update));
  const sceneTools = $derived.by((): SceneToolMeta[] => {
    subscribeContributions();
    return ctx.contributions
      .contributionsFor(SCENE_TOOL_CONTRACT)
      .map((c) => c.sceneTool)
      .filter((m): m is SceneToolMeta => m !== undefined);
  });

  /** GM-authored scene-level snap toggle: writes the engine-owned
   * `/engine/snapToGrid` field on the active scene document (shared, not local UI state).
   * No-op with no active scene.
   * @example
   * ```
   * toggleSnap();
   * ```
   */
  function toggleSnap(): void {
    const scene = activeScene;
    if (!scene) return;
    // Reads the RAW stored value (not the resolved/defaulted `snapToGrid`) for optimistic-
    // concurrency `old`: the server's field-level conflict check compares against the actual
    // stored value at this path, which is only `null` while the field is genuinely absent.
    // Mirrors `commitMoves`'s GM branch convention (`eng?.x ?? null`).
    const rawSnap = (scene.engine as {
      /** The raw stored snap flag; absent (not merely falsy) means "use the derived default". */
      snapToGrid?: boolean;
    } | undefined)?.snapToGrid ?? null;
    ctx.dispatchIntent([buildUpdate(scene.id, [{ path: "/engine/snapToGrid", old: rawSnap, value: !snapToGrid }])]);
  }

  /** The snap-mode button's icon for each mode. */
  const SNAP_MODE_ICON: Record<SnapMode, IconName> = { center: "snapCenter", vertex: "snapVertex", edge: "snapEdge" };

  /** The icon markup for a contributed scene tool: the curated icon its `SceneToolMeta.icon` names,
   * or the generic tool icon when it names none.
   * @param name The `SceneToolMeta.icon` identifier.
   * @returns The raw SVG markup.
   * @example
   * ```
   * contributedIcon("measure");
   * ```
   */
  function contributedIcon(name: string): string {
    return Object.hasOwn(ICONS, name) ? ICONS[name as IconName] : ICONS.tool;
  }

  /** The snap modes in the order the mode button cycles through them. */
  const SNAP_MODE_CYCLE: SnapMode[] = ["center", "vertex", "edge"];

  /** The mode button's visible label for `mode`.
   * @param mode The snap mode to label.
   * @returns The localized label.
   * @example
   * ```
   * snapModeLabel("edge");
   * ```
   */
  function snapModeLabel(mode: SnapMode): string {
    switch (mode) {
      case "vertex": return t("tools.snapModeVertex");
      case "edge": return t("tools.snapModeEdge");
      case "center": return t("tools.snapModeCenter");
    }
  }

  /** Advances the session's snap-MODE preference to the next mode in the cell-center, vertex,
   * edge cycle. Client-local session state (`ctx.snapModePreference`), never a document write —
   * unlike `toggleSnap` above, nothing here is shared with other clients; `Stage` observes
   * the preference and re-pushes it to the engine's `setSnapMode` chokepoint.
   * @example
   * ```
   * toggleSnapMode();
   * ```
   */
  function toggleSnapMode(): void {
    const next = (SNAP_MODE_CYCLE.indexOf(ctx.snapModePreference.mode) + 1) % SNAP_MODE_CYCLE.length;
    ctx.snapModePreference.set(SNAP_MODE_CYCLE[next]);
  }

  const tools: {
    /** The tool id, passed to `controller.toggle`. */
    id: ToolId;
    /** The button's accessible name and tooltip (already localized via `t`). */
    label: string;
    /** The short name printed under the icon on a touch screen (already localized via `t`). */
    short: string;
    /** The curated icon the button shows in place of text. */
    icon: IconName;
  }[] = [
    { id: "select", label: t("tools.select"), short: t("tools.selectShort"), icon: "select" },
    { id: "place", label: t("tools.place"), short: t("tools.placeShort"), icon: "place" },
    { id: "draw", label: t("tools.draw"), short: t("tools.draw"), icon: "draw" },
    { id: "template", label: t("tools.template"), short: t("tools.templateShort"), icon: "template" },
    { id: "measure", label: t("tools.measure"), short: t("tools.measureShort"), icon: "measure" },
    { id: "ping", label: t("tools.ping"), short: t("tools.ping"), icon: "ping" },
    { id: "wall", label: t("tools.wall"), short: t("tools.wall"), icon: "wall" },
    { id: "region", label: t("tools.region"), short: t("tools.region"), icon: "region" },
    { id: "light", label: t("tools.light"), short: t("tools.light"), icon: "light" },
    { id: "levels", label: t("tools.levels"), short: t("tools.levels"), icon: "levels" },
  ];
  /**
   * The accessible name of a built-in tool button. While the short name is printed on the button the
   * name leads with it (WCAG 2.5.3 Label in Name) and keeps the full label after it; otherwise the
   * full label alone.
   * @param tool The tool entry.
   * @param tool.label The full localized label.
   * @param tool.short The localized short name printed under the icon.
   * @returns The accessible name.
   * @example
   * ```ts
   * toolName({ label: "Template", short: "Area" });
   * ```
   */
  function toolName(tool: (typeof tools)[number]): string {
    return showNames && tool.short !== tool.label ? t("ui.labelWithValue", { label: tool.short, value: tool.label }) : tool.label;
  }
  /** The rail element, for the arrow-key group. */
  let railEl = $state<HTMLElement | null>(null);
  // The rail is one Tab stop; arrow keys move along it (down the column, or across the compact strip).
  $effect(() => {
    const rail = railEl;
    if (rail === null) return;
    return createArrowGroup({
      getItems: () => [...rail.querySelectorAll<HTMLElement>(":scope > button")],
      orientation: compact ? "horizontal" : "vertical",
      // A button that explains its unavailability on activation stays reachable by arrow keys
      // (WAI-ARIA Authoring Practices, Toolbar: disabled items may remain focusable for discovery).
      focusableWhenDisabled: (el) => el.hasAttribute("data-explains-disabled"),
    }).attach(rail);
  });
  const visibleTools = tools.filter((tool) => toolAllowed(tool.id, ctx.role));
  // "Use portal" affordance: the selected tokens that stand in a portal region and that this user
  // may plausibly act for (GM, or the effective owner). Advisory only, like `canActAsSelected`:
  // the server re-checks the token's stored membership and ownership before it re-offers.
  const portalTokenIds = $derived.by((): string[] => {
    subscribe();
    return portalTokens(ctx.tokenSelection.ids, ctx.documents).filter((id) => {
      const tok = ctx.documents.get(id);
      return tok !== undefined && (ctx.role === "gm" || ownerFloorApplies(tok, ctx.selfId, ctx.documents));
    });
  });

  /** Ask the server to re-offer the portal for every selected token that stands in one; a
   * refusal surfaces as a notification carrying the server's wording.
   * @example
   * ```
   * usePortal();
   * ```
   */
  function usePortal(): void {
    for (const id of portalTokenIds) {
      ctx.portal.open(id).catch((e: unknown) => {
        ctx.notify(e instanceof SessionPausedError ? t("intent.rejected.paused") : e instanceof Error ? e.message : String(e), "error");
      });
    }
  }

  /** The viewed scene's tokens this user effectively owns (`ownerFloorApplies`: direct owner, or
   * the linked actor's owner). The pan-to-owned button's subject and its enablement. */
  const ownedTokens = $derived.by((): WireDocument[] => {
    subscribe();
    return ownedTokenIds(ctx.documents, ctx.selfId, ctx.viewedSceneId)
      .map((id) => ctx.documents.get(id))
      .filter((tok): tok is WireDocument => tok !== undefined);
  });

  /** Pans the camera to the average position of the user's owned tokens on the viewed scene
   * (a token's `engine.x`/`engine.y` is its center). A no-op with none; the button is disabled
   * then.
   * @example
   * ```
   * // wired to the "center on my tokens" button
   * panToOwnedTokens();
   * ```
   */
  function panToOwnedTokens(): void {
    const owned = ownedTokens;
    if (owned.length === 0) return;
    let x = 0;
    let y = 0;
    for (const tok of owned) {
      const eng = tok.engine as TokenEngine;
      x += eng.x;
      y += eng.y;
    }
    ctx.scene.panToPoint(x / owned.length, y / owned.length);
  }
</script>

<div class="tool-rail" class:compact bind:this={railEl} use:scrollFade role="toolbar" aria-label={t("tools.title")} data-tour="scene-tools.rail">
  {#each visibleTools as tool (tool.id)}
    <button
      type="button"
      class="tool icon-only"
      class:with-name={showNames}
      aria-pressed={controller.active === tool.id}
      data-testid="tool-{tool.id}"
      data-tour="scene-tools.{tool.id}"
      data-moves-frozen={movesFrozen && MOVE_TOOLS.includes(tool.id) ? "true" : undefined}
      aria-label={toolName(tool)}
      title={movesFrozen && MOVE_TOOLS.includes(tool.id)
        ? t("ui.labelWithValue", { label: tool.label, value: t("tools.paused") })
        : tool.label}
      onclick={() => controller.toggle(tool.id)}
      use:holdName={{ label: tool.label, enabled: holdNames }}
    >
      <Icon svg={ICONS[tool.icon]} />
      {#if showNames}<span class="tool-name">{tool.short}</span>{/if}
    </button>
  {/each}

  <!-- The reason the move tools do nothing while the session is paused. The compact strip has
       room for the sentence; the vertical rail is too narrow for it, so it shows an icon chip
       whose accessible name and tooltip carry the sentence. -->
  {#if movesFrozen}
    {#if compact}
      <span class="hint" data-testid="moves-paused-note">{t("tools.paused")}</span>
    {:else}
      <span class="paused-chip" role="img" aria-label={t("tools.paused")} title={t("tools.paused")} data-testid="moves-paused-note">
        <Icon svg={ICONS.pause} />
      </span>
    {/if}
  {/if}

  {#each sceneTools as tool (tool.id)}
    <button
      type="button"
      class="tool icon-only"
      class:with-name={showNames}
      aria-pressed={controller.activeContributedId === tool.id}
      data-testid="scene-tool-{tool.id}"
      aria-label={t(tool.labelKey)}
      title={t(tool.labelKey)}
      onclick={() => controller.toggleContributed(tool)}
      use:holdName={{ label: t(tool.labelKey), enabled: holdNames }}
    >
      <Icon svg={contributedIcon(tool.icon)} />
      {#if showNames}<span class="tool-name">{t(tool.labelKey)}</span>{/if}
    </button>
  {/each}

  {#if portalTokenIds.length > 0}
    <button
      type="button"
      class="tool icon-only"
      data-testid="use-portal"
      aria-label={t("tools.usePortal")}
      title={t("tools.usePortal")}
      onclick={usePortal}
    >
      <Icon svg={ICONS.usePortal} />
    </button>
  {/if}

  <!-- Snap is a scene-document write (`/engine/snapToGrid`), i.e. authoring: GM-only. -->
  {#if isGm && activeScene}
    <button
      type="button"
      class="tool icon-only"
      aria-pressed={snapToGrid}
      data-testid="snap-toggle"
      aria-label={t("tools.snap")}
      title={t("tools.snap")}
      onclick={toggleSnap}
    >
      <Icon svg={ICONS.snap} />
    </button>
  {/if}

  <!-- Snap MODE (center, vertex or edge) steers only this client's own tool clicks, so it is
       client-local session state (`ctx.snapModePreference`), not a scene-document write;
       GM-only like the snap toggle beside it. -->
  {#if isGm && activeScene}
    <button
      type="button"
      class="tool icon-only"
      aria-pressed={ctx.snapModePreference.mode !== "center"}
      data-testid="snap-mode-toggle"
      aria-label={t("ui.labelWithValue", { label: t("tools.snapMode"), value: snapModeLabel(ctx.snapModePreference.mode) })}
      title={t("ui.labelWithValue", { label: t("tools.snapMode"), value: snapModeLabel(ctx.snapModePreference.mode) })}
      onclick={toggleSnapMode}
    >
      <Icon svg={ICONS[SNAP_MODE_ICON[ctx.snapModePreference.mode]]} />
    </button>
  {/if}

  <!-- The shared live ruler's toggle: client-local, per-user, OFF by default
       (`ctx.shareRuler`). Shown beside the measure tool's own controls, where the measure tool is
       active; never a document write. -->
  {#if controller.active === "measure"}
    <button
      type="button"
      class="tool icon-only"
      aria-pressed={ctx.shareRuler.enabled}
      aria-label={t("tools.shareRuler")}
      data-testid="share-ruler-toggle"
      title={t("tools.shareRuler")}
      onclick={() => ctx.shareRuler.set(!ctx.shareRuler.enabled)}
    >
      <Icon svg={ICONS.shareRuler} />
    </button>
  {/if}

  <!-- Camera shortcut for every role: centers on the average position of the viewer's own
       tokens on the viewed scene; unavailable (with a tap-to-read reason) while the viewer owns none there. -->
  <button
    type="button"
    class="tool icon-only"
    aria-label={t("tools.panToOwnedTokens")}
    data-testid="pan-to-owned"
    data-explains-disabled
    title={ownedTokens.length === 0
      ? t("ui.labelWithValue", { label: t("tools.panToOwnedTokens"), value: t("tools.panToOwnedTokensNone") })
      : t("tools.panToOwnedTokens")}
    use:disabledReason={{ disabled: ownedTokens.length === 0, reason: t("tools.panToOwnedTokensNone") }}
    onclick={panToOwnedTokens}
  >
    <Icon svg={ICONS.panToOwned} />
  </button>

  <!-- Fits the camera to the part of the map the viewer can see. -->
  <button
    type="button"
    class="tool icon-only"
    aria-label={t("tools.fit")}
    data-testid="fit-view"
    title={t("tools.fit")}
    onclick={() => ctx.scene.fitToVisible()}
  >
    <Icon svg={ICONS.fit} />
  </button>
</div>

<style lang="scss">
  .tool-rail {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .tool {
    /* Touch target floor (WCAG 2.5.5 / iOS HIG); the rail's own column width
     * (`Layout.svelte`'s `.layout` grid-template-columns) derives from this same
     * token so a tool button never gets clipped by its own containing cell. */
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    max-width: 100%;
    box-sizing: border-box;
    padding: var(--space-1);
    border-radius: var(--radius-1);
  }
  /* An icon-only tool button holds one centered icon; its name is the accessible label and the
   * tooltip. Text buttons in the active tool's controls keep the ordinary font size. */
  .tool.icon-only {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-size-icon);
  }
  /* A tool button that also carries its short name: icon above, name below. */
  .tool.with-name {
    flex-direction: column;
    gap: 0;
    padding-inline: 0; /* the rail column is one touch target wide; the name needs all of it */
  }
  .tool-name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--font-size-caption);
    line-height: 1.1;
  }
  /* The paused note as an icon chip in the vertical rail. */
  .paused-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    align-self: center;
    font-size: var(--font-size-icon);
    color: var(--text-muted);
  }
  .tool:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .hint {
    flex-basis: 100%;
    overflow-wrap: anywhere;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
  /* The paused note is a direct child of the rail. A full-width basis would shrink every tool
   * button in the compact row, so it takes its content width up to a readable cap and wraps there.
   * The cap keeps the sentence to two lines in the bundled UI font: two label-size lines fit the
   * touch-target height, a third would make the strip taller while paused. */
  .tool-rail > .hint {
    flex: 0 0 auto;
    max-width: 20rem;
  }

  /* Compact bottom strip: lay tools out horizontally with overflow scroll
   * instead of a vertical column. */
  .tool-rail.compact {
    flex-direction: row;
    flex-wrap: nowrap;
    align-items: center;
    overflow-x: auto;
  }
  /* A tool button in the scrolling strip keeps its natural width (the touch-target floor); shrinking
   * it would clip the icon, and the strip scrolls instead. */
  .tool-rail.compact > .tool {
    flex: 0 0 auto;
    white-space: nowrap;
  }
</style>
