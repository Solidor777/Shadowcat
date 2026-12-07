<script lang="ts">
  import { getAppContext, placedCard } from "@shadowcat/ui-kit";
  import type { TourController } from "./controller.svelte";

  let {
    controller,
  }: {
    /** The controller whose instructions this toast shows. */
    controller: TourController;
  } = $props();

  const { t } = getAppContext();
</script>

<!-- Placed like the tour offer, at the shell's default card spot (the stage canvas's bottom-right corner). Tells the user how to start a tour later. It appears when a tour the user started ends, takes no
     focus, and goes away only through its button. -->
<section class="hint" use:placedCard data-testid="tour-hint" aria-label={t("onboarding.offer.label")}>
  <p class="message">{t("onboarding.hint.message")}</p>
  <button type="button" data-testid="tour-hint-dismiss" onclick={() => controller.acknowledgeHowTo()}>
    {t("onboarding.hint.dismiss")}
  </button>
</section>

<style lang="scss">
  .hint {
    position: fixed;
    // `placedCard` sets `left` and `top`. Narrower than a notice, so the stage's corner card leaves the stage's centre clear.
    max-width: min(18rem, calc(100vw - var(--space-3) * 2));
    // One layer under `--z-popover`, so a menu or popover the user opens (the panel launcher) draws over this card.
    z-index: calc(var(--z-popover) - 1);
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
  button {
    align-self: flex-start;
    min-height: 44px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-1);
  }
  /* Narrow screens: the card spans the width, as the offer does. The condition is the complement of
     `sizeClass`'s `(min-width: 48rem)` query, so the card and the layout switch at the same width. */
  @media not all and (min-width: 48rem) {
    .hint {
      width: calc(100vw - var(--space-3) * 2);
      max-width: none;
    }
  }
</style>
