<script lang="ts">
  import { getAppContext, findTourAnchor } from "@shadowcat/ui-kit";

  /** InvitePrompt props. */
  interface Props {
    /** Called when the GM chooses Create invite: opens the settings panel on the invite controls. */
    oncreate: () => void;
    /** Called when the GM chooses Later: hides the prompt for this world. */
    onlater: () => void;
  }
  const { oncreate, onlater }: Props = $props();

  const { t } = getAppContext();

  /** The anchor id `Stage` sets on its host element. */
  const STAGE_ANCHOR = "stage.canvas";
  /** Animation frames to wait for the stage to mount before the card keeps its fallback place. */
  const MOUNT_FRAMES = 120;
  /** A point in viewport pixels. */
  interface Point {
    /** Horizontal coordinate. */
    x: number;
    /** Vertical coordinate. */
    y: number;
  }
  /** The stage host's horizontal centre and top edge, or `null` until measured. */
  let anchor = $state<Point | null>(null);

  // Tracks the stage host's box so the card sits inside the stage, centred under the stage's own
  // top controls, wherever the panel layout puts the stage. Waits for the stage to mount.
  $effect(() => {
    let frame = 0;
    let waiting = 0;
    let observer: ResizeObserver | null = null;
    let remeasure: (() => void) | null = null;
    const attach = (): void => {
      const host = findTourAnchor(document, STAGE_ANCHOR);
      if (!host) {
        if (waiting++ < MOUNT_FRAMES) frame = requestAnimationFrame(attach);
        return;
      }
      remeasure = (): void => {
        const box = host.getBoundingClientRect();
        anchor = { x: box.left + box.width / 2, y: box.top };
      };
      remeasure();
      observer = new ResizeObserver(remeasure);
      observer.observe(host);
      window.addEventListener("resize", remeasure);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      if (remeasure) window.removeEventListener("resize", remeasure);
    };
  });
</script>

<!-- A card fixed inside the stage area: horizontally centred on the stage host and placed below the
     stage's own top controls, so it covers only the map. Until the stage is measured it sits at the
     top centre of the viewport. Nothing moves it out of the way: the two buttons dismiss it. -->
<section
  class="invite-prompt"
  style={anchor ? `left: ${anchor.x}px; top: calc(${anchor.y}px + var(--invite-prompt-offset));` : undefined}
  data-testid="invite-prompt"
  aria-label={t("topbar.invitePrompt.title")}
>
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
    /* Clears the stage's top control row (a 2.25rem select plus its inset). Implicit coupling:
       tracks the `.gm-view` size in Stage. */
    --invite-prompt-offset: 3.5rem;
    position: fixed;
    left: 50%;
    top: var(--invite-prompt-offset);
    transform: translateX(-50%);
    width: min(22rem, calc(100vw - var(--space-3) * 2));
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
