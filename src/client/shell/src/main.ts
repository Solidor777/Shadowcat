import "@fontsource/lato/latin-400.css";
import "@fontsource/lato/latin-700.css";
import "@fontsource/open-sans/latin-400.css";
import "@fontsource/open-sans/latin-500.css";
import "@fontsource/open-sans/latin-700.css";
import "./styles/global.scss";
import { mount } from "svelte";
import { theme, performanceController } from "@shadowcat/ui-kit";
import App from "./App.svelte";
import { readThemeMirror, readPerformanceMirror, writePerformanceMirror } from "./lib/sessionState.svelte";
import { readDeviceSignals } from "./lib/deviceSignals";
import { installKeyboardInset } from "./lib/keyboardInset";

/** Mirrors the effective reduced-motion setting onto `doc`'s root as the `data-reduced-motion`
 * attribute, now and on every performance change. The global stylesheet gates every motion rule on
 * this attribute, and the pop-out mirror in `DockviewEngine` does the same for pop-out windows.
 * @param doc The document whose root element carries the attribute.
 * @returns A function that stops mirroring.
 * @example
 * ```ts
 * const stop = mirrorReducedMotion(document);
 * stop();
 * ```
 */
function mirrorReducedMotion(doc: Document): () => void {
  const apply = (): void => {
    doc.documentElement.toggleAttribute("data-reduced-motion", performanceController.current.reducedMotion);
  };
  apply();
  return performanceController.subscribe(apply);
}

// Apply the last-used theme synchronously, before the app mounts, so pre-login
// screens (login, world select) honor it. `loadSessionState` later replaces it
// with the account's persisted value; an absent or garbage mirror resolves to
// the default theme inside `ThemeController.load`.
theme.load(readThemeMirror(localStorage));

// Per-device settings, resolved before mount so pre-login screens never flash the wrong
// budget (never the server ui_state — resolved fresh from this device's own signals).
performanceController.load(readPerformanceMirror(localStorage), readDeviceSignals());
performanceController.onChange = (p) => writePerformanceMirror(localStorage, p);
mirrorReducedMotion(document);
// One handler for every screen: keeps a focused text field above the on-screen keyboard.
installKeyboardInset(window);

/** The mounted root `App` component instance, per Svelte 5's `mount()` API. */
const app = mount(App, { target: document.getElementById("app")! });

export default app;
