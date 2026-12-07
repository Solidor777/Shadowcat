import { describe, it, expect, beforeEach } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { chatBubbles } from "./index";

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
  chatBubbles.register({ contributions, hooks: { on: () => () => {} } } as never);
  const section = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT).find((c) => c.id === id);
  return (section!.props as { field: RowField }).field;
}

describe("chat bubbles settings row defaults", () => {
  beforeEach(() => localStorage.clear());

  it("chat-bubbles:setting carries a reset default equal to the value a fresh device shows", () => {
    const field = fieldOf("chat-bubbles:setting");
    expect(field.default).toBeDefined();
    expect(field.default).toBe(field.get());
  });
});
