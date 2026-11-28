<script lang="ts">
  import { getAppContext, sizeClass, Icon, ICONS } from "@shadowcat/ui-kit";
  import LauncherMenu from "./LauncherMenu.svelte";
  import Presence from "./Presence.svelte";
  import SessionPauseBanner from "./SessionPauseBanner.svelte";
  import PauseControls from "./PauseControls.svelte";
  import InvitePrompt from "./InvitePrompt.svelte";
  import { basePath, TOUR_ANCHOR_ATTR, type KeybindingOptions, type KeybindingRegistration } from "@shadowcat/core";

  /** TopBar props. */
  interface Props {
    /** The topbar module's keybinding registrar, handed to the GM pause controls. */
    registerKeybinding?: (bindingId: string, opts: KeybindingOptions) => KeybindingRegistration;
    /** Per-world, per-account memory of the "Invite your players" prompt's dismissal. Absent: no prompt. */
    invitePrompt?: {
      /** Whether the server allows first-run guidance (the `onboarding_enabled` switch).
       * @returns Resolves `false` only when the server turned first-run guidance off. */
      isEnabled: () => Promise<boolean>;
      /** Whether this GM already dismissed or used the prompt in `world`.
       * @param world The current world id.
       * @returns `true` once the prompt must stay hidden. */
      isDismissed: (world: string) => boolean;
      /** Records that the prompt is done for `world`.
       * @param world The current world id. */
      dismiss: (world: string) => void;
    };
  }
  const { registerKeybinding, invitePrompt }: Props = $props();

  const ctx = getAppContext();
  const { world, t, role, members } = ctx;
  // The settings panel is a registered panel; the topbar's settings entry is a
  // stable, standard-location toggle for it (no new seam).
  const SETTINGS_PANEL_ID = "settings:panel";
  const isGm = role === "gm";
  // Set by this session's own dismissal so the card hides at once, before the write settles.
  let promptDismissed = $state(false);
  // Stays false until the server's first-run guidance switch is read, so the card never flashes
  // on a server that turned guidance off.
  let guidanceEnabled = $state(false);
  $effect(() => {
    void invitePrompt?.isEnabled().then((enabled) => (guidanceEnabled = enabled));
  });
  // `members` is the live roster map (all roles, the GM included), empty until the roster loads: a
  // size of exactly 1 is a GM alone in the world with nobody to invite yet. The card yields while
  // the settings panel, where the invite controls live, is open.
  const showPrompt = $derived(
    isGm && invitePrompt !== undefined && guidanceEnabled && !promptDismissed && !invitePrompt.isDismissed(world) && members.size === 1 &&
      !ctx.panels.isOpen(SETTINGS_PANEL_ID),
  );
  /** The product mark's URL, resolved under the route prefix. */
  const markSrc = `${basePath()}/icon-192.png`;
  const compact = $derived(sizeClass() === "compact");

  /**
   * Toggles the settings panel via `AppContext.panels` — the same seam
   * `LauncherMenu.activate` uses, making this button an alternate,
   * always-visible entry point to the SAME registered panel rather than a
   * second mechanism.
   * @returns Nothing; toggles the settings panel as a side effect.
   * @example
   * ```
   * // private function; not part of the public API — wired to the settings-entry button
   * toggleSettings();
   * ```
   */
  function toggleSettings(): void {
    ctx.panels.toggle(SETTINGS_PANEL_ID);
  }

  /** The anchor id `InviteManager` sets on its section. */
  const INVITES_ANCHOR = "settings.invites";
  /** Animation frames to wait for the opened settings panel to mount its invite section. */
  const REVEAL_FRAMES = 30;
  /**
   * Opens the settings panel and scrolls its invite section into view once the panel has mounted
   * it. The section is found through its `data-tour` anchor, the one sanctioned way to name
   * another module's markup. Using the entry point also dismisses the invite prompt.
   * @returns Nothing; dismisses the prompt, opens the panel and starts the scroll as side effects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Invite players button
   * openInvites();
   * ```
   */
  function openInvites(): void {
    dismissPrompt();
    ctx.panels.open(SETTINGS_PANEL_ID);
    ctx.panels.focus(SETTINGS_PANEL_ID);
    let frames = 0;
    const reveal = (): void => {
      const section = document.querySelector(`[${TOUR_ANCHOR_ATTR}="${INVITES_ANCHOR}"]`);
      if (section) section.scrollIntoView({ block: "start" });
      else if (frames++ < REVEAL_FRAMES) requestAnimationFrame(reveal);
    };
    requestAnimationFrame(reveal);
  }

  /**
   * Hides the prompt and records the dismissal for this world.
   * @returns Nothing; hides the prompt and stores the flag as side effects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the prompt's Later button
   * dismissPrompt();
   * ```
   */
  function dismissPrompt(): void {
    promptDismissed = true;
    invitePrompt?.dismiss(world);
  }
</script>

<header class="topbar" class:compact>
  <LauncherMenu />

  <!-- World title only: scene docs carry no name field to render. `worldName` is read live, so the name replaces the id once the session has read it. -->
  <div class="title" data-testid="topbar-title">
    {#if !compact}
      <img class="app-mark" src={markSrc} width="24" height="24" alt="" />
    {/if}
    <strong class="app">{t("app.name")}</strong>
    <span class="world">{t("topbar.world", { world: ctx.worldName })}</span>
  </div>

  <SessionPauseBanner />

  <div class="spacer"></div>

  <PauseControls {registerKeybinding} />

  {#if isGm}
    <button
      type="button"
      class="invite-entry"
      data-testid="topbar-invite"
      data-tour="topbar.invite"
      aria-label={t("topbar.invite")}
      title={t("topbar.invite")}
      onclick={openInvites}
    >
      {#if compact}<Icon svg={ICONS.users} />{:else}{t("topbar.invite")}{/if}
    </button>
  {/if}

  <div class="presence-slot">
    <Presence />
  </div>

  <button
    type="button"
    class="settings-entry"
    data-testid="topbar-settings"
    aria-label={t("settings.tab")}
    title={t("settings.tab")}
    onclick={toggleSettings}
  >
    <Icon svg={ICONS.tool} />
  </button>
</header>

{#if showPrompt}
  <InvitePrompt oncreate={openInvites} onlater={dismissPrompt} />
{/if}

<style lang="scss">
  .topbar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: 0 var(--space-3);
    height: 100%;
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: var(--gap-group);
    min-width: 0; /* let the world label truncate rather than push the row */
    overflow: hidden;
  }
  .app-mark {
    flex: none;
    align-self: center;
  }
  .title .app {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .world {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Compact: drop the world label (and, in the markup, the app mark); the app name + launcher + presence stay.
   * The layout grid's 1fr track grows to the row's minimum content width, so the title's width is
   * capped here: an uncapped title pushes the settings entry past a 360 px phone's edge. */
  .topbar.compact .world {
    display: none;
  }
  .topbar.compact .title {
    max-width: 4.5rem;
  }
  /* Compact: the invite entry joins the row, so the gaps tighten to keep the settings entry on screen. */
  .topbar.compact {
    gap: var(--gap-group);
  }
  .spacer {
    flex: 1 1 auto;
  }
  .presence-slot {
    /* Presence's own `.sc-presence { overflow: hidden }` only clips silently
       once the roster outgrows the width; give the slot room to shrink
       (default flex-item min-width is `auto`, which blocks shrinking below
       content width) so badges truncate gracefully instead of overflowing
       the bar. */
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
  }
  .invite-entry,
  .settings-entry {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px; /* touch target */
    padding: 0 var(--space-2);
    white-space: nowrap;
  }
</style>
