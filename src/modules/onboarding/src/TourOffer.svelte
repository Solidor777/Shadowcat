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

<!-- A dismissible toast pinned just above the status bar, spanning the width on a narrow screen and
     centred in the viewport on a touch screen. It never takes focus or blocks input:
     the only ways it goes away are its three buttons. -->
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
    // Starts right of the tool rail column (the width `Layout`'s `.layout` grid gives its first column), so the toast never covers a tool; the narrow rule below spans the width because the compact layout has no side rail.
    left: calc(var(--input-height-coarse) + var(--space-1) * 2 + 1px + var(--space-3));
    bottom: calc(var(--statusbar-height) + var(--space-2));
    // The status bar row grows to the touch height on a coarse pointer (see the Layout grid rows).
    @media (pointer: coarse) {
      bottom: calc(max(var(--statusbar-height), var(--input-height-coarse)) + var(--space-2));
    }
    max-width: min(24rem, calc(100vw - calc(var(--input-height-coarse) + var(--space-1) * 2 + 1px + var(--space-3)) - var(--space-3)));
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
  /* Touch screens: the toast is centred in the viewport both ways, which keeps it off the chat
     composer and the lower tool rail and usually clear of the toast host under the top bar. Equal left
     and right insets with auto side margins centre it horizontally at its max-width; the translate
     centres it vertically about `top: 50%`. */
  @media (pointer: coarse) {
    .offer {
      top: 50%;
      bottom: auto;
      transform: translateY(-50%);
      left: var(--space-2);
      right: var(--space-2);
      margin-inline: auto;
      width: fit-content;
    }
  }
  /* Narrow screens: the compact layout stacks the panel switcher bar, the tool strip (whose height
     depends on the tools shown) and the status bar row along the bottom, with the chat composer and
     tool rail mid-screen. A toast anchored to the bottom would cover the switcher tabs, so it sits
     just under the top bar, over the panel area's top edge, which holds no tab or action control.
     It spans the width so its three buttons wrap inside the viewport. */
  @media (max-width: 48rem) {
    .offer {
      top: calc(var(--topbar-height) + var(--space-2));
      bottom: auto;
      transform: none;
      margin-inline: 0;
      right: var(--space-3);
      left: var(--space-3);
      width: auto;
      max-width: none;
    }
  }
</style>
