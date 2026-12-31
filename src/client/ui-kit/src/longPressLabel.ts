import { CONTEXT_MENU_SLOP_PX, DEFAULT_CONTEXT_MENU_LONG_PRESS_MS } from "./contextMenu";
import { createBubble } from "./disabledReason";
import type { ActionHandle } from "./disabledReason";

/** How long the label stays visible after the finger lifts, in milliseconds. */
const LONG_PRESS_LINGER_MS = 1500;

/** The parameters of the `longPressLabel` action. */
export interface LongPressLabelParams {
  /** The translated name shown while the node is held. */
  label: string;
}

/**
 * Svelte action that shows an icon's name when a finger rests on it. A touch held still for
 * `DEFAULT_CONTEXT_MENU_LONG_PRESS_MS` shows `label` in a bubble above the node until the finger
 * lifts, then `LONG_PRESS_LINGER_MS` more; travel past `CONTEXT_MENU_SLOP_PX` cancels. The hold only
 * reads the label: a click that the browser sends when the finger lifts does not reach the control.
 * Mouse and pen never arm it, so a hover tooltip or the `title` serves them.
 * @param node - The element to label.
 * @param params - The label text.
 * @returns The action's `update` and `destroy` hooks.
 * @example
 * const action = longPressLabel(document.createElement("button"), { label: "Pan" });
 * action.destroy();
 */
export const longPressLabel = (node: HTMLElement, params: LongPressLabelParams): ActionHandle<LongPressLabelParams> => {
  let current = params;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let bubble: HTMLElement | null = null;
  let startX = 0;
  let startY = 0;

  /**
   * Cancels a pending hold.
   * @example
   * disarm();
   */
  function disarm(): void {
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
  }

  /**
   * Removes the bubble and its linger timer.
   * @example
   * hide();
   */
  function hide(): void {
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = null;
    bubble?.remove();
    bubble = null;
  }

  /**
   * Starts the hold timer for a touch.
   * @param e - The pointerdown event.
   * @example
   * node.addEventListener("pointerdown", onDown);
   */
  function onDown(e: PointerEvent): void {
    if (e.pointerType !== "touch") return;
    disarm();
    hide();
    startX = e.clientX;
    startY = e.clientY;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      bubble = createBubble(node, current.label, "above");
      bubble.setAttribute("data-long-press-label", "");
      bubble.setAttribute("role", "tooltip");
    }, DEFAULT_CONTEXT_MENU_LONG_PRESS_MS);
  }

  /**
   * Cancels a pending hold once the finger travels past the slop.
   * @param e - The pointermove event.
   * @example
   * node.addEventListener("pointermove", onMove);
   */
  function onMove(e: PointerEvent): void {
    if (holdTimer === null) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > CONTEXT_MENU_SLOP_PX) disarm();
  }

  /**
   * Ends the hold: drops a pending timer, or lets a shown bubble linger before it hides.
   * @example
   * node.addEventListener("pointerup", onUp);
   */
  function onUp(): void {
    disarm();
    if (bubble === null) return;
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, LONG_PRESS_LINGER_MS);
  }

  /**
   * Stops the click that ends a hold. A new touch removes the bubble first, so a tap passes.
   * @param e - The click event.
   * @example
   * node.addEventListener("click", onClick, true);
   */
  function onClick(e: MouseEvent): void {
    if (bubble === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  node.addEventListener("pointerdown", onDown);
  node.addEventListener("pointermove", onMove);
  node.addEventListener("pointerup", onUp);
  node.addEventListener("pointercancel", onUp);
  node.addEventListener("click", onClick, true);

  return {
    update(next: LongPressLabelParams): void {
      current = next;
    },
    destroy(): void {
      node.removeEventListener("pointerdown", onDown);
      node.removeEventListener("pointermove", onMove);
      node.removeEventListener("pointerup", onUp);
      node.removeEventListener("pointercancel", onUp);
      node.removeEventListener("click", onClick, true);
      disarm();
      hide();
    },
  };
};
