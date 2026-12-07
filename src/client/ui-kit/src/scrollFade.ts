/** Pixel slack when comparing scroll offsets; sub-pixel rounding must not mark an edge. */
const TOLERANCE = 1;

/** The inline style properties the action owns. */
const MASK_PROPERTIES = ["mask-image", "-webkit-mask-image", "mask-composite", "-webkit-mask-composite"] as const;

/** The data attributes the action owns, one per edge. */
const EDGE_ATTRIBUTES = ["data-fade-top", "data-fade-bottom", "data-fade-left", "data-fade-right"] as const;

/** Builds one gradient that is transparent at each active end and opaque between.
 * @param direction The CSS gradient direction, "to bottom" or "to right".
 * @param start Whether the leading end fades.
 * @param end Whether the trailing end fades.
 * @returns A linear-gradient value.
 * @example
 * ```ts
 * axisGradient("to bottom", false, true);
 * ```
 */
function axisGradient(direction: string, start: boolean, end: boolean): string {
  const size = "var(--sc-scroll-fade-size, 1.5rem)";
  const stops = [
    start ? "transparent 0" : "#000 0",
    "#000 " + (start ? size : "0"),
    "#000 calc(100% - " + (end ? size : "0px") + ")",
    end ? "transparent 100%" : "#000 100%",
  ];
  return "linear-gradient(" + direction + ", " + stops.join(", ") + ")";
}

/**
 * Svelte action: fades the edges of a scroll container that have more content beyond them.
 * The fade is a mask on the scroller, so content blends into any background without a coloured
 * overlay; the `data-fade-*` attributes expose the same state to styles and tests.
 * @param node The scroll container.
 * @returns The action handle; `destroy` removes the observers, attributes and mask.
 * @example
 * ```ts
 * const handle = scrollFade(document.createElement("div"));
 * handle.destroy();
 * ```
 */
export function scrollFade(node: HTMLElement): {
  /** Removes the listeners, observers, attributes and mask. */
  destroy(): void;
} {
  /** Recomputes the four edges and writes the attributes and mask.
   * @example
   * ```ts
   * // Runs on every scroll event of the node.
   * const handle = scrollFade(document.createElement("div"));
   * handle.destroy();
   * ```
   */
  const read = (): void => {
    const top = node.scrollTop > TOLERANCE;
    const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - TOLERANCE;
    const left = node.scrollLeft > TOLERANCE;
    const right = node.scrollLeft + node.clientWidth < node.scrollWidth - TOLERANCE;
    const active = [top, bottom, left, right];
    EDGE_ATTRIBUTES.forEach((name, index) => {
      if (active[index]) node.setAttribute(name, "true");
      else node.removeAttribute(name);
    });
    const gradients: string[] = [];
    if (top || bottom) gradients.push(axisGradient("to bottom", top, bottom));
    if (left || right) gradients.push(axisGradient("to right", left, right));
    if (gradients.length === 0) {
      clearMask();
      return;
    }
    const value = gradients.join(", ");
    node.style.setProperty("mask-image", value);
    node.style.setProperty("-webkit-mask-image", value);
    node.style.setProperty("mask-composite", "intersect");
    node.style.setProperty("-webkit-mask-composite", "source-in");
  };

  /** Removes the inline mask properties.
   * @example
   * ```ts
   * // Runs when the node stops overflowing and when the fade is destroyed.
   * const handle = scrollFade(document.createElement("div"));
   * handle.destroy();
   * ```
   */
  const clearMask = (): void => {
    for (const name of MASK_PROPERTIES) node.style.removeProperty(name);
  };

  const resizeObserver = new ResizeObserver(read);

  /** Observes the node and each current child for size changes.
   * @example
   * ```ts
   * // Runs at setup and whenever the node's children change.
   * const handle = scrollFade(document.createElement("div"));
   * handle.destroy();
   * ```
   */
  const observeSizes = (): void => {
    resizeObserver.disconnect();
    resizeObserver.observe(node);
    for (const child of Array.from(node.children)) resizeObserver.observe(child);
  };

  const mutationObserver = new MutationObserver(() => {
    observeSizes();
    read();
  });

  // A textarea's value changes are not DOM mutations, so typing and pasting re-read through `input`.
  node.addEventListener("scroll", read, { passive: true });
  node.addEventListener("input", read);
  mutationObserver.observe(node, { childList: true, subtree: true, characterData: true });
  observeSizes();
  read();

  return {
    /** Removes the listeners, observers, attributes and mask.
   * @example
   * ```ts
   * scrollFade(document.createElement("div")).destroy();
   * ```
     */
    destroy(): void {
      node.removeEventListener("scroll", read);
      node.removeEventListener("input", read);
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      for (const name of EDGE_ATTRIBUTES) node.removeAttribute(name);
      clearMask();
    },
  };
}
