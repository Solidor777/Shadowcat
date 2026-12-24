import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import FacingVisionControl from "./FacingVisionControl.svelte";

function mount(value: { arc: number; near: number } | null, extra: Record<string, unknown> = {}) {
  const onCommit = vi.fn();
  render(FacingVisionControl, {
    context: setAppContextForTest({}),
    props: { target: "actor-1", value, onCommit: (_: string, change: (now: typeof value) => typeof value) => onCommit(change(value)), ...extra },
  });
  return onCommit;
}

/** Types into a field, then leaves it, the gesture that saves it. */
async function typeAndLeave(field: HTMLElement, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

describe("FacingVisionControl", () => {
  it("saves a typed arc once, on leaving it, to the document it was typed for", async () => {
    const onCommit = vi.fn();
    const value = { arc: 90, near: 2 };
    const view = render(FacingVisionControl, { context: setAppContextForTest({}), props: { target: "actor-1", value, onCommit } });
    await fireEvent.input(screen.getByTestId("facing-arc"), { target: { value: "4" } });
    await fireEvent.input(screen.getByTestId("facing-arc"), { target: { value: "45" } });
    expect(onCommit).not.toHaveBeenCalled();
    await view.rerender({ target: "actor-2", value, onCommit });
    expect(onCommit.mock.calls.map((c) => c[0])).toEqual(["actor-1"]);
    expect(onCommit.mock.calls[0][1](value)).toEqual({ arc: 45, near: 2 });
  });

  it("offers only the checkbox while the value is null, and enabling commits the wide default", async () => {
    const onCommit = mount(null);
    expect(screen.queryByTestId("facing-arc")).toBeNull();
    await fireEvent.click(screen.getByTestId("facing-enabled"));
    expect(onCommit).toHaveBeenCalledWith({ arc: 120, near: 1 });
  });

  it("shows the stored arc and awareness, and clearing the checkbox commits null", async () => {
    const onCommit = mount({ arc: 90, near: 2 });
    expect((screen.getByTestId("facing-arc") as HTMLInputElement).value).toBe("90");
    expect((screen.getByTestId("facing-arc-slider") as HTMLInputElement).value).toBe("90");
    expect((screen.getByTestId("facing-near") as HTMLInputElement).value).toBe("2");
    await fireEvent.click(screen.getByTestId("facing-enabled"));
    expect(onCommit).toHaveBeenCalledWith(null);
  });

  it("the number field and the slider each commit the whole value with the new arc", async () => {
    const onCommit = mount({ arc: 90, near: 2 });
    await typeAndLeave(screen.getByTestId("facing-arc"), "45");
    expect(onCommit).toHaveBeenLastCalledWith({ arc: 45, near: 2 });
    await fireEvent.change(screen.getByTestId("facing-arc-slider"), { target: { value: "200" } });
    expect(onCommit).toHaveBeenLastCalledWith({ arc: 200, near: 2 });
  });

  it("clamps an arc above 360 to the full circle and ignores a zero or empty arc", async () => {
    const onCommit = mount({ arc: 90, near: 2 });
    await typeAndLeave(screen.getByTestId("facing-arc"), "500");
    expect(onCommit).toHaveBeenLastCalledWith({ arc: 360, near: 2 });
    onCommit.mockClear();
    await typeAndLeave(screen.getByTestId("facing-arc"), "0");
    await typeAndLeave(screen.getByTestId("facing-arc"), "");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits the awareness radius with the stored arc, and ignores a negative radius", async () => {
    const onCommit = mount({ arc: 90, near: 2 });
    await typeAndLeave(screen.getByTestId("facing-near"), "0");
    expect(onCommit).toHaveBeenLastCalledWith({ arc: 90, near: 0 });
    onCommit.mockClear();
    await typeAndLeave(screen.getByTestId("facing-near"), "-1");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("hides the checkbox when not toggleable and disables every field when disabled", () => {
    mount({ arc: 90, near: 2 }, { toggleable: false, disabled: true });
    expect(screen.queryByTestId("facing-enabled")).toBeNull();
    expect((screen.getByTestId("facing-arc") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("facing-near") as HTMLInputElement).disabled).toBe(true);
  });
});