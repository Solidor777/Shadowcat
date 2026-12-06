/**
 * Svelte action: moves the element under its document's body for as long as it lives, and removes it
 * when the action ends. An overlay that is drawn with `position: fixed` must not sit inside a scroll
 * area: the area's fade mask is a stacking context, so the overlay would paint below later siblings
 * (the status bar, a bottom bar) and be clipped to the area's box whatever its `z-index`. Moving the
 * node out of the framework-owned subtree also means the framework's own removal can no longer find
 * it, so the action removes it itself. The element must be the single root of its template, because
 * the framework removes a template by walking from its first node to its last.
 * @param node - The overlay root.
 * @returns The action handle; `destroy` removes the element.
 * @example
 * ```ts
 * const overlay = document.createElement("div");
 * document.body.append(overlay);
 * const handle = toBody(overlay);
 * handle.destroy();
 * ```
 */
export function toBody(node: HTMLElement): {
  /** Removes the element from the document. */
  destroy(): void;
} {
  node.ownerDocument.body.appendChild(node);
  return {
    /** Removes the element from the document.
     * @example
     * ```ts
     * toBody(document.createElement("div")).destroy();
     * ```
     */
    destroy(): void {
      node.remove();
    },
  };
}
