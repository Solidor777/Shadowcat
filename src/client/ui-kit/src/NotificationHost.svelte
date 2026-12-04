<script lang="ts">
  // Global toast/banner host — mounted once alongside `TemplateModalHost`, not scoped to any
  // particular surface. Renders `activeNotifications()`, the UI-visible counterpart to `Logger`
  // (see `AppContext.notify`). `info`-level notifications auto-dismiss UNLESS they carry an
  // action (a call-to-action is a decision the user must be able to make at their own pace) or
  // progress (an in-flight operation must stay visible until its owner dismisses it);
  // `warning`/`error` never do — these are exactly
  // the class of message ("an operation partially applied") a user must not miss by looking away.
  import { notifications, activeNotifications } from "./notifications.svelte";
  import { t } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";

  /** How long an `info`-level notification stays before auto-dismissing. */
  const INFO_AUTO_DISMISS_MS = 5000;

  const items = $derived(activeNotifications());

  /** The rendered height of the stack, in px; `0` while no notice shows. */
  let stackHeight = $state(0);

  // Publishes the room the stack takes as `--notify-stack-extent` on the root, so the tour cards
  // (which sit beside the stack, outside this component) start below it instead of on top of it.
  // Implicit coupling: `TourOffer` and `TourHint` both read this property.
  $effect(() => {
    const root = document.documentElement;
    root.style.setProperty("--notify-stack-extent", stackHeight > 0 ? `calc(${stackHeight}px + var(--space-2))` : "0px");
    return () => root.style.removeProperty("--notify-stack-extent");
  });

  // Tracks which ids already have an auto-dismiss timer scheduled, so a re-render (a sibling
  // notification pushed/dismissed) never re-schedules the same `info` item's timer.
  const scheduled = new Set<string>();

  $effect(() => {
    for (const n of items) {
      // An action-carrying notification never auto-dismisses regardless of
      // level: the action IS the user's decision to make ("Reopen windows"),
      // and a vanished toast can't be clicked.
      // A progress notification never auto-dismisses either: an in-flight operation must stay
      // visible until its owner ends it.
      if (n.level !== "info" || n.action || n.progress || scheduled.has(n.id)) continue;
      scheduled.add(n.id);
      setTimeout(() => notifications.dismiss(n.id), INFO_AUTO_DISMISS_MS);
    }
  });
</script>

<div class="sc-notify-host" aria-live="polite" bind:clientHeight={stackHeight}>
  {#each items as n (n.id)}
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

<style lang="scss">
  .sc-notify-host {
    position: fixed;
    // Top-left of the stage, right of the tool rail column and below the stage's floor-button row
    // (`--stage-level-row`, the stage's `LevelSwitcher`). Panels dock full width along the bottom on
    // a portrait tablet and in the right column elsewhere, so a bottom-left stack covers panel
    // controls (the chat composer, a settings panel's buttons); the floor buttons and the GM's view
    // controls share the stage's top row, which the stack stays under.
    top: calc(var(--topbar-height) + var(--stage-level-row));
    left: calc(var(--toolrail-width) + var(--space-3));
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    max-width: min(24rem, calc(100vw - var(--toolrail-width) - var(--space-3) * 2));
    pointer-events: none;
  }
  // Compact layout: no tool rail column, so the stack spans the width under the floor-button row. The
  // condition is the complement of `sizeClass`'s `(min-width: 48rem)` query, so the host and the
  // layout switch at the same width (at exactly 48rem both are expanded).
  @media not all and (min-width: 48rem) {
    .sc-notify-host {
      left: var(--space-3);
      right: var(--space-3);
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
