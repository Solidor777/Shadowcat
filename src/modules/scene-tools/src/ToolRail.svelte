<script lang="ts">
  import { onDestroy } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, sizeClass, Icon, ICONS, longPressLabel, type IconName } from "@shadowcat/ui-kit";
  import { resolveSceneSettings, sessionFreezes, SessionPausedError, ownerFloorApplies, buildUpdate, SCENE_TOOL_CONTRACT, type WireDocument, type TokenEngine, type SceneEngine, type SceneToolMeta } from "@shadowcat/core";
  import { ToolController, type HostToolContext, type ToolId, type ViewedLevelBand } from "./controller.svelte";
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

  /** `gmOnly` marks a tool that AUTHORS scene content (creates or edits a document other
   * than a token's own position). The three ungated tools each go through a path the server
   * already polices for a non-GM — but select/move does NOT go through the same path for every
   * role: `commitMoves` branches on `ctx.role`. A GM writes
   * `/engine/x,y` directly via `dispatchIntent` — an ordinary permission-checked `Update`, with
   * NO movement gate at all, since `Room::publish`'s non-GM position-refusal block
   * does not apply to a GM's own write. A non-GM's move is
   * request-only and never writes `/engine/x,y` directly: per selected token, `Pathfind` then
   * `MoveRequest` → `execute_move`'s per-cell wall/mask/footprint gate — the same mechanism the
   * measure tool's `commitRoute` uses. Measure previews via the per-requester-masked `Pathfind`
   * and commits a route the same request-only way (`MoveRequest`/`execute_move`); ping is the
   * rate-limited per-user relay.
   *
   * `place` in particular MUST stay `gmOnly`, for a reason that is not fully visible from this
   * file: `Room::publish`'s `Create` gate authorizes a
   * placed token's CENTER cell against the requester's visibility mask (matching
   * `movement_restriction` — no check at all under `Unrestricted`) but NEVER checks walls: a
   * placement is a single point, not a traversal, so there is no `line_traversal`/supercover call
   * to run a wall test against. A `Create` can
   * therefore still place a token behind/through a wall the
   * movement gate would otherwise block. The other server-side check on a player `Create` is
   * `apply_intent`'s `core:create` world-capability grant, which is world-CONFIGURABLE —
   * fail-closed by default, but a world that granted it would have a real wall-bypass placement
   * hole if this tool were ungated. Ungating an authoring tool therefore requires checking what
   * gates its op KIND, not just that some gate exists on the path. */
  const tools: {
    /** The tool id, passed to `controller.toggle`. */
    id: ToolId;
    /** The button's accessible name and tooltip (already localized via `t`). */
    label: string;
    /** The short name printed under the icon on a touch screen (already localized via `t`). */
    short: string;
    /** The curated icon the button shows in place of text. */
    icon: IconName;
    /** Whether the tool authors content and must therefore hide from non-GMs (see the doc
     * comment above this array for the per-tool rationale). */
    gmOnly: boolean;
  }[] = [
    { id: "select", label: t("tools.select"), short: t("tools.selectShort"), icon: "select", gmOnly: false },
    { id: "place", label: t("tools.place"), short: t("tools.placeShort"), icon: "place", gmOnly: true },
    { id: "draw", label: t("tools.draw"), short: t("tools.draw"), icon: "draw", gmOnly: true },
    { id: "template", label: t("tools.template"), short: t("tools.templateShort"), icon: "template", gmOnly: true },
    { id: "measure", label: t("tools.measure"), short: t("tools.measureShort"), icon: "measure", gmOnly: false },
    { id: "ping", label: t("tools.ping"), short: t("tools.ping"), icon: "ping", gmOnly: false },
    { id: "wall", label: t("tools.wall"), short: t("tools.wall"), icon: "wall", gmOnly: true },
    { id: "region", label: t("tools.region"), short: t("tools.region"), icon: "region", gmOnly: true },
    { id: "light", label: t("tools.light"), short: t("tools.light"), icon: "light", gmOnly: true },
  ];
  const visibleTools = tools.filter((tool) => isGm || !tool.gmOnly);
  // Speak-as + emote affordance gate: exactly one token selected and the current user may
  // plausibly act as it (GM, or the effective owner) — advisory only, mirroring the
  // client-side offer/server-reauthorizes split (the server enforces both `SendMessage`'s
  // `actor_owner` and the emote relay's effective-ownership gate). Reuses the subscriber
  // bridge already established above for `activeScene`/`snapToGrid`.
  const selectedSingleToken = $derived.by((): WireDocument | null => {
    subscribe();
    const ids = ctx.tokenSelection.ids;
    if (ids.size !== 1) return null;
    const [id] = ids;
    return ctx.documents.get(id) ?? null;
  });
  const canActAsSelected = $derived.by((): boolean => {
    subscribe();
    const tok = selectedSingleToken;
    if (!tok) return false;
    return ctx.role === "gm" || ownerFloorApplies(tok, ctx.selfId, ctx.documents);
  });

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
    const sceneId = ctx.viewedSceneId;
    if (sceneId === null) return [];
    return ctx.documents
      .query("token")
      .filter((tok) => tok.parent_id === sceneId && ownerFloorApplies(tok, ctx.selfId, ctx.documents));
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

  /** The palette's stock emote glyphs — every entry well under the server's per-emote byte
   * cap (16 bytes covers 1–4 emoji graphemes), so a palette click can never silent-drop. */
  const emoteChoices = ["😀", "😂", "😮", "😢", "😡", "👍", "❤️", "🎉", "🔥", "⚔️"];
  /** The free-input emote draft, cleared after a successful send. */
  let emoteDraft = $state("");
  /** Byte length of `s` (UTF-8) — the unit the server's emote bound is stated in.
   * @param s The emote draft to measure.
   * @returns The UTF-8 byte length of `s`.
   * @example
   * ```
   * emoteByteLength("😀"); // 4
   * ```
   */
  function emoteByteLength(s: string): number {
    return new TextEncoder().encode(s).length;
  }
  /** The draft is sendable when it is non-blank and within the server's byte bound —
   * client-advisory, so an over-long draft can't vanish into the server's silent drop. */
  const emoteDraftSendable = $derived(emoteDraft.trim() !== "" && emoteByteLength(emoteDraft.trim()) <= 16);

  /** Send an emote over the currently selected token (a no-op without an effectively-owned
   * selection — `canActAsSelected` guards the call sites). The server relays it back to all
   * members (incl. us), so the local overlay arrives via the emote listener like any other.
   * @param emote The emote glyph(s) to send.
   * @example
   * ```
   * // internal; wired to the emote palette buttons
   * sendEmoteAsSelected("😀");
   * ```
   */
  function sendEmoteAsSelected(emote: string): void {
    const tok = selectedSingleToken;
    if (!tok || !canActAsSelected) return;
    ctx.sendEmote(tok.id, emote);
  }

  /** Send the free-input draft and clear it (guarded by `emoteDraftSendable`).
   * @example
   * ```
   * // internal; wired to the emote send button
   * sendEmoteDraft();
   * ```
   */
  function sendEmoteDraft(): void {
    const draft = emoteDraft.trim();
    if (!emoteDraftSendable) return;
    sendEmoteAsSelected(draft);
    emoteDraft = "";
  }

</script>


<div class="tool-rail" class:compact role="toolbar" aria-label={t("tools.title")} data-tour="scene-tools.rail">
  {#each visibleTools as tool (tool.id)}
    <button
      type="button"
      class="tool icon-only"
      class:with-name={showNames}
      aria-pressed={controller.active === tool.id}
      data-testid="tool-{tool.id}"
      data-tour="scene-tools.{tool.id}"
      data-moves-frozen={movesFrozen && MOVE_TOOLS.includes(tool.id) ? "true" : undefined}
      aria-label={tool.label}
      title={movesFrozen && MOVE_TOOLS.includes(tool.id) ? `${tool.label}: ${t("tools.paused")}` : tool.label}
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
      aria-label={`${t("tools.snapMode")}: ${snapModeLabel(ctx.snapModePreference.mode)}`}
      title={`${t("tools.snapMode")}: ${snapModeLabel(ctx.snapModePreference.mode)}`}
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
       tokens on the viewed scene; disabled while the viewer owns none there. -->
  <button
    type="button"
    class="tool icon-only"
    disabled={ownedTokens.length === 0}
    aria-label={t("tools.panToOwnedTokens")}
    data-testid="pan-to-owned"
    title={t("tools.panToOwnedTokens")}
    onclick={panToOwnedTokens}
  >
    <Icon svg={ICONS.panToOwned} />
  </button>

  <div class="divider" role="separator" data-testid="emote-divider"></div>

  <!-- The emote palette is always rendered but disabled without a selection the user
       effectively owns (client-advisory; the server re-authorizes the relay). -->
  <div class="controls emote-palette" role="group" aria-label={t("tools.emote")}>
    {#each emoteChoices as emoji, i (emoji)}
      <button
        type="button"
        class="tool icon-only"
        disabled={!canActAsSelected}
        data-testid="emote-{i}"
        title={emoji}
        onclick={() => sendEmoteAsSelected(emoji)}
      >
        {emoji}
      </button>
    {/each}
    <input
      type="text"
      data-testid="emote-input"
      aria-label={t("tools.emoteCustom")}
      placeholder={t("tools.emoteCustom")}
      disabled={!canActAsSelected}
      bind:value={emoteDraft}
    />
    <button
      type="button"
      class="tool icon-only"
      data-testid="emote-send"
      disabled={!canActAsSelected || !emoteDraftSendable}
      aria-label={t("tools.emoteSend")}
      title={t("tools.emoteSend")}
      onclick={sendEmoteDraft}
    >
      <Icon svg={ICONS.send} />
    </button>
  </div>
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
  /* Separates the emote group from the tool buttons: a line across the vertical rail. */
  .divider {
    align-self: stretch;
    border-top: 1px solid var(--border);
  }
  .tool:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .controls {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  .controls :global(.sc-select),
  .controls input {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;

    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  @media (pointer: fine) {
    .controls :global(.sc-select),
    .controls input {
      min-height: 32px;
    }
  }
  /* Every button in the active tool's controls (add and remove rows included) meets the touch
   * target floor; the remove buttons carry a single glyph and would otherwise be narrow. */
  .controls button {
    min-height: var(--input-height-coarse);
    min-width: var(--input-height-coarse);
    box-sizing: border-box;
  }
  .hint {
    flex-basis: 100%;
    overflow-wrap: anywhere;
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
  /* The paused note is a direct child of the rail. A full-width basis would shrink every tool
   * button in the compact row, so it takes its content width up to a readable cap and wraps there. */
  .tool-rail > .hint {
    flex: 0 0 auto;
    max-width: 14rem;
  }

  /* Emote palette: a wrapping row of glyph buttons plus the free input. */
  .emote-palette {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
  }
  .emote-palette input {
    min-width: 0;
    width: 8rem;
    max-width: 100%; /* the vertical rail is narrower than 8rem; fit it rather than overflow */
    box-sizing: border-box;
  }

  /* Compact bottom strip: lay tools out horizontally with overflow scroll
   * instead of a vertical column; the active-tool controls follow suit. */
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
  .tool-rail.compact > .divider {
    align-self: stretch;
    border-top: 0;
    border-left: 1px solid var(--border);
  }
  .tool-rail.compact .controls {
    flex-direction: row;
    align-items: center;
  }
</style>
