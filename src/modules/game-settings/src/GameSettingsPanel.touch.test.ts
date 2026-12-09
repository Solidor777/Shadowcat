// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, it, expect } from "vitest";
import chatSource from "./ChatSettings.svelte?raw";
import audioSource from "./AudioSettings.svelte?raw";
import sceneSource from "./SceneSettings.svelte?raw";
import combatSource from "./CombatSettings.svelte?raw";
import combatSceneSource from "./CombatSceneOverrides.svelte?raw";
import registrySource from "./ResourceRegistryEditor.svelte?raw";

/** The panel's category components that draw their own inputs and buttons, by name. */
const SOURCES: Record<string, string> = {
  ChatSettings: chatSource,
  AudioSettings: audioSource,
  SceneSettings: sceneSource,
  CombatSettings: combatSource,
  CombatSceneOverrides: combatSceneSource,
  ResourceRegistryEditor: registrySource,
};

/** The `input` selector as written in a component: choice inputs are excluded by a zero-specificity type test. */
const INPUT = String.raw`\binput(?::where\(:not\(\[type="checkbox"\], \[type="radio"\]\)\))`;

describe("category components touch sizing", () => {
  it.each(Object.entries(SOURCES))("%s carries the shared coarse-pointer touch-sizing rule on every input and plain button", (_name, source) => {
    // jsdom doesn't evaluate @media (pointer: coarse), so assert the rule's presence directly in
    // the component's source styles. The selector list may extend the `input` rule with other
    // comma-separated selectors before the brace.
    const ruleMatch = source.match(new RegExp(`${INPUT}\\s*(?:,[^{]*)?\\{([^}]*@media[^}]*\\{[^}]*\\}[^}]*)\\}`));
    expect(ruleMatch).toBeTruthy();
    expect(ruleMatch?.[1]).toMatch(/@media \(pointer: coarse\)\s*\{\s*min-height:\s*var\(--input-height-coarse\);\s*\}/);
    // A component that draws a bare `<button>` names it in the same selector list, so every plain
    // button is sized, not one class name at a time.
    if (/<button\b/.test(source)) expect(source).toMatch(new RegExp(`${INPUT}\\s*,\\s*button\\s*\\{`));
  });
});
