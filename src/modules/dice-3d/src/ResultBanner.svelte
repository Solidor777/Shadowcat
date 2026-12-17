<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import { bannerHeightPx, BANNER_MARGIN_PX, type BannerData } from "./banner";

  let {
    data,
    top,
    animate,
  }: {
    /** What the banner shows. */
    data: BannerData;
    /** Distance from the top of the stage, in CSS pixels: below the stage's own controls. */
    top: number;
    /** Whether the banner may move as it appears; false for a person who asks for reduced motion. */
    animate: boolean;
  } = $props();

  const t = getAppContext().t;
</script>

<!-- The chat card already announces the result, so a screen reader skips the banner. -->
<div
  class="dice3d-banner"
  class:animate
  class:success={data.verdict === "success"}
  class:failure={data.verdict === "failure"}
  data-testid="dice3d-banner"
  aria-hidden="true"
  style:top="{top}px"
  style:height="{bannerHeightPx(data) - BANNER_MARGIN_PX}px"
>
  {#if data.target !== null}
    <div class="target">{t("dice3d.banner.target", { target: data.target })}</div>
  {/if}
  <div class="total">{data.total}</div>
  {#if data.caption !== null || data.verdict !== null}
    <div class="ribbon">
      {#if data.caption !== null}<span class="caption">{data.caption}</span>{/if}
      {#if data.verdict !== null}
        <span class="verdict">{t(data.verdict === "success" ? "dice3d.banner.success" : "dice3d.banner.failure")}</span>
      {/if}
    </div>
  {/if}
  {#if data.roller !== null}
    <div class="roller">{data.roller}</div>
  {/if}
</div>

<style lang="scss">
  // Box sizes come from `bannerHeightPx` (FRAME_PX 20 = 2 x 2px border + 2 x 8px padding); change them together.
  .dice3d-banner {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    box-sizing: border-box;
    width: min(340px, calc(100% - 24px));
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-items: center;
    padding: 8px;
    overflow: hidden;
    pointer-events: none;
    text-align: center;
    color: var(--text-primary);
    background: var(--surface-raised);
    // Frame: a solid outer line plus an inset second line, so it reads on any map and on light or dark themes.
    border: 2px solid var(--accent);
    border-radius: var(--radius-2, 8px);
    box-shadow:
      inset 0 0 0 2px var(--surface-raised),
      inset 0 0 0 3px var(--accent),
      var(--shadow-elevated, 0 4px 16px rgba(0, 0, 0, 0.5));
  }
  .dice3d-banner.success {
    border-color: var(--success);
    box-shadow:
      inset 0 0 0 2px var(--surface-raised),
      inset 0 0 0 3px var(--success),
      var(--shadow-elevated, 0 4px 16px rgba(0, 0, 0, 0.5));
  }
  .dice3d-banner.failure {
    border-color: var(--danger);
    box-shadow:
      inset 0 0 0 2px var(--surface-raised),
      inset 0 0 0 3px var(--danger),
      var(--shadow-elevated, 0 4px 16px rgba(0, 0, 0, 0.5));
  }
  .target,
  .roller {
    height: 16px;
    line-height: 16px;
    max-width: 100%;
    font-size: var(--font-size-label, 12px);
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .total {
    height: 44px;
    line-height: 44px;
    max-width: 100%;
    font-size: 40px;
    font-weight: var(--font-weight-bold, 700);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  // Ribbon: a band across the frame with notched ends (clip-path), in the theme's accent or the verdict colour.
  .ribbon {
    box-sizing: border-box;
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: center;
    height: 26px;
    width: calc(100% + 8px);
    padding: 0 14px;
    font-size: var(--font-size-sm, 14px);
    color: var(--on-accent);
    background: var(--accent);
    clip-path: polygon(0 0, 100% 0, calc(100% - 8px) 50%, 100% 100%, 0 100%, 8px 50%);
  }
  .success .ribbon {
    color: var(--on-danger);
    background: var(--success);
  }
  .failure .ribbon {
    color: var(--on-danger);
    background: var(--danger);
  }
  .caption {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .verdict {
    flex: none;
    font-weight: var(--font-weight-bold, 700);
  }
  @media (prefers-reduced-motion: no-preference) {
    .dice3d-banner.animate {
      animation: dice3d-banner-in 220ms ease-out;
    }
  }
  @keyframes dice3d-banner-in {
    from {
      opacity: 0;
      transform: translateX(-50%) translateY(-12px);
    }
    to {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
  }
</style>
