import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import StatusBar from "./StatusBar.svelte";
import statusBarSource from "./StatusBar.svelte?raw";

function ctxWithAudio(audio: {
  unlock: () => Promise<void>;
  setChannel: (id: string, patch: { muted?: boolean }) => void;
  channels: Record<string, { gain: number; muted: boolean }>;
  needsGesture?: boolean;
}) {
  return setAppContextForTest({ role: "gm", audio: audio as never });
}

describe("StatusBar role and unlock styling", () => {
  it("labels the role through the statusbar.role key", () => {
    const t = vi.fn((key: string, params?: Record<string, string | number>) => (key.startsWith("role.") ? key : `${key}|role=${params?.role}`));
    const { container } = render(StatusBar, {
      context: setAppContextForTest({
        role: "gm",
        t,
        audio: { unlock: async () => {}, setChannel: () => {}, channels: { master: { gain: 1, muted: false } } } as never,
      }),
    });
    expect(container.querySelector(".statusbar span")?.textContent).toBe("statusbar.role|role=role.gm");
    expect(t).toHaveBeenCalledWith("role.gm");
  });

  it("labels a spectator with a readable name, not the raw key", () => {
    const { container } = render(StatusBar, {
      context: setAppContextForTest({
        role: "spectator",
        t: (key: string, params?: Record<string, string | number>) => i18n.t(key, params),
        audio: { unlock: async () => {}, setChannel: () => {}, channels: { master: { gain: 1, muted: false } } } as never,
      }),
    });
    expect(container.querySelector(".statusbar span")?.textContent).toBe("Role: Spectator");
  });

  it("gives the unlock button the audio-unlock class, plus needs-gesture only when the browser refused playback", () => {
    const base = { unlock: async () => {}, setChannel: () => {}, channels: { master: { gain: 1, muted: false } } };
    const first = render(StatusBar, { context: ctxWithAudio(base) });
    const quiet = first.getByTestId("audio-unlock");
    expect(quiet.classList.contains("audio-unlock")).toBe(true);
    expect(quiet.classList.contains("needs-gesture")).toBe(false);
    first.unmount();
    const second = render(StatusBar, { context: ctxWithAudio({ ...base, needsGesture: true }) });
    expect(second.getByTestId("audio-unlock").classList.contains("needs-gesture")).toBe(true);
  });
});

describe("StatusBar layout styles", () => {
  it("keeps the status items on one line and gives the dock the width the chip row measures", () => {
    expect(statusBarSource).toMatch(/\.statusbar\s*\{[^{}]*white-space:\s*nowrap/);
    expect(statusBarSource).toMatch(/\.statusbar > :not\(\.dock\)\s*\{[^{}]*flex:\s*none/);
    expect(statusBarSource).toMatch(/\.dock\s*\{[^{}]*flex:\s*1 1 0;[^{}]*min-width:\s*0/);
  });
});

describe("StatusBar audio control", () => {
  it("renders the unlock button, calls unlock on click, then shows the mute toggle", async () => {
    const unlock = vi.fn().mockResolvedValue(undefined);
    render(StatusBar, {
      context: ctxWithAudio({
        unlock,
        setChannel: () => {},
        channels: { master: { gain: 1, muted: false } },
      }),
    });
    const button = screen.getByTestId("audio-unlock");
    expect(screen.queryByTestId("audio-mute-toggle")).toBeNull();
    await fireEvent.click(button);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("audio-mute-toggle")).toBeTruthy();
    expect(screen.queryByTestId("audio-unlock")).toBeNull();
  });

  it("the mute toggle draws a different svg icon when muted and keeps its accessible name", async () => {
    const render1 = (muted: boolean) =>
      render(StatusBar, {
        context: ctxWithAudio({
          unlock: async () => {},
          setChannel: () => {},
          channels: { master: { gain: 1, muted } },
        }),
      });
    const open = render1(false);
    await fireEvent.click(open.getByTestId("audio-unlock"));
    const unmuted = await open.findByTestId("audio-mute-toggle");
    const unmutedSvg = unmuted.querySelector("svg")?.outerHTML;
    expect(unmutedSvg).toBeTruthy();
    expect(unmuted.textContent?.trim()).toBe("");
    expect(unmuted.getAttribute("aria-label")).toBe("statusbar.audio.mute");
    open.unmount();
    const closed = render1(true);
    await fireEvent.click(closed.getByTestId("audio-unlock"));
    const muted = await closed.findByTestId("audio-mute-toggle");
    expect(muted.querySelector("svg")?.outerHTML).not.toBe(unmutedSvg);
    expect(muted.getAttribute("aria-label")).toBe("statusbar.audio.unmute");
  });

  it("the mute toggle calls setChannel('master', { muted: true }) from the unmuted state", async () => {
    const setChannel = vi.fn();
    render(StatusBar, {
      context: ctxWithAudio({
        unlock: async () => {},
        setChannel,
        channels: { master: { gain: 1, muted: false } },
      }),
    });
    await fireEvent.click(screen.getByTestId("audio-unlock"));
    await fireEvent.click(await screen.findByTestId("audio-mute-toggle"));
    expect(setChannel).toHaveBeenCalledWith("master", { muted: true });
  });

  it("needsGesture true keeps the unlock button after an unlock, and clicking it calls unlock again", async () => {
    const unlock = vi.fn().mockResolvedValue(undefined);
    render(StatusBar, {
      context: ctxWithAudio({
        unlock,
        setChannel: () => {},
        channels: { master: { gain: 1, muted: false } },
        needsGesture: true,
      }),
    });
    await fireEvent.click(screen.getByTestId("audio-unlock"));
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("audio-unlock")).toBeTruthy();
    expect(screen.queryByTestId("audio-mute-toggle")).toBeNull();
    await fireEvent.click(screen.getByTestId("audio-unlock"));
    expect(unlock).toHaveBeenCalledTimes(2);
  });

  it("an unlock that clears needsGesture swaps to the mute toggle", async () => {
    const audio = {
      needsGesture: true,
      unlock: vi.fn(async () => {
        audio.needsGesture = false;
      }),
      setChannel: () => {},
      channels: { master: { gain: 1, muted: false } },
    };
    render(StatusBar, { context: ctxWithAudio(audio) });
    await fireEvent.click(screen.getByTestId("audio-unlock"));
    expect(await screen.findByTestId("audio-mute-toggle")).toBeTruthy();
    expect(screen.queryByTestId("audio-unlock")).toBeNull();
  });
});
