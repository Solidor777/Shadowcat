/** Input types that open no on-screen keyboard, so focusing one never needs the field scrolled clear. */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Whether `el` is a field the user types into (a text-like input, a textarea or a contenteditable
 * region), the only elements that raise an on-screen keyboard.
 * @param el The focused element, or null.
 * @returns True when focusing `el` opens a keyboard.
 * @example
 * ```ts
 * isTextEntry(document.createElement("textarea")); // true
 * ```
 */
function isTextEntry(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
  return el.isContentEditable;
}

/**
 * Keeps the focused text field visible when an on-screen keyboard shrinks the visible viewport.
 * The browser reports the shrink as a `visualViewport` `resize`; on each one the focused field is
 * scrolled into view with `block: "nearest"`, so a field already in view does not move. Pairs with
 * the page viewport meta `interactive-widget=resizes-content`, which makes the layout viewport
 * shrink with the keyboard so the scroll has room to work. A browser without `visualViewport`
 * gets no listener.
 * @param win The window whose focused field and visual viewport are watched.
 * @returns A function that removes the listener.
 * @example
 * ```ts
 * const stop = installKeyboardInset(window);
 * stop();
 * ```
 */
export function installKeyboardInset(win: Window): () => void {
  const viewport = win.visualViewport;
  if (!viewport) return () => {};
  const reveal = (): void => {
    const active = win.document.activeElement;
    if (isTextEntry(active)) active.scrollIntoView({ block: "nearest" });
  };
  viewport.addEventListener("resize", reveal);
  return () => viewport.removeEventListener("resize", reveal);
}
