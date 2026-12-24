import { test, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { promptDialog, ICONS, t, type PromptOptions } from "@shadowcat/ui-kit";
import { DocumentStore, type KeybindingOptions, type WireOperation } from "@shadowcat/core";
import TopBar from "./TopBar.svelte";
import SessionPauseBanner from "./SessionPauseBanner.svelte";
import { topBar } from "./index";
import { ContributionRegistry, STAGE_OVERLAY_CONTRACT } from "@shadowcat/core";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// The prompt is a shared modal host that needs a mounted DialogHost; the test drives the answer.
vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  promptDialog: vi.fn(),
}));
const prompt = vi.mocked(promptDialog);

afterEach(() => cleanup());

/** A store holding a world-settings document with the given session block. */
function storeWith(session: { paused: boolean; message?: string; pauseAudio: boolean } | undefined): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", session ? { session } : {}, "ws1") }],
  });
  return store;
}

test("the banner shows the title and the note on separate lines, and a note with markup stays inert text", () => {
  const store = storeWith({ paused: true, message: "<img src=x onerror=alert(1)>", pauseAudio: false });
  const { container } = render(SessionPauseBanner, { context: setAppContextForTest({ documents: store, store }) });
  const banner = screen.getByTestId("session-pause-banner");
  expect(banner.getAttribute("role")).toBe("status");
  expect(screen.getByTestId("session-pause-title").textContent).toBe("topbar.pause.banner");
  expect(screen.getByTestId("session-pause-note").textContent).toBe("<img src=x onerror=alert(1)>");
  expect(container.querySelector("img")).toBeNull();
});

test("a pause with the note \"Back in five minutes\" shows both lines in the status region and a tint over the stage", () => {
  render(SessionPauseBanner, { context: setAppContextForTest({ documents: storeWith({ paused: true, message: "Back in five minutes", pauseAudio: false }) }) });
  const banner = screen.getByRole("status");
  expect(banner.textContent).toContain("topbar.pause.banner");
  expect(banner.textContent).toContain("Back in five minutes");
  expect(screen.getByTestId("session-pause-tint")).toBeTruthy();
});

test("the topbar contributes the banner into the stage overlay and the top bar no longer renders it", () => {
  expect(topBar.manifest.provides).toContainEqual({ contract: STAGE_OVERLAY_CONTRACT, cardinality: "multi" });
  const contributions = new ContributionRegistry();
  topBar.register({ contributions, keybindings: { register: () => ({}) }, logger: { warn: () => {} }, settings: { getUser: () => ({}), setUser: async () => {} } } as never);
  expect(contributions.contributionsFor(STAGE_OVERLAY_CONTRACT).map((c) => c.id)).toEqual(["topbar:pause-banner"]);
  render(TopBar, { context: setAppContextForTest({ role: "player", documents: storeWith({ paused: true, message: "Back in five minutes", pauseAudio: false }) }) });
  expect(screen.queryByTestId("session-pause-banner")).toBeNull();
  expect(screen.queryByText("Back in five minutes")).toBeNull();
});

test("the banner shows the plain pause text without a message and is absent when not paused", () => {
  render(SessionPauseBanner, { context: setAppContextForTest({ documents: storeWith({ paused: true, pauseAudio: false }) }) });
  expect(screen.getByTestId("session-pause-banner").textContent).toContain("topbar.pause.banner");
  expect(screen.queryByTestId("session-pause-note")).toBeNull();
  cleanup();
  render(SessionPauseBanner, { context: setAppContextForTest({ documents: storeWith({ paused: false, pauseAudio: false }) }) });
  expect(screen.queryByTestId("session-pause-banner")).toBeNull();
  expect(screen.queryByTestId("session-pause-tint")).toBeNull();
});

test("a player sees no pause toggle", () => {
  render(TopBar, { context: setAppContextForTest({ role: "player", documents: storeWith({ paused: true, pauseAudio: false }) }) });
  expect(screen.queryByTestId("topbar-pause-toggle")).toBeNull();
});

test("the GM's resume button writes the session block with the stored block as the pre-image", async () => {
  const sent: WireOperation[][] = [];
  const session = { paused: true, message: "Break", pauseAudio: true };
  render(TopBar, {
    context: setAppContextForTest({ role: "gm", documents: storeWith(session), dispatchIntent: (ops: WireOperation[]) => void sent.push(ops) }),
  });
  await fireEvent.click(screen.getByTestId("topbar-pause-toggle"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject([{ op: "update", doc_id: "ws1", changes: [{ path: "/engine/session", old: session, new: { paused: false, pauseAudio: true } }] }]);
});

test("the GM's pause button asks for a message, then writes it; dismissing the prompt writes nothing", async () => {
  const sent: WireOperation[][] = [];
  render(TopBar, {
    context: setAppContextForTest({ role: "gm", documents: storeWith(undefined), dispatchIntent: (ops: WireOperation[]) => void sent.push(ops) }),
  });
  prompt.mockResolvedValueOnce("  Back in five  ");
  await fireEvent.click(screen.getByTestId("topbar-pause-toggle"));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject([{ changes: [{ path: "/engine/session", old: null, new: { paused: true, pauseAudio: false, message: "Back in five" } }] }]);

  prompt.mockResolvedValueOnce(null);
  await fireEvent.click(screen.getByTestId("topbar-pause-toggle"));
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  await Promise.resolve();
  expect(sent).toHaveLength(1);

  // The validator the prompt receives enforces the server's limits.
  const opts = prompt.mock.calls[0][1] as PromptOptions;
  expect(opts.validate!("ok")).toBeNull();
  expect(opts.validate!("x".repeat(281))).toBe("topbar.pause.messageTooLong");
  expect(opts.validate!("a\nb")).toBe("topbar.pause.messageInvalid");
});

test("the pause prompt's field label is one word", () => {
  const label = t("topbar.pause.promptLabel");
  expect(label).toBe("Note");
  expect(label.split(/\s+/)).toHaveLength(1);
});

test("a paused session shows the one toggle as Unpause and pressed, and the top bar has no audio switch", () => {
  render(TopBar, { context: setAppContextForTest({ role: "gm", documents: storeWith({ paused: true, message: "Break", pauseAudio: true }) }) });
  const toggle = screen.getByTestId("topbar-pause-toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(toggle.textContent).toContain("topbar.pause.resume");
  expect(screen.queryByTestId("topbar-pause-audio")).toBeNull();
});

test("the GM registers the pause keybinding on mount and disposes it on unmount; a player registers no pause binding", () => {
  const dispose = vi.fn();
  const register = vi.fn((_id: string, _opts: KeybindingOptions) => ({ dispose, conflictsWith: null }));
  const { unmount } = render(TopBar, { props: { registerKeybinding: register }, context: setAppContextForTest({ role: "gm", documents: storeWith(undefined) }) });
  const pause = register.mock.calls.filter((call) => call[0] === "toggle-pause");
  expect(pause).toHaveLength(1);
  expect(pause[0][1].defaultCombo).toBe("Alt+KeyP");
  unmount();
  expect(dispose).toHaveBeenCalledTimes(register.mock.calls.length);
  cleanup();
  const playerRegister = vi.fn((_id: string, _opts: KeybindingOptions) => ({ dispose, conflictsWith: null }));
  render(TopBar, { props: { registerKeybinding: playerRegister }, context: setAppContextForTest({ role: "player", documents: storeWith(undefined) }) });
  expect(playerRegister.mock.calls.map((call) => call[0])).not.toContain("toggle-pause");
});

test("the pause button draws a plain pause while running and a plain play while paused", () => {
  /** Normalises an icon's markup the way the DOM serialises it. */
  const markup = (svg: string): string => {
    const probe = document.createElement("span");
    probe.innerHTML = svg;
    return probe.innerHTML;
  };
  const running = render(TopBar, { context: setAppContextForTest({ role: "gm", documents: storeWith({ paused: false, pauseAudio: false }) }) });
  expect(screen.getByTestId("topbar-pause-toggle").querySelector(".icon")!.innerHTML).toBe(markup(ICONS.pausePlain));
  running.unmount();
  render(TopBar, { context: setAppContextForTest({ role: "gm", documents: storeWith({ paused: true, pauseAudio: false }) }) });
  expect(screen.getByTestId("topbar-pause-toggle").querySelector(".icon")!.innerHTML).toBe(markup(ICONS.play));
});
