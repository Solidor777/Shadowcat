<script lang="ts">
  import { Surface, sizeClass, t } from "@shadowcat/ui-kit";

  /** One skip link: the element id it targets and the i18n key of its label. */
  interface SkipTarget {
    /** The id of the region element the link jumps to. */
    id: string;
    /** The locale key of the link text. */
    labelKey: string;
  }

  /** The skip links in Tab order. The map and chat regions belong to other modules, so a link
   * shows only while its target element is rendered (no ancestor is `display: none` or `visibility: hidden`), because
   * a closed, minimized or compact-hidden panel keeps its element in the document; `sc-panels` is this layout's own cell. */
  const SKIP_TARGETS: readonly SkipTarget[] = [
    { id: "sc-stage", labelKey: "layout.skipToMap" },
    { id: "sc-panels", labelKey: "layout.skipToPanels" },
    { id: "sc-chat", labelKey: "layout.skipToChat" },
  ];

  /** The ids from `SKIP_TARGETS` whose element currently exists and is rendered. */
  let presentIds = $state<string[]>([]);
  const skipLinks = $derived(SKIP_TARGETS.filter((target) => presentIds.includes(target.id)));

  /**
   * Whether an element is rendered: no ancestor (or itself) is `display: none` or `visibility: hidden`.
   * Walks computed styles rather than layout boxes so the result is the same in any renderer.
   * @param element - The element to test, or null.
   * @returns True when the element exists and is rendered.
   * @example
   * isRendered(document.getElementById("sc-chat"));
   */
  function isRendered(element: HTMLElement | null): boolean {
    if (element === null) return false;
    if (getComputedStyle(element).visibility === "hidden") return false;
    for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
      if (getComputedStyle(node).display === "none") return false;
    }
    return true;
  }

  /**
   * Re-reads which skip targets are rendered; assigns only on a change so unrelated DOM mutations
   * cause no re-render.
   * @example
   * rescan();
   */
  function rescan(): void {
    const next = SKIP_TARGETS.filter((target) => isRendered(document.getElementById(target.id))).map((target) => target.id);
    if (next.length !== presentIds.length || next.some((id, i) => id !== presentIds[i])) presentIds = next;
  }

  // Targets are mounted and shown or hidden by other modules at unpredictable times (panel
  // slots toggle `display` through the style attribute or a class), so a body-wide observer
  // re-scans them, coalesced to one scan per animation frame.
  $effect(() => {
    rescan();
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        rescan();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  });

  /**
   * Moves focus to a skip link's target without touching `location.hash`, which the hash
   * router owns: a default fragment navigation would leave the world.
   * @param event - The click (or Enter activation) on the link.
   * @param id - The target element id.
   * @example
   * jump(new MouseEvent("click"), "sc-chat");
   */
  function jump(event: Event, id: string): void {
    event.preventDefault();
    const target = document.getElementById(id);
    if (target === null) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  }

  // Single breakpoint axis (ui-kit `sizeClass`, 48rem) is the only source of
  // truth for compact/expanded, shared by the toolrail layout and the panel
  // host's compact switcher.
  const compact = $derived(sizeClass() === "compact");
</script>

{#each skipLinks as link (link.id)}
  <a class="skip-link" href={"#" + link.id} onclick={(event) => jump(event, link.id)}>{t(link.labelKey)}</a>
{/each}
<div class="layout" class:compact>
  <div class="topbar"><Surface contract="shadowcat.surface:topbar" /></div>
  <!-- DOM order follows compact's visual order (main before toolrail) so
       keyboard/screen-reader traversal reaches main content before tool
       controls; grid-template-areas alone govern visual placement in BOTH
       modes, so expanded (toolrail left, main right) is unaffected. -->
  <div class="main" id="sc-panels"><Surface contract="shadowcat.surface:panel-host" /></div>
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
  /* Off-screen until keyboard focus: :focus-visible never matches a mouse or touch press. */
  .skip-link {
    position: fixed;
    top: var(--space-1);
    left: var(--space-1);
    z-index: var(--z-popover);
    padding: var(--space-2) var(--space-3);
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--accent);
    border-radius: var(--radius-1);
    transform: translateY(-300%);
  }
  .skip-link:focus-visible {
    transform: none;
  }
  @media (pointer: coarse) {
    .skip-link {
      min-height: var(--input-height-coarse);
      display: inline-flex;
      align-items: center;
    }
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
