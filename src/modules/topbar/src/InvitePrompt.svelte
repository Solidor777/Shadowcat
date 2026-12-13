<script lang="ts">
  import { getAppContext, placedCard } from "@shadowcat/ui-kit";

  /** InvitePrompt props. */
  interface Props {
    /** Called when the GM chooses Create invite: opens the settings panel on the invite controls. */
    oncreate: () => void;
    /** Called when the GM chooses Later: hides the prompt for this world. */
    onlater: () => void;
  }
  const { oncreate, onlater }: Props = $props();

  const { t } = getAppContext();
</script>

<!-- A card at the stage centre, apart from the notice stack at the stage canvas's bottom-right. It sits just below the
     stage's Open scenes button (the `stage.open-scenes` anchor) so it never covers it, and at the screen centre while that
     button is absent. The 6em shift to the left keeps its right edge clear of the notice stack on the narrowest tablet
     canvas (about 650px wide, notices about 213px wide) and costs nothing on a wider one; the phone layout has no notice stack beside it and keeps the centred spot. It shows only while no other
     first-run card is up (see `ToursApi.busy`). The two buttons dismiss it. -->
<section
  class="invite-prompt"
  use:placedCard={{ placement: { screen: "centre", element: { id: "stage.open-scenes", spot: "bottom-middle" }, offset: { x: "-6em" }, compact: { screen: "centre", element: { id: "stage.open-scenes", spot: "bottom-middle" } } } }}
  data-testid="invite-prompt"
  aria-label={t("topbar.invitePrompt.title")}
>
  <h2 class="panel-title">{t("topbar.invitePrompt.title")}</h2>
  <p>{t("topbar.invitePrompt.body")}</p>
  <div class="actions">
    <button type="button" class="btn-primary" data-testid="invite-prompt-create" onclick={oncreate}>
      {t("topbar.invitePrompt.create")}
    </button>
    <button type="button" data-testid="invite-prompt-later" onclick={onlater}>
      {t("topbar.invitePrompt.later")}
    </button>
  </div>
</section>

<style lang="scss">
  .invite-prompt {
    // `placedCard` sets `left` and `top`.
    position: fixed;
    width: min(22rem, calc(100vw - var(--space-3) * 2));
    // One layer under `--z-popover`, so a menu or popover the user opens (the panel launcher) draws over this card.
    z-index: calc(var(--z-popover) - 1);
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    padding: var(--space-3);
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    box-shadow: var(--shadow-elevated);
  }
  p {
    margin: 0;
  }
  p {
    color: var(--text-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  button {
    min-height: 44px;
    padding: 0 var(--space-3);
  }
</style>
