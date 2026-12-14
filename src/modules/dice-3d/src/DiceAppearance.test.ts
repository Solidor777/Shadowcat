import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import DiceAppearance from "./DiceAppearance.svelte";
import { readDice3DSettings, writeDice3DSettings } from "./settings";

describe("DiceAppearance", () => {
  beforeEach(() => localStorage.clear());

  it("choosing a dice color stores it and keeps the other settings", async () => {
    writeDice3DSettings({ color: "", labelColor: "#abcdef", material: "metal" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.change(screen.getByLabelText("dice3d.color"), { target: { value: "#112233" } });
    expect(readDice3DSettings()).toEqual({ color: "#112233", labelColor: "#abcdef", material: "metal" });
  });

  it("choosing a number color stores it and keeps the other settings", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "", material: "glass" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.change(screen.getByLabelText("dice3d.labelColor"), { target: { value: "#445566" } });
    expect(readDice3DSettings()).toEqual({ color: "#112233", labelColor: "#445566", material: "glass" });
  });

  it("Use theme clears only its own color", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "#445566", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.click(screen.getAllByRole("button", { name: "dice3d.useTheme" })[0]);
    expect(readDice3DSettings()).toEqual({ color: "", labelColor: "#445566", material: "plastic" });
  });

  it("choosing a material stores it and keeps the colors", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "#445566", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: /^dice3d\.material:/ }));
    await fireEvent.click(screen.getByRole("option", { name: "dice3d.material.glass" }));
    expect(readDice3DSettings()).toEqual({ color: "#112233", labelColor: "#445566", material: "glass" });
  });
});
