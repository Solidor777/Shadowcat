
/** How long the reason bubble stays visible after a tap on a disabled control, in milliseconds. */
export const DISABLED_REASON_MS = 3000;

/** Gap in pixels between a control and its bubble. */
const BUBBLE_GAP_PX = 6;

/** Gap in pixels kept between a bubble and the viewport's left and right edges. */
const BUBBLE_EDGE_PX = 4;

/**
 * Creates a small text bubble on `document.body`, positioned from the control's bounding box.
 * It sits on `--z-popover` so it draws above dockview floating windows, and ignores pointer input so
 * it never blocks a tap on what lies beneath. A `"below"` bubble that would run past the viewport
 * bottom is drawn above the control instead, and a bubble that would pass the left or right edge is
 * shifted back inside it, so the text stays readable on a control at a screen edge.
 * @param anchor - The control the bubble points at.
 * @param text - The translated line to show.
 * @param placement - `"below"` or `"above"` the control, centred on it.
 * @returns The attached bubble element; the caller removes it.
 * @example
 * const bubble = createBubble(document.body, "Needs a GM", "below");
 * bubble.remove();
 */
export function createBubble(anchor: HTMLElement, text: string, placement: "above" | "below"): HTMLElement {
  const rect = anchor.getBoundingClientRect();
  const bubble = document.createElement("div");
  bubble.textContent = text;
  const style = bubble.style;
  style.position = "fixed";
  style.left = `${rect.left + rect.width / 2}px`;
  style.top = placement === "below" ? `${rect.bottom + BUBBLE_GAP_PX}px` : `${rect.top - BUBBLE_GAP_PX}px`;
  style.transform = placement === "below" ? "translateX(-50%)" : "translate(-50%, -100%)";
  style.zIndex = "var(--z-popover)";
  style.width = "max-content";
  style.maxWidth = "min(20rem, 90vw)";
  style.padding = "var(--space-1) var(--space-2)";
  style.borderRadius = "var(--radius-2)";
  style.background = "var(--surface-overlay)";
  style.color = "var(--text-primary)";
  style.boxShadow = "var(--shadow-elevated)";
  style.fontSize = "var(--font-size-sm)";
  style.pointerEvents = "none";
  document.body.appendChild(bubble);
  if (placement === "below" && bubble.getBoundingClientRect().bottom > window.innerHeight) {
    style.top = `${rect.top - BUBBLE_GAP_PX}px`;
    style.transform = "translate(-50%, -100%)";
  }
  const fitted = bubble.getBoundingClientRect();
  const center = rect.left + rect.width / 2;
  if (fitted.right > window.innerWidth - BUBBLE_EDGE_PX) style.left = `${center + window.innerWidth - BUBBLE_EDGE_PX - fitted.right}px`;
  else if (fitted.left < BUBBLE_EDGE_PX) style.left = `${center + BUBBLE_EDGE_PX - fitted.left}px`;
  return bubble;
}

/** The hooks a Svelte action returns, with a typed `update` so a caller can drive it directly. */
export interface ActionHandle<P> {
  /** Receives the new parameters when the action's argument changes. */
  update: (next: P) => void;
  /** Removes every listener, timer and element the action created. */
  destroy: () => void;
}

/** The parameters of the `disabledReason` action. */
export interface DisabledReasonParams {
  /** Whether the control is currently unavailable. */
  disabled: boolean;
  /** The translated line explaining why it is unavailable. */
  reason: string;
}

/**
 * Svelte action that keeps a control tappable while it is unavailable and explains why on a tap.
 * While `disabled` it sets `aria-disabled="true"` (never the `disabled` property, which would
 * swallow the tap before it arrives), cancels the click in the capture phase so no handler runs, and
 * shows `reason` in a `role="status"` bubble below the control for `DISABLED_REASON_MS`.
 * @param node - The control element.
 * @param params - The disabled flag and the reason text.
 * @returns The action's `update` and `destroy` hooks.
 * @example
 * const action = disabledReason(document.createElement("button"), { disabled: true, reason: "Needs a GM" });
 * action.destroy();
 */
export const disabledReason = (node: HTMLElement, params: DisabledReasonParams): ActionHandle<DisabledReasonParams> => {
  let current = params;
  let bubble: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Removes the bubble and its timer.
   * @example
   * hide();
   */
  function hide(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    bubble?.remove();
    bubble = null;
  }

  /**
   * Mirrors the disabled flag onto `aria-disabled` and drops any bubble once enabled.
   * @example
   * sync();
   */
  function sync(): void {
    if (current.disabled) node.setAttribute("aria-disabled", "true");
    else {
      node.removeAttribute("aria-disabled");
      hide();
    }
  }

  /**
   * Cancels a click while disabled and shows the reason.
   * @param e - The captured click.
   * @example
   * node.addEventListener("click", onClick, true);
   */
  function onClick(e: Event): void {
    if (!current.disabled) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hide();
    bubble = createBubble(node, current.reason, "below");
    bubble.setAttribute("role", "status");
    timer = setTimeout(hide, DISABLED_REASON_MS);
  }

  node.addEventListener("click", onClick, true);
  sync();

  return {
    update(next: DisabledReasonParams): void {
      current = next;
      sync();
    },
    destroy(): void {
      node.removeEventListener("click", onClick, true);
      node.removeAttribute("aria-disabled");
      hide();
    },
  };
};
