// The one place a floating card is positioned. A card element opts in with `use:placedCard`; the
// action measures the card, the anchor element and the viewport, runs `placeCard` and writes the
// card's fixed `left` and `top`. Cards that share a placement stack through `cardStacks`. A card with an
// element anchor re-places on every animation frame in which the anchor's box differs from the one it
// was placed against: no browser event reports an element mounting, or moving without a size change
// (its panel docked elsewhere), so the box is the only signal.

import { CardStacks, placeCard, placementForLayout, placementKey } from "@shadowcat/core";
import type { CardPlacement, CardStackMember } from "@shadowcat/core";
import { isCompactViewport } from "./sizeClass.svelte";
import { findTourAnchor } from "./tourAnchors";

/** The app's card stacks: cards with equal placements share one. */
export const cardStacks = new CardStacks();

/** What `placedCard` reads. */
export interface PlacedCardParams {
  /** Where the card goes; absent, the shell's default spot (`defaultCardPlacement`). Its `compact`
   * placement, when given, replaces it in the phone layout. */
  placement?: CardPlacement;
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
 * them current across window resizes, the card's own size changes, the cards ahead of it in its
 * stack and, for an element anchor, every change of the element's box (it mounting late, scrolling,
 * moving or resizing).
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
  let frame = 0;
  let placedAgainst = "";

  const resizeObserver = new ResizeObserver(() => place());

  /** Joins or leaves the stack so membership matches the current params.
   * @example
   * ```
   * // private function of the action
   * declare function syncMembership(): void;
   * syncMembership();
   * ```
   */
  function syncMembership(): void {
    const wanted = current.stacked !== false ? placementKey(current.placement) : null;
    if (wanted === key) return;
    member?.leave();
    member = wanted === null ? null : cardStacks.join(wanted);
    key = wanted;
  }

  /** The placement the card uses on the current layout.
   * @returns The card's `compact` placement in the phone layout when it gives one, else its own, else the default spot.
   * @example
   * ```
   * // private function of the action; read by `place` and `anchorSignature`
   * declare function layoutPlacement(): Omit<CardPlacement, "compact">;
   * layoutPlacement();
   * ```
   */
  function layoutPlacement(): Omit<CardPlacement, "compact"> {
    return current.placement === undefined ? defaultCardPlacement() : placementForLayout(current.placement, isCompactViewport());
  }

  /** Whether the card has an element anchor on any layout, so a layout change can bring one in.
   * @returns `true` when its placement or its compact placement names an element.
   * @example
   * ```
   * // private function of the action; gates the per-frame anchor check
   * declare function followsElement(): boolean;
   * followsElement();
   * ```
   */
  function followsElement(): boolean {
    return current.placement?.element !== undefined || current.placement?.compact?.element !== undefined;
  }

  /** Reads the box the card's element anchor has now.
   * @returns The anchor's box as a comparable string, or `""` when the card has no element anchor on this layout or the anchor is not mounted.
   * @example
   * ```
   * // private function of the action; compared against the box the card was last placed against
   * declare function anchorSignature(): string;
   * anchorSignature();
   * ```
   */
  function anchorSignature(): string {
    const id = layoutPlacement().element?.id;
    const anchor = id === undefined ? null : findTourAnchor(document, id);
    if (anchor === null) return "";
    const box = anchor.getBoundingClientRect();
    return `${box.left},${box.top},${box.width},${box.height}`;
  }

  /** Runs once per animation frame while the card has an element anchor: re-places the card when the
   * anchor's box changed, then schedules the next frame. Ends when the card has no element anchor.
   * @example
   * ```
   * // private function of the action; started by `watchAnchor`
   * declare function followAnchor(): void;
   * followAnchor();
   * ```
   */
  function followAnchor(): void {
    frame = 0;
    if (!followsElement()) return;
    if (anchorSignature() !== placedAgainst) place();
    frame = requestAnimationFrame(followAnchor);
  }

  /** Starts the per-frame anchor check when the card has an element anchor and none is running.
   * @example
   * ```
   * // private function of the action; called after the params change
   * declare function watchAnchor(): void;
   * watchAnchor();
   * ```
   */
  function watchAnchor(): void {
    if (frame === 0 && followsElement()) frame = requestAnimationFrame(followAnchor);
  }

  /** Measures and writes the card's position.
   * @example
   * ```
   * // private function of the action; runs on every change that can move the card
   * declare function place(): void;
   * place();
   * ```
   */
  function place(): void {
    const placement = layoutPlacement();
    const emPx = rootFontPx();
    const anchor = placement.element === undefined ? null : findTourAnchor(document, placement.element.id);
    const box = anchor === null ? null : anchor.getBoundingClientRect();
    placedAgainst = anchorSignature();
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
  syncMembership();
  place();
  watchAnchor();

  return {
    update(next) {
      current = next ?? {};
      syncMembership();
      place();
      watchAnchor();
    },
    destroy() {
      resizeObserver.disconnect();
      stopStacks();
      window.removeEventListener("resize", place);
      cancelAnimationFrame(frame);
      member?.leave();
    },
  };
}
