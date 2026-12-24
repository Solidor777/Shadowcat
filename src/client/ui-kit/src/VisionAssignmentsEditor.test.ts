import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import VisionAssignmentsEditor from "./VisionAssignmentsEditor.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import { pickOption, selectedLabel } from "./__fixtures__/selectFixture";
import { SEED_VISION_MODES, type VisionAssignment, type VisionMode } from "@shadowcat/core";

const modes: VisionMode[] = Object.values(SEED_VISION_MODES);
const darkvision: VisionAssignment = { mode: "darkvision", range: 12 };

/** An `onCommit` that applies the edit to `value`, the stored list, and passes the result to the
 * returned spy. */
function committing(value: VisionAssignment[]) {
  const onCommit = vi.fn();
  return { onCommit, apply: (_: string, change: (now: VisionAssignment[]) => VisionAssignment[]) => onCommit(change(value)) };
}

/** Types into a field, then leaves it, the gesture that saves it. */
async function typeAndLeave(field: HTMLElement, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

describe("VisionAssignmentsEditor", () => {
  it("saves a typed range once, on leaving it, to the document it was typed for", async () => {
    const onCommit = vi.fn();
    const view = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [darkvision], modes, onCommit },
      context: setAppContextForTest({}),
    });
    await fireEvent.input(view.getByTestId("vision-range-0"), { target: { value: "3" } });
    await fireEvent.input(view.getByTestId("vision-range-0"), { target: { value: "30" } });
    expect(onCommit).not.toHaveBeenCalled();
    await view.rerender({ target: "actor-2", value: [], modes, onCommit });
    expect(onCommit.mock.calls.map((c) => c[0])).toEqual(["actor-1"]);
    expect(onCommit.mock.calls[0][1]([darkvision])).toEqual([{ mode: "darkvision", range: 30 }]);
  });

  it("commits a whole-list update when a row's mode changes, preserving siblings", async () => {
    const rows: VisionAssignment[] = [darkvision, { mode: "tremorsense", range: null }];
    const { onCommit, apply } = committing(rows);
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: rows, modes, onCommit: apply },
      context: setAppContextForTest({}),
    });
    expect(getByTestId("vision-mode-0").getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(getByTestId("vision-mode-0"), modes.find((m) => m.id === "tremorsense")!.name);
    expect(onCommit).toHaveBeenCalledWith([{ mode: "tremorsense", range: 12 }, rows[1]]);
  });

  it("commits range edits: a number overrides, an emptied input inherits the mode default (null)", async () => {
    const { onCommit, apply } = committing([darkvision]);
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [darkvision], modes, onCommit: apply },
      context: setAppContextForTest({}),
    });
    await typeAndLeave(getByTestId("vision-range-0"), "30");
    expect(onCommit).toHaveBeenCalledWith([{ mode: "darkvision", range: 30 }]);
    await typeAndLeave(getByTestId("vision-range-0"), "");
    expect(onCommit).toHaveBeenCalledWith([{ mode: "darkvision", range: null }]);
  });

  it("add appends a row for the first offered mode; remove drops the row, empty list included", async () => {
    const { onCommit, apply } = committing([darkvision]);
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [darkvision], modes, onCommit: apply },
      context: setAppContextForTest({}),
    });
    await fireEvent.click(getByTestId("vision-add"));
    // SEED_VISION_MODES's first key is the "normal" mode; the appended row inherits its range.
    expect(onCommit).toHaveBeenCalledWith([darkvision, { mode: "normal", range: null }]);
    await fireEvent.click(getByTestId("vision-remove-0"));
    expect(onCommit).toHaveBeenCalledWith([]);
  });

  it("a dangling mode id (removed from the registry) stays visible as a raw option", () => {
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [{ mode: "blindsense", range: 6 }], modes, onCommit: vi.fn() },
      context: setAppContextForTest({}),
    });
    expect(selectedLabel(getByTestId("vision-mode-0"))).toBe("blindsense");
  });

  it("disabled mode renders read-only controls and a disabled add button", () => {
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [darkvision], modes, disabled: true, onCommit: vi.fn() },
      context: setAppContextForTest({}),
    });
    expect((getByTestId("vision-mode-0") as HTMLButtonElement).disabled).toBe(true);
    expect((getByTestId("vision-range-0") as HTMLInputElement).disabled).toBe(true);
    expect((getByTestId("vision-remove-0") as HTMLButtonElement).disabled).toBe(true);
    expect((getByTestId("vision-add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("with no modes on offer the add button is disabled", () => {
    const { getByTestId } = render(VisionAssignmentsEditor, {
      props: { target: "actor-1", value: [], modes: [], onCommit: vi.fn() },
      context: setAppContextForTest({}),
    });
    expect((getByTestId("vision-add") as HTMLButtonElement).disabled).toBe(true);
  });
});