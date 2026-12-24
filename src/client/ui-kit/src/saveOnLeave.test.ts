import { describe, it, expect, vi } from "vitest";
import { fireEvent } from "@testing-library/svelte";
import { saveOnLeave } from "./saveOnLeave";

/** A field showing document "a" with the action on it.
 * @returns The input, the save spy and the action's hooks.
 * @example
 * ```
 * const { node, save, action } = field();
 * ```
 */
function field() {
  const node = document.createElement("input");
  const save = vi.fn();
  const action = saveOnLeave(node, { target: "a", value: "old", save });
  return { node, save, action };
}

describe("saveOnLeave", () => {
  it("five inputs and one blur save once", async () => {
    const { node, save } = field();
    for (const value of ["n", "ne", "new", "newe", "newer"]) await fireEvent.input(node, { target: { value } });
    expect(save).not.toHaveBeenCalled();
    await fireEvent.blur(node);
    expect(save.mock.calls).toEqual([["a", "newer"]]);
  });

  it("leaving without a change saves nothing", async () => {
    const { node, save } = field();
    await fireEvent.input(node, { target: { value: "older" } });
    await fireEvent.input(node, { target: { value: "old" } });
    await fireEvent.blur(node);
    expect(save).not.toHaveBeenCalled();
  });

  it("another target saves the typed text to the first one and shows the second's value", async () => {
    const { node, save, action } = field();
    await fireEvent.input(node, { target: { value: "typed" } });
    action.update({ target: "b", value: "other", save });
    expect(save.mock.calls).toEqual([["a", "typed"]]);
    expect(node.value).toBe("other");
  });

  it("closing saves", async () => {
    const { node, save, action } = field();
    await fireEvent.input(node, { target: { value: "typed" } });
    action.destroy();
    expect(save.mock.calls).toEqual([["a", "typed"]]);
  });

  it("a later value of the same target does not replace what is typed", async () => {
    const { node, save, action } = field();
    await fireEvent.input(node, { target: { value: "typed" } });
    action.update({ target: "a", value: "theirs", save });
    expect(node.value).toBe("typed");
    expect(save).not.toHaveBeenCalled();
  });
});
