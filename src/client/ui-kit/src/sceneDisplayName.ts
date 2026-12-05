import type { TFunc } from "./appContext";

/**
 * The name a scene goes by in every list and heading: its own name, else its place in the scene list.
 * One function so the scene browser, the scene settings picker and the scene settings heading never
 * label the same scene two ways.
 * @param name - The scene document's name, absent when the scene was never named.
 * @param index - The scene's zero-based position in the scene list (creation order).
 * @param translate - The translate function; resolves `sceneBrowser.sceneLabel` with `{ n }`.
 * @returns The scene's own name, or "Scene N" with N the one-based position.
 * @example
 * ```ts
 * sceneDisplayName(undefined, 1, (key, params) => key + ":" + params?.n); // "sceneBrowser.sceneLabel:2"
 * sceneDisplayName("Crypt", 1, (key) => key); // "Crypt"
 * ```
 */
export function sceneDisplayName(
  name: string | null | undefined,
  index: number,
  translate: TFunc,
): string {
  return name ?? translate("sceneBrowser.sceneLabel", { n: index + 1 });
}
