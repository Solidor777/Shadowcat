<script lang="ts">
  import { untrack } from "svelte";
  import {
    getAppContext,
    sizeClass,
    createMenuKeyboard,
    confirmDialog,
    promptDialog,
    isValidLayoutName,
    MAX_LAYOUT_NAME_CHARS,
    MAX_NAMED_LAYOUTS,
    ContextMenu,
    RowMenuButton,
    PanelIcon,
    Icon,
    ICONS,
    createPanelNames,
    scrollFade,
    type ContextMenuRequest,
  } from "@shadowcat/ui-kit";

  const ctx = getAppContext();
  const t = ctx.t;
  const compact = $derived(sizeClass() === "compact");
  // Stable per-instance id (WAI-ARIA APG Menu Button pattern: the trigger's
  // `aria-controls` references the popup menu it owns).
  const menuId = $props.id();

  // Registered panels in metaMap order — already gmOnly-filtered by the bound
  // PanelsController (the host is the one place role filtering happens). `$state`-
  // backed on the bridge, so this unfreezes once the panel host binds and tracks
  // module install/uninstall.
  // Display names: a sheet shows its document's name (`PanelMeta.title`), every other panel its translated label.
  // The same resolver the panel host uses, so a launcher row and its window tab read alike.
  const nameOf = createPanelNames(() => ctx.panels.metaMap, t);
  const panels = $derived([...ctx.panels.metaMap.entries()].map(([id, meta]) => ({ id, meta })));

  /** The built-in launcher groups in display order; a panel's `PanelMeta.group` names one by `id`. */
  const GROUPS = [
    { id: "play", headingKey: "topbar.group.play" },
    { id: "content", headingKey: "topbar.group.content" },
    { id: "settings", headingKey: "topbar.group.settings" },
  ];
  // Each non-empty group with its panels (metaMap order within a group).
  const groups = $derived(
    GROUPS.map((g) => ({ ...g, items: panels.filter((p) => p.meta.group === g.id) })).filter((g) => g.items.length > 0),
  );
  // Panels with an absent or unknown group, listed after the groups.
  const ungrouped = $derived(panels.filter((p) => !GROUPS.some((g) => g.id === p.meta.group)));
  // Every panel in display order; a panel's position is its roving-focus index in `itemEls`.
  const ordered = $derived([...groups.flatMap((g) => g.items), ...ungrouped]);
  // The rendered blocks: each headed group, then one headingless block of ungrouped panels.
  const sections = $derived([
    ...groups.map((g) => ({ id: g.id, headingKey: g.headingKey as string | undefined, items: g.items })),
    ...(ungrouped.length > 0 ? [{ id: "ungrouped", headingKey: undefined as string | undefined, items: ungrouped }] : []),
  ]);
  const itemIndex = $derived(new Map(ordered.map((p, i) => [p.id, i])));

  // The saved layout names, read reactively through the bridge (`layouts.list` tracks every save and
  // removal made after the panel host binds).
  const layoutNames = $derived(ctx.panels.layouts.list());
  // The row menu of one saved layout while it is open.
  let contextMenu = $state<ContextMenuRequest | null>(null);

  let open = $state(false);
  let triggerEl: HTMLButtonElement;
  let itemEls: HTMLButtonElement[] = $state([]);

  /**
   * Opens the menu and resets `itemEls` so stale refs from a previous open
   * don't leak into the freshly-rendered list. Focus moves to the first item
   * only after Svelte finishes binding it (`queueMicrotask`, not
   * synchronously) — the item elements don't exist yet during this call.
   * @returns Nothing; opens the menu and schedules a focus move as side
   *   effects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the trigger's onclick/onkeydown
   * openMenu();
   * ```
   */
  function openMenu(): void {
    itemEls = [];
    open = true;
    menuKeyboard.activate();
    queueMicrotask(() => itemEls[0]?.focus());
  }
  /**
   * Closes the menu. `returnFocus` defaults to `true` (the WAI-ARIA APG Menu
   * Button pattern's expected dismiss behavior) — used by `activate()` after
   * selecting an item, and by the menu's Escape registration. Callers pass `false`
   * when focus either never left the trigger (the toggle-close branch below,
   * fired from the trigger's OWN keydown handler) or is moving elsewhere on
   * purpose (the backdrop's outside-pointer dismissal, which would otherwise
   * fight the click/tap that just happened outside the menu).
   * @param returnFocus Whether to move focus back to the trigger button.
   * @returns Nothing; closes the menu and optionally schedules a focus move.
   * @example
   * ```
   * // private function; not part of the public API — wired to Escape, outside-pointer
   * // dismissal, item activation, and the trigger's own open/close toggle
   * closeMenu();
   * ```
   */
  function closeMenu(returnFocus = true): void {
    open = false;
    menuKeyboard.deactivate();
    if (returnFocus) queueMicrotask(() => triggerEl?.focus());
  }
  /**
   * Selects menu item `id`: toggles that panel via `AppContext.panels`
   * (`ctx.panels.toggle`) — the only way this module reaches the panel
   * manager; `topbar`'s own `package.json` declares no dependency on
   * `@shadowcat/module-panels` — then closes the menu, returning focus to
   * the trigger.
   * @param id The panel id to toggle (a `shadowcat.panel` contribution id).
   * @returns Nothing; toggles the panel and closes the menu as side effects.
   * @example
   * ```
   * declare const panelId: string;
   * // private function; not part of the public API — wired to each menu item's onclick
   * activate(panelId);
   * ```
   */
  function activate(id: string): void {
    ctx.panels.toggle(id);
    closeMenu();
  }
  /**
   * Asks for confirmation, then replaces the whole panel arrangement with the default for the
   * current device shape (`ctx.panels.resetLayout`). The menu closes first so the confirm
   * dialog takes focus from a closed menu; a dismissed dialog changes nothing.
   * @returns Resolves once the dialog is answered and, on confirmation, the layout is reset.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Reset layout item's onclick
   * await resetLayout();
   * ```
   */
  async function resetLayout(): Promise<void> {
    closeMenu();
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "panels.resetLayoutTitle",
        messageKey: "panels.resetLayoutConfirm",
        confirmLabelKey: "panels.resetLayout",
        cancelLabelKey: "panels.resetLayoutCancel",
        danger: true,
      },
    );
    if (confirmed) ctx.panels.resetLayout();
  }
  /**
   * Loads the saved layout `name` (`ctx.panels.layouts.load`), then closes the menu.
   * @param name The saved layout to load.
   * @returns Nothing; replaces the panel arrangement and closes the menu as side effects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each saved layout's onclick
   * loadLayout("Mock layout");
   * ```
   */
  function loadLayout(name: string): void {
    ctx.panels.layouts.load(name);
    closeMenu();
  }
  /**
   * Asks for a name, then saves the current arrangement under it. The panel manager decides
   * whether the save is accepted; a name that is still absent from the list afterwards was
   * refused (the account already keeps the most layouts), which raises a warning notice. The menu
   * closes first so the prompt takes focus from a closed menu.
   * @returns Resolves once the prompt is answered and any save is done.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Save layout item's onclick
   * await saveLayout();
   * ```
   */
  async function saveLayout(): Promise<void> {
    closeMenu();
    const answer = await promptDialog(
      { t },
      {
        titleKey: "panels.saveLayoutTitle",
        messageKey: "panels.saveLayoutMessage",
        confirmLabelKey: "panels.saveLayoutConfirm",
        cancelLabelKey: "panels.saveLayoutCancel",
        placeholder: t("panels.layoutNamePlaceholder"),
        validate: (value) => (isValidLayoutName(value.trim()) ? null : t("panels.layoutNameInvalid", { max: MAX_LAYOUT_NAME_CHARS })),
      },
    );
    if (answer === null) return;
    const name = answer.trim();
    ctx.panels.layouts.save(name);
    if (!ctx.panels.layouts.list().includes(name)) ctx.notify(t("panels.layoutLimit", { max: MAX_NAMED_LAYOUTS }), "warning");
  }
  /**
   * Asks for confirmation, then deletes the saved layout `name`. The launcher closes first so the
   * confirm dialog takes focus from a closed menu; a dismissed dialog changes nothing.
   * @param name The saved layout to delete.
   * @returns Resolves once the dialog is answered and, on confirmation, the layout is removed.
   * @example
   * ```
   * // private function; not part of the public API — wired to a saved layout's row menu
   * await deleteLayout("Mock layout");
   * ```
   */
  async function deleteLayout(name: string): Promise<void> {
    closeMenu();
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "panels.deleteLayoutTitle",
        messageKey: "panels.deleteLayoutConfirm",
        messageParams: { name },
        confirmLabelKey: "panels.deleteLayout",
        cancelLabelKey: "panels.deleteLayoutCancel",
        danger: true,
      },
    );
    if (confirmed) ctx.panels.layouts.remove(name);
  }
  // Focus recovery: a live module unload can remove the currently-focused menu item's
  // panel from `metaMap` while the menu is open (`panels`'s own $derived above already
  // tracks that removal reactively). A detached focused element leaves focus on
  // `document.body` (browser default) — this effect responds to exactly that signal,
  // narrowly: only when the menu is open AND focus currently sits on `document.body`
  // (the focused item is gone), never merely because `panels` changed (a different item
  // being removed while focus stays on an unrelated, still-attached item must NOT close
  // the menu). `open` is read via `untrack` so this effect's only TRACKED dependency is
  // `panels` — `openMenu` moves focus to the first item asynchronously
  // (`queueMicrotask`), so if `open` were a tracked dependency this effect would also
  // fire on the open transition itself, observe `document.activeElement` still sitting on
  // `document.body` before that microtask lands, and misread a menu that just opened as
  // one whose focused item disappeared (confirmed empirically: an earlier version of this
  // effect that tracked `open` directly closed the menu immediately on every open).
  $effect(() => {
    panels; // re-run when the live panel set changes
    if (untrack(() => open) && document.activeElement === document.body) {
      // Recover by closing the menu and returning focus to the trigger, rather than
      // leaving focus stranded on <body>.
      closeMenu();
    }
  });

  const menuKeyboard = createMenuKeyboard(() => itemEls, closeMenu);
  // Unmounting while open drops the Escape registration too.
  $effect(() => () => menuKeyboard.deactivate());
  /**
   * Delegates a menu item's keydown to `@shadowcat/ui-kit`'s
   * `createMenuKeyboard` — the arrow-key/Home/End navigation contract is
   * documented there, not re-described here, so this copy can't drift from
   * it.
   * @param event The keydown event from menu item `index`.
   * @param index The item's position in `itemEls`/`panels`.
   * @returns Nothing; may move focus among `itemEls` as a side effect.
   * @example
   * ```
   * declare const keyboardEvent: KeyboardEvent;
   * // private function; not part of the public API — wired to each menu item's onkeydown
   * onItemKeydown(keyboardEvent, 0);
   * ```
   */
  function onItemKeydown(event: KeyboardEvent, index: number): void {
    menuKeyboard.handleKeydown(event, index);
  }
  /**
   * Handles the trigger button's own keydown. Escape reaches an open menu through
   * `menuKeyboard`'s coordinator registration, not here.
   * ArrowDown/Enter/Space open a closed menu, or — on an ALREADY-open
   * trigger — close it rather than re-open it: a true toggle, so a menu with
   * no keyboard-reachable items (e.g. zero registered panels) can never trap
   * focus by re-opening itself on every keypress.
   * @param event The trigger button's keydown event.
   * @returns Nothing; opens/closes the menu as a side effect.
   * @example
   * ```
   * declare const keyboardEvent: KeyboardEvent;
   * // private function; not part of the public API — wired to the trigger's onkeydown
   * onTriggerKeydown(keyboardEvent);
   * ```
   */
  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      // Toggle, not open-only — see this function's JSDoc for why.
      if (open) closeMenu(false);
      else openMenu();
    }
  }
</script>

<div class="sc-launcher" class:compact>
  <button
    type="button"
    class="sc-launcher-trigger"
    bind:this={triggerEl}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls={open ? menuId : undefined}
    aria-label={t("topbar.launcher")}
    data-testid="launcher-trigger"
    onclick={() => (open ? closeMenu() : openMenu())}
    onkeydown={onTriggerKeydown}
  >
    <span class="sc-launcher-glyph" aria-hidden="true"><Icon svg={ICONS.list} /></span>
    <span class="sc-launcher-label">{t("topbar.launcher")}</span>
  </button>

  {#if open}
    <!-- Outside-pointer dismissal; the menu itself is above this backdrop. -->
    <div
      class="sc-launcher-backdrop"
      aria-hidden="true"
      onpointerdown={() => closeMenu(false)}
    ></div>
    <div
      id={menuId}
      class="sc-launcher-menu sc-enter-drop"
      role="menu"
      aria-label={t("topbar.launcher")}
      data-testid="launcher-menu"
    >
      <div class="sc-launcher-scroll" use:scrollFade>
      {#each sections as g (g.id)}
        <div role={g.headingKey ? "group" : "none"} aria-label={g.headingKey ? t(g.headingKey) : undefined}>
          {#if g.headingKey}
            <span class="sc-launcher-heading" aria-hidden="true">{t(g.headingKey)}</span>
          {/if}
          {#each g.items as p (p.id)}
            {@const i = itemIndex.get(p.id) ?? 0}
            <button
              type="button"
              role="menuitemcheckbox"
              class="sc-launcher-item btn-ghost"
              data-testid="launcher-item-{p.id}"
              aria-checked={ctx.panels.isOpen(p.id)}
              title={t(ctx.panels.isOpen(p.id) ? "topbar.launcher.hidePanel" : "topbar.launcher.openPanel", { name: nameOf(p.id) ?? p.id })}
              bind:this={itemEls[i]}
              onclick={() => activate(p.id)}
              onkeydown={(e) => onItemKeydown(e, i)}
            >
              <span class="sc-launcher-check" aria-hidden="true">{ctx.panels.isOpen(p.id) ? "✓" : ""}</span>
              <span class="sc-launcher-icon" aria-hidden="true"><PanelIcon icon={p.meta.icon} /></span>
              <span class="sc-launcher-name">{nameOf(p.id)}</span>
              <span class="sc-launcher-action" aria-hidden="true">{t(ctx.panels.isOpen(p.id) ? "topbar.launcher.hide" : "topbar.launcher.open")}</span>
            </button>
          {/each}
        </div>
      {/each}
      <div class="sc-launcher-separator" role="separator"></div>
      <div role="group" aria-label={t("panels.layouts")}>
        <span class="sc-launcher-heading" aria-hidden="true">{t("panels.layouts")}</span>
        <button
          type="button"
          role="menuitem"
          class="sc-launcher-item btn-ghost"
          data-testid="launcher-save-layout"
          bind:this={itemEls[ordered.length]}
          onclick={saveLayout}
          onkeydown={(e) => onItemKeydown(e, ordered.length)}
        >
          <span class="sc-launcher-icon" aria-hidden="true"><Icon svg={ICONS.plus} /></span>
          <span>{t("panels.saveLayout")}</span>
        </button>
        {#each layoutNames as name, i (name)}
          <div class="sc-launcher-layout">
            <button
              type="button"
              role="menuitem"
              class="sc-launcher-item btn-ghost"
              data-testid="launcher-layout-{name}"
              bind:this={itemEls[ordered.length + 1 + i]}
              onclick={() => loadLayout(name)}
              onkeydown={(e) => onItemKeydown(e, ordered.length + 1 + i)}
            >
              <span class="sc-launcher-icon" aria-hidden="true"><Icon svg={ICONS.list} /></span>
              <span class="sc-launcher-layout-name">{name}</span>
            </button>
            <span data-testid="launcher-layout-menu-{name}">
              <RowMenuButton
                getItems={() => [{ id: "delete", labelKey: "panels.deleteLayout", danger: true, action: () => void deleteLayout(name) }]}
                label={t("panels.layoutActions")}
                onOpen={(request) => (contextMenu = request)}
              />
            </span>
          </div>
        {/each}
      </div>
      <div class="sc-launcher-separator" role="separator"></div>
      <button
        type="button"
        role="menuitem"
        class="sc-launcher-item btn-ghost"
        data-testid="launcher-reset-layout"
        bind:this={itemEls[ordered.length + 1 + layoutNames.length]}
        onclick={resetLayout}
        onkeydown={(e) => onItemKeydown(e, ordered.length + 1 + layoutNames.length)}
      >
        <span class="sc-launcher-icon" aria-hidden="true">↺</span>
        <span>{t("panels.resetLayout")}</span>
      </button>
      </div>
    </div>
  {/if}
  {#if contextMenu}
    <ContextMenu items={contextMenu.items} x={contextMenu.x} y={contextMenu.y} onClose={() => (contextMenu = null)} />
  {/if}
</div>

<style lang="scss">
  .sc-launcher {
    position: relative;
    display: flex;
    align-items: center;
  }
  .sc-launcher-trigger {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 44px; /* touch target (mobile invariant); >=24px a11y floor */
    padding: 0 var(--space-2);
  }
  .sc-launcher.compact .sc-launcher-label {
    /* Compact: icon-only trigger to reclaim topbar width — the single axis. */
    display: none;
  }
  .sc-launcher-backdrop {
    position: fixed;
    inset: 0;
    /* One layer below the menu itself so outside-pointer dismissal doesn't
       intercept clicks on the menu it belongs to. */
    z-index: calc(var(--z-popover) - 1);
  }
  .sc-launcher-menu {
    position: absolute;
    top: calc(100% + var(--space-1));
    left: 0;
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    // The menu is as wide as its widest row; the viewport cap keeps it on screen when a long name widens it.
    width: max-content;
    min-width: 12rem;
    max-width: calc(100vw - var(--space-4));
    /* A tall panel list scrolls inside the viewport instead of running past its bottom edge. */
    max-height: calc(100dvh - var(--topbar-height, 3rem) - var(--space-3));
    // The frame never scrolls: the fade mask on a scroller would dissolve its border and shadow.
    // The menu is painted --surface-overlay, so a ghost item's default hover fill would match it.
    --ghost-hover-fill: var(--surface-base);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-elevated);
  }
  .sc-launcher-scroll {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  // Every row fills the menu so the row tints end at one edge and the action words line up; names stay on one line.
  .sc-launcher-item {
    display: flex;
    align-items: center;
    width: 100%;
    box-sizing: border-box;
    white-space: nowrap;
    gap: var(--space-2);
    min-height: 36px; /* fine pointer; the coarse-pointer rule below raises it to --input-height-coarse */
    padding: 0 var(--space-2);
    border-radius: var(--radius-1);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    text-align: left;
    &:focus-visible {
      outline-offset: -2px;
    }
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  // An open panel's row is tinted and carries a check mark and the "Hide" action text; the check slot keeps its width when
  // empty so panel names stay aligned.
  .sc-launcher-item[aria-checked="true"] {
    background: var(--surface-base);
    font-weight: 600;
  }
  .sc-launcher-check {
    width: 1rem;
    text-align: center;
    color: var(--accent);
  }
  // A long open-sheet title truncates inside the capped menu instead of pushing the action word out;
  // min-width: 0 lets the flex item shrink below its text width.
  .sc-launcher-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  // The action a choice performs, as visible text so a touch user, who has no hover title, can read it.
  .sc-launcher-action {
    margin-inline-start: auto;
    padding-inline-start: var(--space-3);
    color: var(--text-muted);
    font-size: var(--font-size-caption);
  }
  .sc-launcher-heading {
    display: block;
    padding: var(--space-1) var(--space-2);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .sc-launcher-layout {
    display: flex;
    align-items: center;
    // The load button takes the row; the row menu button keeps its own touch-sized box.
    .sc-launcher-item {
      flex: 1;
      min-width: 0;
    }
  }
  .sc-launcher-layout-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sc-launcher-separator {
    margin: var(--space-1) 0;
    border-top: 1px solid var(--border);
  }
  .sc-launcher-icon {
    width: 1.25rem;
    text-align: center;
  }
</style>
