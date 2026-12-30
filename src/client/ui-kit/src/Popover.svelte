<script lang="ts" module>
  /** The anchor of every open popover box, keyed by the box. */
  const openBoxes = new Map<HTMLElement, HTMLElement>();

  /**
   * Whether a node belongs to a popover box: inside the box itself, or inside the box of a popover
   * opened from within it (a listbox opened from a filter panel). Boxes sit under the document body,
   * so DOM containment alone cannot tell a nested popover from an unrelated one.
   * @param box - The popover box to test against.
   * @param node - The node to look for.
   * @returns `true` when the node is part of the box or of a popover nested in it.
   * @example
   * ```
   * // private function; used by the outside-press and focus-out checks
   * declare const box: HTMLElement;
   * declare const node: Node | null;
   * holds(box, node);
   * ```
   */
  function holds(box: HTMLElement, node: Node | null): boolean {
    if (!node) return false;
    if (box.contains(node)) return true;
    for (const [child, childAnchor] of openBoxes) {
      if (child !== box && box.contains(childAnchor) && holds(child, node)) return true;
    }
    return false;
  }
</script>

<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { escapeCoordinator, ESCAPE_PRIORITY } from "./escapeCoordinator";
  import { scrollFade } from "./scrollFade";
  import { toBody } from "./toBody";

  let {
    anchor,
    open,
    onClose,
    placement = "below",
    label,
    children,
  }: {
    /** The element the popover attaches to; a press on it never counts as an outside press, so its own toggle stays in charge. */
    anchor: HTMLElement | null;
    /** Whether the popover is shown. */
    open: boolean;
    /** Called when Escape, an outside press or Tab out asks to close. */
    onClose: () => void;
    /** Which side of the anchor the popover opens on. */
    placement?: "below" | "above";
    /** Translated accessible name of the dialog. */
    label: string;
    /** The popover content. */
    children: Snippet;
  } = $props();

  /** Gap kept between the popover and the viewport edge, and between it and the anchor. */
  const EDGE_PX = 4;

  let el = $state<HTMLDivElement | null>(null);
  let left = $state(0);
  let top = $state(0);

  // Lifetime while open: Escape through the shared coordinator at POPOVER priority, so a popover in
  // a floating panel or modal closes before the surface holding it (focus returns to the anchor) and a
  // capture-phase outside-press listener, so a stopPropagation inside the page cannot hide a press.
  $effect(() => {
    if (!open) return;
    const disposeEscape = escapeCoordinator.register(ESCAPE_PRIORITY.POPOVER, () => {
      onClose();
      anchor?.focus();
    });
    /**
     * Closes on a press that lands outside both the popover and its anchor.
     * @param e - The pointerdown event.
     * @example
     * ```
     * // private function; installed as a capture listener while open
     * declare const e: PointerEvent;
     * declare function onPress(e: PointerEvent): void;
     * onPress(e);
     * ```
     */
    function onPress(e: PointerEvent): void {
      const target = e.target as Node | null;
      if (target && ((el && holds(el, target)) || anchor?.contains(target))) return;
      onClose();
    }
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      disposeEscape();
      document.removeEventListener("pointerdown", onPress, true);
    };
  });

  /**
   * Reads the translation the enter animation currently applies to a box, so the box can be measured
   * as it will settle (the animation starts at a vertical offset, which getBoundingClientRect includes).
   * @param node - The animated box.
   * @returns The `[x, y]` translation in pixels; `[0, 0]` when no transform applies.
   * @example
   * ```
   * // private function; used by the placement effect
   * declare const node: HTMLElement;
   * const [dx, dy] = animatedTranslate(node);
   * ```
   */
  function animatedTranslate(node: HTMLElement): [number, number] {
    const m = /^matrix\((.+)\)$/.exec(getComputedStyle(node).transform);
    const v = m?.[1]?.split(",").map(Number);
    return v && v.length === 6 ? [v[4], v[5]] : [0, 0];
  }

  // The box lives under its document's body (`toBody`), never inside the anchor's own ancestors: a
  // scroll area's fade mask would otherwise hold it below later siblings such as the status bar.
  //
  // Place beside the anchor, then shift so the whole box stays inside the viewport. A transformed,
  // filtered or contained ancestor becomes the containing block of a fixed box, so the applied
  // left/top are relative to that ancestor's origin rather than the viewport; the origin is the box's
  // measured viewport position minus the animation's translation and the left/top currently applied.
  $effect(() => {
    if (!open || !el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const [shiftX, shiftY] = animatedTranslate(el);
    const originX = rect.left - shiftX - untrack(() => left);
    const originY = rect.top - shiftY - untrack(() => top);
    const wantedTop = placement === "above" ? a.top - rect.height - EDGE_PX : a.bottom + EDGE_PX;
    left = Math.max(EDGE_PX, Math.min(a.left, window.innerWidth - rect.width - EDGE_PX)) - originX;
    top = Math.max(EDGE_PX, Math.min(wantedTop, window.innerHeight - rect.height - EDGE_PX)) - originY;
  });

  // Registers the open box with its anchor so a popover opened from inside it counts as part of it.
  $effect(() => {
    const box = el;
    const from = anchor;
    if (!box || !from) return;
    openBoxes.set(box, from);
    return () => {
      openBoxes.delete(box);
    };
  });

  /**
   * Closes when focus moves to an element outside the popover and its anchor (Tab out); focus
   * landing on the anchor is left to the anchor's own toggle, as with an outside press.
   * @param e - The focusout event; `relatedTarget` is the element gaining focus.
   * @example
   * ```
   * // private function; wired to the dialog's onfocusout
   * declare const e: FocusEvent;
   * onFocusOut(e);
   * ```
   */
  function onFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null;
    if (next && !(el && holds(el, next)) && !anchor?.contains(next)) onClose();
  }
</script>

{#if open}
  <div
    class="sc-popover sc-enter-drop"
    role="dialog"
    tabindex="-1"
    data-escape-home
    aria-label={label}
    bind:this={el}
    style:left="{left}px"
    style:top="{top}px"
    onfocusout={onFocusOut}
    use:toBody
  >
    <div class="sc-popover-scroll" use:scrollFade>{@render children()}</div>
  </div>
{/if}

<style lang="scss">
  .sc-popover {
    position: fixed;
    z-index: var(--z-popover);
    max-width: calc(100vw - 8px);
    max-height: calc(100vh - 8px);
    // The frame never scrolls: the fade mask on a scroller would dissolve its border and shadow.
    display: flex;
    flex-direction: column;
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    background: var(--surface-overlay);
    // Ghost buttons inside paint their hover fill against the popover's own fill.
    --ghost-hover-fill: var(--surface-base);
    box-shadow: var(--shadow-elevated);
  }
  .sc-popover-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
</style>
