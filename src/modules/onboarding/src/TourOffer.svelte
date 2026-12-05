<script lang="ts">
  import { getAppContext, placedCard } from "@shadowcat/ui-kit";
  import type { TourController } from "./controller.svelte";

  let {
    controller,
  }: {
    /** The controller whose pending offer this toast answers. */
    controller: TourController;
  } = $props();

  const { t } = getAppContext();
</script>

<!-- A dismissible card at the shell's default card spot (the stage's top-left, below the notice stack and the
     floor-button row; see `defaultCardPlacement`), spanning the width on a narrow screen. It never takes
     focus or blocks input: the only ways it goes away are its three buttons. -->
<section class="offer" use:placedCard data-testid="tour-offer" aria-label={t("onboarding.offer.label")}>
  <p class="message">{t("onboarding.offer.message")}</p>
  <div class="actions">
    <button type="button" class="btn-primary" data-testid="tour-offer-start" onclick={() => controller.startOffer()}>
      {t("onboarding.offer.start")}
    </button>
    <button type="button" data-testid="tour-offer-later" onclick={() => controller.dismissOffer()}>
      {t("onboarding.offer.later")}
    </button>
    <button type="button" class="btn-ghost" data-testid="tour-offer-never" onclick={() => controller.disableForever()}>
      {t("onboarding.offer.never")}
    </button>
  </div>
</section>

<style lang="scss">
  .offer {
    position: fixed;
    // `placedCard` sets `left` and `top`. Narrower than a notice: the empty-scene button sits at the stage's centre, and a wider card reaches it on a landscape tablet. The message names where tours live, which adds a line, so the card is narrower still than the hint.
    max-width: min(15rem, calc(100vw - var(--space-3) * 2));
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
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  button {
    min-height: 44px;
    padding: 0 var(--space-2);
    border-radius: var(--radius-1);
  }
  /* Narrow screens: the card spans the width so its three buttons wrap inside the viewport. The condition
     is the complement of `sizeClass`'s `(min-width: 48rem)` query, so the card and the layout switch at
     the same width. */
  @media not all and (min-width: 48rem) {
    .offer {
      width: calc(100vw - var(--space-3) * 2);
      max-width: none;
    }
  }
</style>
