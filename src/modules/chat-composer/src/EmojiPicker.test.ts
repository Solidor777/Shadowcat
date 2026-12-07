import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import EmojiPicker from "./EmojiPicker.svelte";
import pickerSource from "./EmojiPicker.svelte?raw";
import { EMOJI_SET } from "./emoji";

afterEach(() => cleanup());

describe("EmojiPicker", () => {
  it("opens a grid of every emoji on click", async () => {
    render(EmojiPicker, { props: { onPick: () => {}, label: "Emoji" }, context: setAppContextForTest({}) });
    expect(screen.queryByRole("dialog")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
    const dialog = await screen.findByRole("dialog", { name: "Emoji" });
    expect(dialog.querySelectorAll("button.emoji-option").length).toBe(EMOJI_SET.length);
  });

  it("calls onPick with the emoji and closes", async () => {
    const onPick = vi.fn();
    render(EmojiPicker, { props: { onPick, label: "Emoji" }, context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
    await fireEvent.click(await screen.findByRole("button", { name: "👍" }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith("👍");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves focus between emoji with the arrow keys", async () => {
    render(EmojiPicker, { props: { onPick: () => {}, label: "Emoji" }, context: setAppContextForTest({}) });
    await fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
    const first = await screen.findByRole("button", { name: EMOJI_SET[0] });
    first.focus();
    await fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: EMOJI_SET[1] }));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: EMOJI_SET[2] }));
  });

  it("lays the grid out in 44px columns that follow the width and scrolls past 240px", () => {
    expect(pickerSource).toMatch(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(44px,\s*1fr\)\)/);
    expect(pickerSource).toMatch(/max-height:\s*240px/);
    expect(pickerSource).toMatch(/overflow-y:\s*auto/);
  });
});
