<script lang="ts">
  import { Surface, sizeClass } from "@shadowcat/ui-kit";

  // Single breakpoint axis (ui-kit `sizeClass`, 48rem) is the only source of
  // truth for compact/expanded, shared by the toolrail layout and the panel
  // host's compact switcher.
  const compact = $derived(sizeClass() === "compact");
</script>

<div class="layout" class:compact>
  <div class="topbar"><Surface contract="shadowcat.surface:topbar" /></div>
  <!-- DOM order follows compact's visual order (main before toolrail) so
       keyboard/screen-reader traversal reaches main content before tool
       controls; grid-template-areas alone govern visual placement in BOTH
       modes, so expanded (toolrail left, main right) is unaffected. -->
  <div class="main"><Surface contract="shadowcat.surface:panel-host" /></div>
  <div class="toolrail"><Surface contract="shadowcat.surface:toolrail" /></div>
  <div class="statusbar"><Surface contract="shadowcat.surface:statusbar" /></div>
</div>
<!-- App-level overlay layer (modal scrims and similar fixed-position chrome).
     Rendered OUTSIDE and AFTER the grid so contributions here are never
     clipped by the grid's overflow and stack above every region without a
     z-index war; contributions position themselves (typically fixed). -->
<Surface contract="shadowcat.surface:overlay" />

<style lang="scss">
  .layout {
    display: grid;
    height: 100vh;
    grid-template-columns: calc(var(--input-height-coarse) + var(--space-1) * 2 + 1px) 1fr;
    grid-template-rows: var(--topbar-height) 1fr var(--statusbar-height);
    grid-template-areas:
      "topbar topbar"
      "toolrail main"
      "statusbar statusbar";
    background: var(--surface-base);
    color: var(--text-primary);
  }
  .topbar {
    grid-area: topbar;
    background: var(--surface-raised);
    border-bottom: 1px solid var(--border);
  }
  /* Growth cap on BOTH items of the 1fr row: a grid row is at least as tall as its
   * tallest item's minimum contribution, so one uncapped item grows the row, the grid and
   * every sibling past 100vh — the document then scrolls, and a canvas rect measured before
   * that scroll no longer describes where the canvas is. Zeroing the automatic minimum size
   * plus a non-visible overflow is what removes an item's content from the row's minimum.
   * `Layout.test` enumerates the row's items against this cap. */
  .toolrail {
    grid-area: toolrail;
    background-color: var(--surface-overlay);
    border-right: 1px solid var(--border);
    /* The rail's contributions are plain stacked content, so this cell is their scroll
     * container (the compact bottom strip scrolls itself horizontally instead; its `auto`
     * row is content-sized, so nothing overflows here). Horizontal overflow is clipped, and the
     * scrollbar is hidden: a classic scrollbar would take its width from the touch-target-sized
     * content box and clip the buttons sideways. */
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-width: none;
    /* Scroll cue (Lea Verou's scroll-shadow technique): a soft fade on each edge that has more
     * content beyond it. The two `local` layers are opaque covers that scroll with the content
     * and sit over the two `scroll` (viewport-fixed) fades, so a fade shows only while content
     * is clipped on that side; with no overflow both stay covered. Listed first = painted on top. */
    background-image:
      linear-gradient(var(--surface-overlay), var(--surface-overlay)),
      linear-gradient(var(--surface-overlay), var(--surface-overlay)),
      linear-gradient(to top, var(--border), transparent),
      linear-gradient(to bottom, var(--border), transparent);
    background-position: bottom, top, bottom, top;
    background-size: 100% 2rem, 100% 2rem, 100% 1.25rem, 100% 1.25rem;
    background-repeat: no-repeat;
    background-attachment: local, local, scroll, scroll;
  }
  .main {
    grid-area: main;
    /* Inner scrolling is owned by the panel host's panes. */
    min-height: 0;
    overflow: hidden;
  }
  .statusbar {
    grid-area: statusbar;
    background: var(--surface-overlay);
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--font-size-label);
    /* Same growth cap as `.toolrail`/`.main`: this row hosts arbitrary contributions (the
     * panel dock's chips carry a 44px touch-target floor), so the cap must be structural
     * here rather than re-applied per contribution — zeroing the automatic minimum size plus
     * a non-visible overflow is what keeps a tall child from growing this row (and with it the
     * whole grid) past 100vh. The row is `--statusbar-height` tall, or the coarse touch height
     * (`--input-height-coarse`) on a coarse pointer when that is larger. `Layout.test` enumerates the row's items against
     * this cap alongside `.toolrail`'s. */
    min-height: 0;
    overflow: hidden;
  }

  /* Compact (<48rem): single column; the toolrail is a full-width bottom tool
   * strip sized by an `auto` row —
   * content-height when the GM-gated rail renders tools, otherwise the
   * hairline `border-top` below is the row's only height. */
  /* The column's minimum is zero: a bare `1fr` is `minmax(auto, 1fr)` and would grow to the widest
   * item's minimum content width (the top bar's row), so its `min-width: 0` children could never shrink. */
  .layout.compact {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: var(--topbar-height) 1fr auto var(--statusbar-height);
    grid-template-areas:
      "topbar"
      "main"
      "toolrail"
      "statusbar";
  }
  .layout.compact .toolrail {
    border-right: none;
    border-top: 1px solid var(--border);
  }

  // On a coarse pointer the status bar's buttons are 44px touch targets, so its row grows to hold
  // them in both the expanded and the compact grid. This block follows the compact rule above:
  // both are (0,2,0), so the later declaration of grid-template-rows wins.
  // Implicit coupling: the tour offer and hint offset themselves by the same max() expression.
  @media (pointer: coarse) {
    .layout {
      grid-template-rows: var(--topbar-height) 1fr max(var(--statusbar-height), var(--input-height-coarse));
    }
    .layout.compact {
      grid-template-rows: var(--topbar-height) 1fr auto max(var(--statusbar-height), var(--input-height-coarse));
    }
  }
</style>
