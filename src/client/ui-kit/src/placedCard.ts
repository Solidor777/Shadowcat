// The one place a floating card is positioned. A card element opts in with `use:placedCard`; the
// action measures the card, the anchor element and the viewport, runs `placeCard` and writes the
// card's fixed `left` and `top`. Cards that share a placement stack through `cardStacks`.

import { CardStacks, placeCard, placementKey } from "@shadowcat/core";
import type { CardPlacement, CardStackMember } from "@shadowcat/core";
import { isCompactViewport } from "./sizeClass.svelte";
import { findTourAnchor } from "./tourAnchors";

/** The app's card stacks: cards with equal placements share one. */
export const cardStacks = new CardStacks();

/** What `placedCard` reads. */
export interface PlacedCardParams {
  /** Where the card goes; absent, the shell's default spot (`defaultCardPlacement`). */
  placement?: CardPlacement;
  /** Whether the action positions the card; `false` leaves `left` and `top` to the stylesheet.
   * Defaults to `true`. */
  enabled?: boolean;
  /** Whether the card shares a stack with the other cards that have an equal placement. Defaults to
   * `true`; a modal card that nothing else may sit beside sets `false`. */
  stacked?: boolean;
}

/** The hooks a Svelte action returns. */
export interface PlacedCardHandle {
  /** Re-reads the params and re-places the card.
   * @param next The new params. */
  update(next: PlacedCardParams | undefined): void;
  /** Stops watching and leaves the stack. */
  destroy(): void;
}

/** The gap between two stacked cards, in em. */
const STACK_GAP_EM = 0.5;

/** The root font size in pixels, the value of one em in a placement offset.
 * @returns The computed font size of the document element, or `16` when it cannot be read.
 * @example
 * ```ts
 * // private helper of `placedCard`
 * ```
 */
function rootFontPx(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/** The shell's default spot for a card: the top-left of the stage, below the top bar and the stage's
 * floor-button row and right of the tool rail (flush with the screen's left on the compact layout,
 * which has no rail). Read from the layout tokens each call, so it follows a layout change.
 * @returns A screen placement at `"top-left"` with pixel offsets.
 * @example
 * ```ts
 * import { defaultCardPlacement } from "@shadowcat/ui-kit";
 *
 * const spot = defaultCardPlacement(); // { screen: "top-left", offset: { x: 76, y: 100 } }
 * ```
 */
export function defaultCardPlacement(): CardPlacement {
  const probe = document.createElement("div");
  probe.style.cssText = [
    "position:fixed",
    "visibility:hidden",
    "pointer-events:none",
    `padding-left:${isCompactViewport() ? "var(--space-3)" : "calc(var(--toolrail-width) + var(--space-3))"}`,
    "padding-top:calc(var(--topbar-height) + var(--stage-level-row))",
  ].join(";");
  document.documentElement.append(probe);
  const style = getComputedStyle(probe);
  const x = Number.parseFloat(style.paddingLeft) || 0;
  const y = Number.parseFloat(style.paddingTop) || 0;
  probe.remove();
  return { screen: "top-left", offset: { x, y } };
}

/** Svelte action that positions a fixed-position card by a `CardPlacement`. The card's stylesheet
 * gives it `position: fixed`, its width and its look; the action owns `left` and `top` and keeps
 * them current across resizes, scrolls, the card's own size changes, the anchor element's box and
 * the cards ahead of it in its stack.
 * @param node The card's root element.
 * @param params The placement and options.
 * @returns The action's `update` and `destroy` hooks.
 * @example
 * ```svelte
 * <script lang="ts">
 *   import { placedCard } from "@shadowcat/ui-kit";
 * </script>
 *
 * <section use:placedCard={{ placement: { screen: "bottom-middle", offset: { y: "1em" } } }}>Saved</section>
 * ```
 */
export function placedCard(node: HTMLElement, params: PlacedCardParams = {}): PlacedCardHandle {
  let current = params;
  let key: string | null = null;
  let member: CardStackMember | null = null;
  let watched: Element | null = null;

  const resizeObserver = new ResizeObserver(() => place());

  /** Joins or leaves the stack so membership matches the current params.
   * @example
   * ```
   * // private function of the action
   * syncMembership();
   * ```
   */
  function syncMembership(): void {
    const wanted = current.enabled !== false && current.stacked !== false ? placementKey(current.placement) : null;
    if (wanted === key) return;
    member?.leave();
    member = wanted === null ? null : cardStacks.join(wanted);
    key = wanted;
  }

  /** Measures and writes the card's position.
   * @example
   * ```
   * // private function of the action; runs on every change that can move the card
   * place();
   * ```
   */
  function place(): void {
    if (current.enabled === false) {
      node.style.left = "";
      node.style.top = "";
      return;
    }
    const placement = current.placement ?? defaultCardPlacement();
    const emPx = rootFontPx();
    const anchor = placement.element === undefined ? null : findTourAnchor(document, placement.element.id);
    if (anchor !== watched) {
      if (watched !== null) resizeObserver.unobserve(watched);
      if (anchor !== null) resizeObserver.observe(anchor);
      watched = anchor;
    }
    const box = anchor === null ? null : anchor.getBoundingClientRect();
    const size = { width: node.offsetWidth, height: node.offsetHeight };
    member?.setHeight(size.height);
    const corner = placeCard(
      {
        screen: placement.screen,
        ...(placement.element === undefined
          ? {}
          : { element: { spot: placement.element.spot, box: box === null ? null : { left: box.left, top: box.top, width: box.width, height: box.height } } }),
        ...(placement.offset === undefined ? {} : { offset: placement.offset }),
        stackOffset: member?.offset(STACK_GAP_EM * emPx) ?? 0,
      },
      size,
      { width: window.innerWidth, height: window.innerHeight },
      emPx,
    );
    node.style.left = `${corner.left}px`;
    node.style.top = `${corner.top}px`;
  }

  resizeObserver.observe(node);
  const stopStacks = cardStacks.subscribe(place);
  window.addEventListener("resize", place);
  window.addEventListener("scroll", place, true);
  syncMembership();
  place();

  return {
    update(next) {
      current = next ?? {};
      syncMembership();
      place();
    },
    destroy() {
      resizeObserver.disconnect();
      stopStacks();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      member?.leave();
    },
  };
}
