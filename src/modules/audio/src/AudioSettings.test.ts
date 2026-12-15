import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import type { AudioApi } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import AudioSettings from "./AudioSettings.svelte";

describe("AudioSettings", () => {
  it("shows the recent size and changes it", async () => {
    const audio = { recentSize: 5, setRecentSize: vi.fn() } as unknown as AudioApi;
    render(AudioSettings, { context: setAppContextForTest({ audio }) });
    const input = screen.getByTestId("audio-recent-size") as HTMLInputElement;
    expect(input.value).toBe("5");
    expect(input.max).toBe("10");
    await fireEvent.change(input, { target: { value: "3" } });
    expect(audio.setRecentSize).toHaveBeenCalledWith(3);
  });
});
