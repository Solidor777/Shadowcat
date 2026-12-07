import type { DeviceClass } from "@shadowcat/core";
import { createSubscriber } from "svelte/reactivity";
import { isCompactViewport, sizeClass } from "./sizeClass.svelte";

export type { DeviceClass } from "@shadowcat/core";

const COARSE_QUERY = "(pointer: coarse)";

// jsdom (the default test environment) does not implement `matchMedia`; its absence reads as a
// fine pointer rather than throwing during component init.
const coarse: MediaQueryList | null = typeof matchMedia === "function" ? matchMedia(COARSE_QUERY) : null;

const subscribeCoarse = coarse
  ? createSubscriber((update) => {
      const listener = () => update();
      coarse.addEventListener("change", listener);
      return () => coarse.removeEventListener("change", listener);
    })
  : null;

/** Reactive device class: reading it in a rune context re-runs when the compact breakpoint or
 * the pointer type flips. `"phone"` for a compact viewport, else `"tablet"` when the primary
 * pointer is coarse (touch), else `"pc"`. Under jsdom (no `matchMedia`) it returns `"pc"`.
 * Reads `isCompactViewport`'s breakpoint, so the phone/tablet boundary lives in one place.
 * @returns The current device class.
 * @example deviceClass(); // "pc"
 */
export function deviceClass(): DeviceClass {
  sizeClass();
  subscribeCoarse?.();
  if (isCompactViewport()) return "phone";
  return coarse?.matches ? "tablet" : "pc";
}
