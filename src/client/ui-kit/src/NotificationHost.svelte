<script lang="ts">
  // Global toast/banner host — mounted once by the shell outside every screen, not scoped to any
  // particular surface. Renders `activeNotifications()`, the UI-visible counterpart to `Logger`
  // (see `AppContext.notify`). `info`-level notifications auto-dismiss UNLESS they carry an
  // action (a call-to-action stays up until pressed or dismissed, except a keyed offer, which closes
  // after a longer time) or progress (an in-flight operation must stay visible until its owner
  // dismisses it); `warning`/`error` without an action never do — these are exactly
  // the class of message ("an operation partially applied") a user must not miss by looking away.
  import { placementKey, type CardPlacement, type Notification } from "@shadowcat/core";
  import { notifications, activeNotifications } from "./notifications.svelte";
  import { placedCard } from "./placedCard";
  import { t } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";

  /** How long an `info`-level notification stays before auto-dismissing. */
  const INFO_AUTO_DISMISS_MS = 5000;
  /** How long a notice whose action carries a `key` (a superseding offer) stays before closing on its
   * own. 15 s covers reading a short sentence (a few seconds) plus reaching a touch or keyboard target,
   * yet retires a stale offer long before it is pressed by accident. */
  const ACTION_AUTO_DISMISS_MS = 15_000;

  const items = $derived(activeNotifications());

  /** One list of notices that share a placement. */
  interface Group {
    /** The group's `placementKey`. */
    key: string;
    /** The placement the group's notices share; absent for the default notice spot. */
    placement: CardPlacement | undefined;
    /** The group's notices, oldest first. */
    items: Notification[];
  }

  // Notices with equal placements form one list. The default group always exists and comes first, so
  // it joins its stack before any card that shares its spot and the notices stay nearest the anchor.
  const groups = $derived.by(() => {
    const byKey = new Map<string, Group>([["default", { key: "default", placement: undefined, items: [] }]]);
    for (const n of items) {
      const key = placementKey(n.placement);
      const group = byKey.get(key) ?? { key, placement: n.placement, items: [] };
      group.items.push(n);
      byKey.set(key, group);
    }
    return [...byKey.values()];
  });

  // Tracks which ids already have an auto-dismiss timer scheduled, so a re-render (a sibling
  // notification pushed/dismissed) never re-schedules the same `info` item's timer.
  const scheduled = new Set<string>();

  $effect(() => {
    for (const n of items) {
      // A keyed-action notification closes after the longer ACTION_AUTO_DISMISS_MS at any level: an
      // offer of that kind must not outlive its moment. An action without a key stays until its button
      // or dismiss is pressed: it can be the only way back to something (a window restore), so it never
      // times out. A progress notification never auto-dismisses: an in-flight operation must stay
      // visible until its owner ends it.
      if (n.progress || scheduled.has(n.id)) continue;
      const keyed = n.action?.key !== undefined;
      if (n.action ? !keyed : n.level !== "info") continue;
      scheduled.add(n.id);
      setTimeout(() => notifications.dismiss(n.id), keyed ? ACTION_AUTO_DISMISS_MS : INFO_AUTO_DISMISS_MS);
    }
  });
</script>

{#each groups as group (group.key)}
  <div class="sc-notify-host" aria-live="polite" use:placedCard={{ placement: group.placement }}>
    {#each group.items as n (n.id)}
      <div class="sc-notify sc-notify-{n.level} sc-enter-drop" role="status">
        {#if !n.progress}
          <!-- The message area is a real button that fills the row, so the body is a large
               pointer and touch target and is reachable by keyboard. A progress row has no such
               button: an accidental tap cannot hide a running operation. -->
          <button
            type="button"
            class="sc-notify-body sc-notify-body-button btn-ghost"
            aria-label={t("notifications.dismissMessage", { message: n.message })}
            onclick={() => notifications.dismiss(n.id)}
          >
            <span class="sc-notify-message">{n.message}</span>
          </button>
        {:else}
          <div class="sc-notify-body">
            <span class="sc-notify-message">{n.message}</span>
            <div
              class="sc-notify-progress"
              class:sc-notify-progress-indeterminate={n.progress.value === null}
              role="progressbar"
              aria-label={n.message}
              aria-valuemin={n.progress.value === null ? undefined : 0}
              aria-valuenow={n.progress.value === null ? undefined : n.progress.value}
              aria-valuemax={n.progress.value === null ? undefined : n.progress.max}
              aria-valuetext={n.progress.value === null ? t("notifications.progress.working") : undefined}
            >
              {#if n.progress.value !== null}
                <div
                  class="sc-notify-progress-fill"
                  style:width="{n.progress.max > 0 ? Math.min(100, (n.progress.value / n.progress.max) * 100) : 0}%"
                ></div>
              {/if}
            </div>
          </div>
        {/if}
        {#if n.action}
          <button
            type="button"
            class="sc-notify-action btn-ghost"
            onclick={() => {
              // The action IS the user's response to this notification — run it
              // and dismiss together, so an already-acted-on notice can't be
              // clicked twice.
              n.action!.run();
              notifications.dismiss(n.id);
            }}
          >
            {n.action.label}
          </button>
        {/if}
        <button
          type="button"
          class="sc-notify-dismiss btn-ghost"
          aria-label={t("notifications.dismiss")}
          onclick={() => notifications.dismiss(n.id)}
        >
          <Icon svg={ICONS.close} />
        </button>
      </div>
    {/each}
  </div>
{/each}

<style lang="scss">
  // The card's `left` and `top` come from `placedCard`; the default spot is the stage canvas's bottom-right
  // corner, inside the canvas (`defaultCardPlacement`), and the stack grows upward. The canvas is the
  // area no docked panel covers, so notices stand clear of panel controls (the chat composer, a settings
  // panel's buttons). On the compact layout the default is the top-left of the screen.
  .sc-notify-host {
    position: fixed;
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    max-width: min(24rem, calc(100vw - var(--space-3) * 2));
    pointer-events: none;
  }
  // Compact layout: the stack spans the width. The condition is the complement of `sizeClass`'s
  // `(min-width: 48rem)` query, so the host and the layout switch at the same width (at exactly 48rem
  // both are expanded).
  @media not all and (min-width: 48rem) {
    .sc-notify-host {
      width: calc(100vw - var(--space-3) * 2);
      max-width: none;
    }
  }
  .sc-notify {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-left: 4px solid var(--accent);
    border-radius: var(--radius-2);
    background: var(--surface-overlay);
    font-family: var(--font-display);
    // The toast buttons are ghost buttons; their hover fill must differ from the toast's own fill.
    --ghost-hover-fill: var(--surface-base);
    color: var(--text-primary);
    box-shadow: var(--shadow-elevated);
    pointer-events: auto;
  }
  .sc-notify-warning {
    border-left-color: var(--warning);
  }
  .sc-notify-error {
    border-left-color: var(--danger);
  }
  .sc-notify-body {
    flex: 1;
    display: grid;
    gap: var(--gap-group);
    min-width: 0;
  }
  // The message button fills the row's free width; it is restyled to read as plain text.
  .sc-notify-body-button {
    align-items: center;
    min-height: 44px; /* touch target (mobile invariant) */
    padding: 0;
    border-radius: var(--radius-1);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    overflow-wrap: anywhere;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .sc-notify-message {
    font-size: var(--font-size-sm);
    white-space: pre-line;
  }
  .sc-notify-progress {
    position: relative;
    height: 0.4rem;
    overflow: hidden;
    border-radius: var(--radius-1);
    background: var(--surface-base);
  }
  .sc-notify-progress-fill {
    height: 100%;
    background: var(--accent);
  }
  // Without motion the indeterminate bar is a static half-opacity fill. The sliding segment runs
  // only when both the OS setting and the in-app "Reduce motion" setting allow motion.
  .sc-notify-progress-indeterminate::after {
    content: "";
    position: absolute;
    inset: 0 auto 0 0;
    width: 100%;
    opacity: 0.5;
    background: var(--accent);
  }
  @keyframes sc-notify-slide {
    to {
      transform: translateX(150%);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-reduced-motion])) .sc-notify-progress-indeterminate::after {
      width: 40%;
      opacity: 1;
      animation: sc-notify-slide 1.2s ease-in-out infinite alternate;
    }
  }
  .sc-notify-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px; /* touch target (mobile invariant); >=24px a11y floor */
    padding: 0 var(--space-3);
    border-radius: var(--radius-1);
    color: var(--accent);
    font-size: var(--font-size-sm);
    cursor: pointer;
    white-space: nowrap;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .sc-notify-dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px; /* touch target (mobile invariant); >=24px a11y floor */
    min-height: 44px;
    border-radius: var(--radius-1);
    color: var(--text-muted);
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
</style>
