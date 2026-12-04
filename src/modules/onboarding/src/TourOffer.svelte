<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import type { TourController } from "./controller.svelte";

  let {
    controller,
  }: {
    /** The controller whose pending offer this toast answers. */
    controller: TourController;
  } = $props();

  const { t } = getAppContext();
</script>

<!-- A dismissible card pinned at the stage's top-left, below the notice stack and the floor-button row,
     spanning the width on a narrow screen. It never takes focus or blocks input: the only ways it
     goes away are its three buttons. -->
<section class="offer" data-testid="tour-offer" aria-label={t("onboarding.offer.label")}>
  <p class="message">{t("onboarding.offer.message")}</p>
  <div class="actions">
    <button type="button" class="btn-primary" data-testid="tour-offer-start" onclick={() => controller.startOffer()}>
      {t("onboarding.offer.start")}
    </button>
    <button type="button" data-testid="tour-offer-later" onclick={() => controller.dismissOffer()}>
      {t("onboarding.offer.later")}
    </button>
    <button type="button" data-testid="tour-offer-never" onclick={() => controller.disableForever()}>
      {t("onboarding.offer.never")}
    </button>
  </div>
</section>

<style lang="scss">
  .offer {
    position: fixed;
    // Starts right of the tool rail column (`--toolrail-width`, the width `Layout`'s `.layout` grid gives its first column), so the toast never covers a tool; the narrow rule below spans the width because the compact layout has no side rail.
    left: calc(var(--toolrail-width) + var(--space-3));
    // Below the floor-button row and the notice stack: `NotificationHost` publishes the stack's room in `--notify-stack-extent`. Docked panels fill the bottom and the right of the screen, so a card anywhere else on the stage's edge covers a panel control on some screen.
    top: calc(var(--topbar-height) + var(--stage-level-row) + var(--notify-stack-extent, 0px));
    // Narrower than a notice: the empty-scene button sits at the stage's centre, and a wider card reaches it on a portrait tablet.
    max-width: min(18rem, calc(100vw - calc(var(--toolrail-width) + var(--space-3)) - var(--space-3)));
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-3);
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    box-shadow: var(--shadow-elevated);
  }
  .message {
    margin: 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  button {
    min-height: 44px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-1);
  }
  /* Narrow screens: the compact layout has no tool rail column, so the card spans the width so its three
     buttons wrap inside the viewport. The condition is the complement of `sizeClass`'s
     `(min-width: 48rem)` query, so the card and the layout switch at the same width. */
  @media not all and (min-width: 48rem) {
    .offer {
      right: var(--space-3);
      left: var(--space-3);
      max-width: none;
    }
  }
</style>
