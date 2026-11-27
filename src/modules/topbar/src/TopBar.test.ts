import { test, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { PanelsBridge } from "@shadowcat/ui-kit";
import { silentLogger } from "@shadowcat/core";
import type { PanelsApi, PanelsChipsView } from "@shadowcat/ui-kit";
import TopBar from "./TopBar.svelte";

afterEach(() => cleanup());

// jsdom has no layout, so it lacks scrollIntoView; the original (absent) value comes back after each test.
const originalScrollIntoView = Element.prototype.scrollIntoView;
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

function boundBridge(isOpen: (id: string) => boolean = () => false): {
  bridge: PanelsBridge;
  toggles: string[];
  opens: string[];
  focuses: string[];
} {
  const toggles: string[] = [];
  const opens: string[] = [];
  const focuses: string[] = [];
  const bridge = new PanelsBridge(silentLogger);
  const impl: PanelsApi & PanelsChipsView = {
    open: (id) => opens.push(id),
    close: () => {},
    focus: (id) => focuses.push(id),
    toggle: (id) => toggles.push(id),
    isOpen,
    restore: () => {},
    resetLayout: () => {},
    minimized: [],
    metaMap: new Map([["chat:panel", { icon: "💬", labelKey: "chat.tab" }]]),
  };
  bridge.bind(impl);
  return { bridge, toggles, opens, focuses };
}

test("shows the launcher, the world title, presence, and a settings entry", () => {
  const { bridge } = boundBridge();
  render(TopBar, {
    context: setAppContextForTest({ world: "Rivertown", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  expect(screen.getByTestId("launcher-trigger")).toBeTruthy();
  expect(screen.getByTestId("presence")).toBeTruthy();
  expect(screen.getByTestId("topbar-settings")).toBeTruthy();
  // World title text uses the topbar.world key (test `t` echoes keys).
  expect(screen.getByTestId("topbar-title").textContent).toContain("topbar.world");
});

test("the settings entry toggles the settings panel through the bridge", async () => {
  const { bridge, toggles } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("topbar-settings"));
  expect(toggles).toEqual(["settings:panel"]);
});

/** An invite-prompt seam over a mutable dismissed flag. */
function promptSeam(
  dismissed = false,
  enabled = true,
): { isEnabled: () => Promise<boolean>; isDismissed: () => boolean; dismiss: () => void; state: { dismissed: boolean } } {
  const state = { dismissed };
  return {
    isEnabled: async () => enabled,
    isDismissed: () => state.dismissed,
    dismiss: () => void (state.dismissed = true),
    state,
  };
}

test("a GM sees an Invite players button that opens the settings panel", async () => {
  const { bridge, opens } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ role: "gm", panels: bridge }) });
  const button = screen.getByTestId("topbar-invite");
  expect(button.textContent).toContain("topbar.invite");
  expect(button.getAttribute("data-tour")).toBe("topbar.invite");
  await fireEvent.click(button);
  expect(opens).toEqual(["settings:panel"]);
});

test("a player has no Invite players button", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ role: "player", panels: bridge }) });
  expect(screen.queryByTestId("topbar-invite")).toBeNull();
});

test("the invite prompt shows for a GM alone in the world and Later dismisses it", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam();
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  expect(await screen.findByTestId("invite-prompt")).toBeTruthy();
  await fireEvent.click(await screen.findByTestId("invite-prompt-later"));
  expect(seam.state.dismissed).toBe(true);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt's Create invite opens the settings panel and dismisses the prompt", async () => {
  const { bridge, opens } = boundBridge();
  const seam = promptSeam();
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  await fireEvent.click(await screen.findByTestId("invite-prompt-create"));
  expect(opens).toEqual(["settings:panel"]);
  expect(seam.state.dismissed).toBe(true);
});

test("the invite prompt stays hidden once dismissed, once another member joined, and for a player", () => {
  const { bridge } = boundBridge();
  const alone = new Map([["u1", "Ada"]]);
  const withPlayer = new Map([["u1", "Ada"], ["u2", "Bo"]]);
  render(TopBar, { props: { invitePrompt: promptSeam(true) }, context: setAppContextForTest({ role: "gm", panels: bridge, members: alone }) });
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  cleanup();
  render(TopBar, { props: { invitePrompt: promptSeam() }, context: setAppContextForTest({ role: "gm", panels: bridge, members: withPlayer }) });
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  cleanup();
  render(TopBar, { props: { invitePrompt: promptSeam() }, context: setAppContextForTest({ role: "player", panels: bridge, members: alone }) });
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt yields while the settings panel is open", () => {
  const { bridge } = boundBridge((id) => id === "settings:panel");
  render(TopBar, {
    props: { invitePrompt: promptSeam() },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt stays hidden while the roster is still empty", () => {
  const { bridge } = boundBridge();
  render(TopBar, { props: { invitePrompt: promptSeam() }, context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map() }) });
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the Invite players button dismisses the invite prompt", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam();
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  await fireEvent.click(screen.getByTestId("topbar-invite"));
  expect(seam.state.dismissed).toBe(true);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the Invite players button focuses the settings panel and scrolls its invite section into view", async () => {
  const { bridge, focuses } = boundBridge();
  const section = document.createElement("section");
  section.setAttribute("data-tour", "settings.invites");
  document.body.append(section);
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  render(TopBar, { context: setAppContextForTest({ role: "gm", panels: bridge }) });
  await fireEvent.click(screen.getByTestId("topbar-invite"));
  // Reveal loops that earlier tests' clicks left pending may scroll the same section too.
  await vi.waitFor(() => expect(scrolled).toHaveBeenCalled());
  for (const target of scrolled.mock.instances) expect(target).toBe(section);
  expect(focuses).toEqual(["settings:panel"]);
  section.remove();
});

test("the invite card sits inside the stage, centred on its host below the stage's top controls", async () => {
  const { bridge } = boundBridge();
  const host = document.createElement("div");
  host.setAttribute("data-tour", "stage.canvas");
  host.getBoundingClientRect = () => ({ left: 100, top: 40, width: 600, height: 400 }) as DOMRect;
  document.body.append(host);
  render(TopBar, {
    props: { invitePrompt: promptSeam() },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  const card = await screen.findByTestId("invite-prompt");
  await vi.waitFor(() => expect(card.getAttribute("style")).toContain("left: 400px"));
  expect(card.getAttribute("style")).toContain("top: calc(40px");
  host.remove();
});

test("the invite prompt stays hidden when the server turned first-run guidance off", async () => {
  const { bridge } = boundBridge();
  render(TopBar, {
    props: { invitePrompt: promptSeam(false, false) },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  await vi.waitFor(() => expect(screen.getByTestId("topbar-invite")).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});
