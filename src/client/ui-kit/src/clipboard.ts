/**
 * Copies text to the system clipboard on both secure and plain-HTTP pages.
 *
 * `navigator.clipboard` is a `[SecureContext]` member: it is absent on the plain-HTTP LAN origins
 * Shadowcat is served from (HTML "secure contexts"; MDN "Clipboard API"). A secure page uses
 * `navigator.clipboard.writeText`; any other page, or a rejected write, falls back to selecting an
 * off-screen `textarea` and running `document.execCommand("copy")`, which needs no secure context.
 * This file is the one seam allowed to name `navigator.clipboard` (pnpm lint:secure-context).
 * @param text The text to place on the clipboard.
 * @returns `true` when the browser accepted the copy, `false` on any failure; never rejects.
 * @example
 * const ok = await copyText("https://example.com/invite/abc");
 */
export async function copyText(text: string): Promise<boolean> {
  if (globalThis.isSecureContext === true) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied or the document lost focus: the selection fallback below can still succeed.
    }
  }
  return copyBySelection(text);
}

/**
 * Copies text by selecting it in a temporary off-screen `textarea` and running the `copy` command.
 * The textarea is always removed before returning.
 * @param text The text to copy.
 * @returns The `execCommand` result, or `false` when it throws.
 * @example
 * const ok = copyBySelection("abc");
 */
function copyBySelection(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    previous?.focus();
  }
}
