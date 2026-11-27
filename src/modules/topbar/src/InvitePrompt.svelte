<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";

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

<!-- A card hung under the topbar's invite button. It takes no focus and covers no control the
     first-run path needs; the two buttons are the only ways it goes away. -->
<section class="invite-prompt" data-testid="invite-prompt" aria-label={t("topbar.invitePrompt.title")}>
  <h2>{t("topbar.invitePrompt.title")}</h2>
  <p>{t("topbar.invitePrompt.body")}</p>
  <div class="actions">
    <button type="button" class="primary" data-testid="invite-prompt-create" onclick={oncreate}>
      {t("topbar.invitePrompt.create")}
    </button>
    <button type="button" data-testid="invite-prompt-later" onclick={onlater}>
      {t("topbar.invitePrompt.later")}
    </button>
  </div>
</section>

<style lang="scss">
  .invite-prompt {
    position: fixed;
    /* Implicit coupling: 2.5rem is the topbar row height in core-ui's Layout grid. */
    top: calc(2.5rem + var(--space-2));
    right: var(--space-3);
    max-width: min(22rem, calc(100vw - var(--space-3) * 2));
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    box-shadow: var(--shadow-elevated);
  }
  h2,
  p {
    margin: 0;
  }
  h2 {
    font-size: 1rem;
  }
  p {
    color: var(--text-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  button {
    min-height: 44px;
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
    color: inherit;
    font: inherit;
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
  }
  .primary {
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
