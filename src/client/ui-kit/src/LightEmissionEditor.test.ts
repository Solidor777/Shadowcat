import { describe, it, expect, vi, type Mock } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import LightEmissionEditor from "./LightEmissionEditor.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import { pickOption } from "./__fixtures__/selectFixture";
import type { LightEmission } from "@shadowcat/core";

const torch: LightEmission = { color: "#ffcc66", intensity: 1, brightRadius: 2, dimRadius: 4, falloff: null, enabled: true, rotation: 0, followTokenRotation: false };

/** What the last commit's change makes of a stored emission.
 * @param onCommit The commit spy.
 * @param stored The stored emission.
 * @returns The changed emission.
 * @example
 * ```
 * written(onCommit);
 * ```
 */
function written(onCommit: Mock, stored: LightEmission = torch): LightEmission {
  return (onCommit.mock.lastCall![1] as (now: LightEmission) => LightEmission)(stored);
}

/** Types into a field and leaves it.
 * @param field The input.
 * @param value The text typed.
 * @example
 * ```
 * await typeAndLeave(input, "5");
 * ```
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

describe("LightEmissionEditor", () => {
  it("commits whole-payload updates: one field changes, the rest are preserved", async () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, onCommit },
      context: setAppContextForTest({}),
    });
    await typeAndLeave(getByTestId("emission-intensity"), "0.5");
    expect(written(onCommit)).toEqual({ ...torch, intensity: 0.5 });
    await fireEvent.click(getByTestId("emission-enabled"));
    expect(written(onCommit)).toEqual({ ...torch, enabled: false });
    // An absent falloff reads as the linear default; choosing a curve writes the wrapper object.
    expect(getByTestId("emission-falloff").getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(getByTestId("emission-falloff"), "tools.falloffQuadratic");
    expect(written(onCommit)).toEqual({ ...torch, falloff: { curve: "quadratic" } });
  });

  it("three arrow steps and one blur commit once", async () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, onCommit },
      context: setAppContextForTest({}),
    });
    const dim = getByTestId("emission-dim");
    for (const value of ["5", "6", "7"]) {
      await fireEvent.input(dim, { target: { value } });
      await fireEvent.change(dim);
    }
    expect(onCommit).not.toHaveBeenCalled();
    await fireEvent.blur(dim);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(written(onCommit)).toEqual({ ...torch, dimRadius: 7 });
  });

  it("ignores a non-numeric radius edit (no commit)", async () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, onCommit },
      context: setAppContextForTest({}),
    });
    await typeAndLeave(getByTestId("emission-dim"), "");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("the darkness window checkbox writes a threshold and unchecking removes the key", async () => {
    const onCommit = vi.fn();
    const first = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, onCommit },
      context: setAppContextForTest({}),
    });
    await fireEvent.click(first.getByTestId("emission-darkness-only"));
    expect(written(onCommit)).toEqual({ ...torch, activeBelowEnv: 0.5 });
    first.unmount();
    onCommit.mockClear();
    const { getByTestId: on } = render(LightEmissionEditor, {
      props: { target: "l1", value: { ...torch, activeBelowEnv: 0.3 }, onCommit },
      context: setAppContextForTest({}),
    });
    await fireEvent.click(on("emission-darkness-only"));
    expect("activeBelowEnv" in written(onCommit)).toBe(false);
  });

  it("the darkness threshold slider clamps into [0, 1]", async () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(LightEmissionEditor, {
      props: { target: "l1", value: { ...torch, activeBelowEnv: 0.3 }, onCommit },
      context: setAppContextForTest({}),
    });
    const slider = getByTestId("emission-darkness-threshold") as HTMLInputElement;
    // A range input sanitises its own value, so drive the handler with a value the DOM keeps.
    Object.defineProperty(slider, "value", { configurable: true, writable: true, value: "7" });
    await fireEvent.input(slider);
    await fireEvent.change(slider);
    expect(written(onCommit)).toEqual({ ...torch, activeBelowEnv: 1 });
    Object.defineProperty(slider, "value", { configurable: true, writable: true, value: "-2" });
    await fireEvent.input(slider);
    await fireEvent.change(slider);
    expect(written(onCommit)).toEqual({ ...torch, activeBelowEnv: 0 });
  });

  it("the cone checkbox reveals angle and rotation, and unchecking removes the angle", async () => {
    const onCommit = vi.fn();
    const plain = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, onCommit },
      context: setAppContextForTest({}),
    });
    expect(plain.queryByTestId("emission-cone-angle")).toBeNull();
    await fireEvent.click(plain.getByTestId("emission-cone"));
    expect(written(onCommit)).toEqual({ ...torch, angle: 90 });
    plain.unmount();
    onCommit.mockClear();
    const cone = { ...torch, angle: 90 };
    const r = render(LightEmissionEditor, { props: { target: "l1", value: cone, onCommit }, context: setAppContextForTest({}) });
    await typeAndLeave(r.getByTestId("emission-cone-angle"), "400");
    expect(written(onCommit, cone)).toEqual({ ...cone, angle: 360 });
    await typeAndLeave(r.getByTestId("emission-cone-angle"), "0");
    expect(onCommit).toHaveBeenCalledTimes(1);
    await typeAndLeave(r.getByTestId("emission-cone-rotation"), "-30");
    expect(written(onCommit, cone)).toEqual({ ...cone, rotation: -30 });
    await fireEvent.click(r.getByTestId("emission-cone"));
    expect("angle" in written(onCommit)).toBe(false);
  });

  it("the follow-token-facing control appears only for a carried cone light", async () => {
    const onCommit = vi.fn();
    const cone = { ...torch, angle: 60 };
    const standalone = render(LightEmissionEditor, { props: { target: "l1", value: cone, onCommit }, context: setAppContextForTest({}) });
    expect(standalone.queryByTestId("emission-follow-token")).toBeNull();
    standalone.unmount();
    const carried = render(LightEmissionEditor, {
      props: { target: "l1", value: cone, carriedByToken: true, onCommit },
      context: setAppContextForTest({}),
    });
    await fireEvent.click(carried.getByTestId("emission-follow-token"));
    expect(written(onCommit, cone)).toEqual({ ...cone, followTokenRotation: true });
  });

  it("disabled mode renders read-only controls", () => {
    const { getByTestId } = render(LightEmissionEditor, {
      props: { target: "l1", value: torch, disabled: true, onCommit: vi.fn() },
      context: setAppContextForTest({}),
    });
    expect((getByTestId("emission-enabled") as HTMLInputElement).disabled).toBe(true);
    expect((getByTestId("emission-falloff") as HTMLButtonElement).disabled).toBe(true);
  });
});
