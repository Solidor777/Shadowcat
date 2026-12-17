import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DEFAULT_THEME_ID, theme } from "@shadowcat/ui-kit";
import DiceAppearance from "./DiceAppearance.svelte";
import { readDice3DSettings, writeDice3DSettings } from "./settings";

describe("DiceAppearance", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => theme.setActive(DEFAULT_THEME_ID));

  it("with no color stored, each swatch shows the active theme's accent and text colors", () => {
    theme.setActive("slate-light");
    render(DiceAppearance, { context: setAppContextForTest({}) });
    expect((screen.getByLabelText("dice3d.color") as HTMLInputElement).value).toBe("#245ac0");
    expect((screen.getByLabelText("dice3d.labelColor") as HTMLInputElement).value).toBe("#17171f");
  });

  it.each([
    ["#abc", "rgb(23, 23, 31)", "#aabbcc", "#17171f"],
    ["hsl(0, 100%, 50%)", "#fff", "#ff0000", "#ffffff"],
  ])("a custom theme colour of %s and %s shows as %s and %s in the swatches", (accent, text, accentHex, textHex) => {
    theme.saveCustom("mine", { label: "Mine", base: "slate-light", tokens: { accent, "text-primary": text } });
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
