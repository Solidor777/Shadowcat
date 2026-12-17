<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import { bannerHeightPx, BANNER_MARGIN_PX, EMBLEM_OVERHANG_PX, type BannerData } from "./banner";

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
  style:padding-top="{data.target !== null ? EMBLEM_OVERHANG_PX : 0}px"
>
  <div class="frame" class:has-target={data.target !== null}>
    <svg class="corner top-left" viewBox="0 0 16 16"><path d="m2 14V7a5 5 0 0 1 5-5h7m-12 0l3 3" /><circle cx="2.5" cy="2.5" r="1.3" /></svg>
    <svg class="corner top-right" viewBox="0 0 16 16"><path d="m2 14V7a5 5 0 0 1 5-5h7m-12 0l3 3" /><circle cx="2.5" cy="2.5" r="1.3" /></svg>
    <svg class="corner bottom-left" viewBox="0 0 16 16"><path d="m2 14V7a5 5 0 0 1 5-5h7m-12 0l3 3" /><circle cx="2.5" cy="2.5" r="1.3" /></svg>
    <svg class="corner bottom-right" viewBox="0 0 16 16"><path d="m2 14V7a5 5 0 0 1 5-5h7m-12 0l3 3" /><circle cx="2.5" cy="2.5" r="1.3" /></svg>
    <div class="total">{data.total}</div>
    {#if data.caption !== null || data.verdict !== null}
      <div class="ribbon">
        <svg class="tail left" viewBox="0 0 14 26"><path class="tail-fill" d="m14 0H0l7 13l-7 13h14z" /><path class="tail-line" d="m10 5l-5 8l5 8" /></svg>
        <div class="ribbon-body">
          {#if data.caption !== null}<span class="caption">{data.caption}</span>{/if}
          {#if data.verdict !== null}
            <span class="verdict">{t(data.verdict === "success" ? "dice3d.banner.success" : "dice3d.banner.failure")}</span>
          {/if}
        </div>
        <svg class="tail right" viewBox="0 0 14 26"><path class="tail-fill" d="m0 0h14l-7 13l7 13H0z" /><path class="tail-line" d="m4 5l5 8l-5 8" /></svg>
      </div>
    {/if}
    {#if data.roller !== null}
      <div class="roller">{t("dice3d.banner.rolledBy", { name: data.roller })}</div>
    {/if}
  </div>
  {#if data.target !== null}
    <svg class="wing left" viewBox="0 0 30 10"><path d="m0 5h18m0 0c3-5 8-5 11 0c-3 5-8 5-11 0z" /></svg>
    <svg class="wing right" viewBox="0 0 30 10"><path d="m0 5h18m0 0c3-5 8-5 11 0c-3 5-8 5-11 0z" /></svg>
    <div class="emblem">
      <span class="emblem-value">{data.target}</span>
      <span class="emblem-label">{t("dice3d.banner.targetLabel")}</span>
    </div>
  {/if}
</div>

<style lang="scss">
  // Box sizes come from `bannerHeightPx`: FRAME_PX 20 = 2 x 2px border + 2 x 8px padding, and a target adds
  // EMBLEM_OVERHANG_PX above the frame plus EMBLEM_INSET_PX of padding inside it. Change them together.
  .dice3d-banner {
    --tone: var(--accent);
    --on-tone: var(--on-accent);
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    box-sizing: border-box;
    width: min(340px, calc(100% - 24px));
    display: flex;
    flex-direction: column;
    pointer-events: none;
    text-align: center;
    color: var(--text-primary);
  }
  .dice3d-banner.success {
    --tone: var(--success);
    --on-tone: var(--on-danger);
  }
  .dice3d-banner.failure {
    --tone: var(--danger);
    --on-tone: var(--on-danger);
  }
  // Frame: a solid outer line plus an inset second line, so it reads on any map and on light or dark themes.
  .frame {
    position: relative;
    box-sizing: border-box;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-items: center;
    padding: 8px;
    overflow: hidden;
    background: var(--surface-raised);
    border: 2px solid var(--tone);
    border-radius: var(--radius-2, 8px);
    box-shadow:
      inset 0 0 0 2px var(--surface-raised),
      inset 0 0 0 3px var(--tone),
      var(--shadow-elevated, 0 4px 16px rgba(0, 0, 0, 0.5));
  }
  .frame.has-target {
    padding-top: 26px;
  }
  // Corner flourishes: one drawn curl, mirrored into each corner.
  .corner {
    position: absolute;
    width: 16px;
    height: 16px;
    fill: var(--tone);
    stroke: var(--tone);
    stroke-width: 1.4;
    stroke-linecap: round;
    stroke-linejoin: round;
    path {
      fill: none;
    }
    circle {
      stroke: none;
    }
  }
  .top-left {
    top: 5px;
    left: 5px;
  }
  .top-right {
    top: 5px;
    right: 5px;
    transform: scaleX(-1);
  }
  .bottom-left {
    bottom: 5px;
    left: 5px;
    transform: scaleY(-1);
  }
  .bottom-right {
    right: 5px;
    bottom: 5px;
    transform: scale(-1, -1);
  }
  .total {
    position: relative;
    height: 44px;
    line-height: 44px;
    max-width: calc(100% - 36px);
    font-size: 40px;
    font-weight: var(--font-weight-bold, 700);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  // The target emblem: a round medallion with a double ring that breaks the frame's top edge.
  .emblem {
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    box-sizing: border-box;
    width: 52px;
    height: 52px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    background: var(--surface-raised);
    border: 2px solid var(--tone);
    box-shadow:
      inset 0 0 0 2px var(--surface-raised),
      inset 0 0 0 3px var(--tone),
      0 0 0 3px var(--surface-raised);
  }
  .emblem-value {
    font-size: 19px;
    line-height: 20px;
    font-weight: var(--font-weight-bold, 700);
    max-width: 38px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .emblem-label {
    font-size: 7px;
    line-height: 9px;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  // Leaf-tipped wings reach out from the emblem along the frame's top edge.
  .wing {
    position: absolute;
    top: 21px;
    width: 30px;
    height: 10px;
    fill: var(--tone);
    stroke: var(--tone);
    stroke-width: 1.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .wing.left {
    left: calc(50% - 26px - 6px - 30px);
    transform: scaleX(-1);
  }
  .wing.right {
    left: calc(50% + 26px + 6px);
  }
  .roller {
    position: relative;
    height: 16px;
    line-height: 16px;
    max-width: calc(100% - 36px);
    font-size: var(--font-size-label, 12px);
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  // Ribbon: a band across the frame whose ends are drawn swallowtail tails with an inner chevron.
  .ribbon {
    position: relative;
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    width: calc(100% + 8px);
    height: 26px;
    color: var(--on-tone);
  }
  .ribbon-body {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: center;
    padding: 0 4px;
    font-size: var(--font-size-sm, 14px);
    background: var(--tone);
  }
  .tail {
    flex: none;
    width: 14px;
    height: 26px;
    .tail-fill {
      fill: var(--tone);
    }
    .tail-line {
      fill: none;
      stroke: var(--on-tone);
      stroke-width: 1.4;
      stroke-linecap: round;
      stroke-linejoin: round;
      opacity: 0.75;
    }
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
