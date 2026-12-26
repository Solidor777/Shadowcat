import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DEFAULT_THEME_ID, theme } from "@shadowcat/ui-kit";
import DiceAppearance from "./DiceAppearance.svelte";
import { dice3dTransfer, readDice3DSettings, writeDice3DSettings } from "./settings";

describe("DiceAppearance", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => theme.setActive(DEFAULT_THEME_ID));

  it("with no color stored, the dice swatch shows the theme's accent and the number swatch the colour that reads best on it", () => {
    theme.setActive("slate-light");
    render(DiceAppearance, { context: setAppContextForTest({}) });
    expect((screen.getByLabelText("dice3d.color") as HTMLInputElement).value).toBe("#245ac0");
    expect((screen.getByLabelText("dice3d.labelColor") as HTMLInputElement).value).toBe("#ffffff");
  });

  it.each([
    ["#abc", "#aabbcc", "#000000"],
    ["hsl(0, 100%, 50%)", "#ff0000", "#000000"],
    ["#223", "#222233", "#ffffff"],
  ])("a custom accent of %s shows as %s, with the number swatch %s", (accent, accentHex, textHex) => {
    theme.saveCustom("mine", { label: "Mine", base: "slate-light", tokens: { accent } });
    theme.setActive("custom:mine");
    render(DiceAppearance, { context: setAppContextForTest({}) });
    expect((screen.getByLabelText("dice3d.color") as HTMLInputElement).value).toBe(accentHex);
    expect((screen.getByLabelText("dice3d.labelColor") as HTMLInputElement).value).toBe(textHex);
  });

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

  it("while the number colour is automatic its swatch follows the chosen dice colour", async () => {
    writeDice3DSettings({ color: "#202830", labelColor: "", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    expect((screen.getByLabelText("dice3d.labelColor") as HTMLInputElement).value).toBe("#ffffff");
    await fireEvent.change(screen.getByLabelText("dice3d.color"), { target: { value: "#e8e8e8" } });
    expect((screen.getByLabelText("dice3d.labelColor") as HTMLInputElement).value).toBe("#000000");
  });

  it("Automatic clears the number colour only", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "#445566", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: "dice3d.automatic" }));
    expect(readDice3DSettings()).toEqual({ color: "#112233", labelColor: "", material: "plastic" });
  });

  it("Use theme clears only its own color", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "#445566", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: "dice3d.useTheme" }));
    expect(readDice3DSettings()).toEqual({ color: "", labelColor: "#445566", material: "plastic" });
  });

  it("a write made outside the section shows in it, and only a valid look is taken", async () => {
    render(DiceAppearance, { context: setAppContextForTest({}) });
    for (const bad of [{ material: "wood" }, { color: "red" }, { size: 2 }, "metal"]) expect(dice3dTransfer.accepts(bad)).toBe(false);
    expect(dice3dTransfer.accepts({ color: "#112233" })).toBe(true);
    dice3dTransfer.write({ color: "#112233" });
    await waitFor(() => expect((screen.getByLabelText("dice3d.color") as HTMLInputElement).value).toBe("#112233"));
    expect(dice3dTransfer.read()).toEqual({ color: "#112233", labelColor: "", material: "plastic" });
    dice3dTransfer.reset();
    expect(dice3dTransfer.read()).toEqual({ color: "", labelColor: "", material: "plastic" });
  });

  it("choosing a material stores it and keeps the colors", async () => {
    writeDice3DSettings({ color: "#112233", labelColor: "#445566", material: "plastic" });
    render(DiceAppearance, { context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: /^dice3d\.material:/ }));
    await fireEvent.click(screen.getByRole("option", { name: "dice3d.material.glass" }));
    expect(readDice3DSettings()).toEqual({ color: "#112233", labelColor: "#445566", material: "glass" });
  });
});
