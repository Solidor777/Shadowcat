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

/** Matches a form's submit button: an explicit submit control or a `<button>` with no `type`. */
const SUBMIT_SELECTOR = 'button[type="submit"], input[type="submit"], button:not([type])';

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
 * scrolled into view with `block: "nearest"`, so a field already in view does not move. When the
 * field is in a form, the form's submit button is then scrolled into view too, provided the span
 * from the field's top to the button's bottom fits the visible height; otherwise only the field is
 * scrolled, so the field never leaves the screen to show the button. Pairs with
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
    if (!isTextEntry(active)) return;
    active.scrollIntoView({ block: "nearest" });
    const form = (
      active as HTMLElement & {
        /** The form that owns the focused field; text-entry elements expose it, other elements do not. */
        form?: HTMLFormElement | null;
      }
    ).form;
    const button = form?.querySelector<HTMLElement>(SUBMIT_SELECTOR);
    if (!button) return;
    const span = button.getBoundingClientRect().bottom - active.getBoundingClientRect().top;
    if (span <= viewport.height) button.scrollIntoView({ block: "nearest" });
  };
  viewport.addEventListener("resize", reveal);
  return () => viewport.removeEventListener("resize", reveal);
}
