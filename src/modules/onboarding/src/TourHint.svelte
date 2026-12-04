<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import type { TourController } from "./controller.svelte";

  let {
    controller,
  }: {
    /** The controller whose instructions this toast shows. */
    controller: TourController;
  } = $props();

  const { t } = getAppContext();
</script>

<!-- Tells the user how to start a tour later. It follows every answer to the offer, takes no
     focus, and goes away only through its button. -->
<section class="hint" data-testid="tour-hint" aria-label={t("onboarding.offer.label")}>
  <p class="message">{t("onboarding.hint.message")}</p>
  <button type="button" data-testid="tour-hint-dismiss" onclick={() => controller.acknowledgeHowTo()}>
    {t("onboarding.hint.dismiss")}
  </button>
</section>

<style lang="scss">
  .hint {
    position: fixed;
    // Starts right of the tool rail column (`--toolrail-width`, the width `Layout`'s `.layout` grid gives its first column), so the toast never covers a tool; the narrow rule below spans the width because the compact layout has no side rail.
    left: calc(var(--toolrail-width) + var(--space-3));
    // Sits above the notice stack, which `NotificationHost` anchors to the same corner and
    // publishes the room it takes in `--notify-stack-extent`, so a notice and this card never overlap.
    // A narrow screen puts the notice stack at the top, so the offset is zero there.
    --stack-offset: var(--notify-stack-extent, 0px);
    bottom: calc(var(--statusbar-height) + var(--space-2) + var(--stack-offset));
    // The status bar row grows to the touch height on a coarse pointer (see the Layout grid rows).
    @media (pointer: coarse) {
      bottom: calc(max(var(--statusbar-height), var(--input-height-coarse)) + var(--space-2) + var(--stack-offset));
    }
    max-width: min(24rem, calc(100vw - calc(var(--toolrail-width) + var(--space-3)) - var(--space-3)));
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
      --stack-offset: 0px;
      left: var(--space-2);
      right: var(--space-2);
      max-width: none;
    }
  }
</style>
