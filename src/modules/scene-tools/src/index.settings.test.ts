import { describe, it, expect } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { sceneTools } from "./index";

/** The shape of a registered row's field that these tests read. */
interface RowField {
  /** Reads the value this device shows now. */
  get: () => unknown;
  /** The value a reset writes; absent when the row carries none. */
  default?: unknown;
}

/**
 * Registers the module into a fresh registry and returns the field of one settings row.
 * @param id The contribution id of the row.
 * @returns The row's field.
 * @example
 * const field = fieldOf("example:row");
 */
function fieldOf(id: string): RowField {
  const contributions = new ContributionRegistry();
  sceneTools.register({ contributions, keybindings: { register: () => ({ dispose() {}, conflictsWith: null }) } } as never);
  const section = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT).find((c) => c.id === id);
  return (section!.props as { field: RowField }).field;
}

describe("scene tools settings row defaults", () => {
  it("scene-tools.toolLabels carries a reset default equal to the value a fresh device shows", () => {
    const field = fieldOf("scene-tools.toolLabels");
    expect(field.default).toBeDefined();
    expect(field.default).toBe(field.get());
  });
});
