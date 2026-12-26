import { test, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { PanelsBridge, ToursBridge } from "@shadowcat/ui-kit";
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
    place: () => {}, position: () => ({ state: "closed" as const }),
    resetLayout: () => {},
    onResized: () => () => {},
    layouts: { list: () => [], save: () => {}, load: () => {}, remove: () => {}, subscribe: () => () => {} },
    revealAnchor: () => false,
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

test("a player has Undo and Redo, greyed out while there is nothing to undo or redo", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ role: "player", panels: bridge }) });
  expect((screen.getByTestId("topbar-undo") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByTestId("topbar-redo") as HTMLButtonElement).disabled).toBe(true);
});

test("the settings entry draws an svg icon and keeps its accessible name", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ panels: bridge }) });
  const settings = screen.getByTestId("topbar-settings");
  expect(settings.querySelector("svg")).not.toBeNull();
  expect(settings.getAttribute("aria-label") ?? settings.textContent?.trim()).toBe("settings.tab");
});

test("the top bar prints the world's display name, not its id", () => {
  const { bridge } = boundBridge();
  render(TopBar, {
    context: setAppContextForTest({
      world: "w-0001",
      worldName: "Rivertown",
      panels: bridge,
      t: (k: string, p?: Record<string, unknown>) => (p ? `${k}:${Object.values(p).join(",")}` : k),
    }),
  });
  const text = screen.getByTestId("topbar-title").textContent ?? "";
  expect(text).toContain("Rivertown");
  expect(text).not.toContain("w-0001");
});

test("the top bar shows the small mark before the product name", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ panels: bridge }) });
  const mark = document.querySelector("img.app-mark");
  expect(mark?.getAttribute("width")).toBe("24");
  expect(mark?.getAttribute("alt")).toBe("");
  const name = document.querySelector(".title .app") as HTMLElement;
  expect((mark as Element).compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the settings entry toggles the settings panel through the bridge", async () => {
  const { bridge, toggles } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("topbar-settings"));
  expect(toggles).toEqual(["settings:panel"]);
});

/** Waits until the seam's guidance-switch read has resolved and the component has applied it, so an
 * absence assertion made afterwards cannot pass merely because the read is still pending.
 * @param seam The seam passed to the rendered TopBar. */
async function guidanceSettled(seam: { reads: Promise<boolean>[] }): Promise<void> {
  await vi.waitFor(() => expect(seam.reads.length).toBeGreaterThan(0));
  await Promise.all(seam.reads);
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** An invite-prompt seam over a mutable dismissed flag; `reads` holds every guidance-switch read it answered. */
function promptSeam(
  dismissed = false,
  enabled = true,
): {
  isEnabled: () => Promise<boolean>;
  isDismissed: () => boolean;
  dismiss: () => void;
  state: { dismissed: boolean };
  reads: Promise<boolean>[];
} {
  const state = { dismissed };
  const reads: Promise<boolean>[] = [];
  return {
    isEnabled: () => {
      const read = Promise.resolve(enabled);
      reads.push(read);
      return read;
    },
    reads,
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

test("the GM's top bar has one pause button, unpressed while running, and no pause-audio checkbox", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ role: "gm", panels: bridge }) });
  const pause = screen.getByTestId("topbar-pause-toggle");
  expect(pause.getAttribute("aria-pressed")).toBe("false");
  expect(pause.textContent).toContain("topbar.pause.pause");
  expect(pause.querySelector("svg")).not.toBeNull();
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  expect(screen.queryByTestId("topbar-pause-audio")).toBeNull();
});

test("every GM top-bar button draws an icon", () => {
  const { bridge } = boundBridge();
  render(TopBar, { context: setAppContextForTest({ role: "gm", panels: bridge }) });
  for (const id of ["topbar-pause-toggle", "topbar-invite", "topbar-settings"]) {
    expect(screen.getByTestId(id).querySelector("svg")).not.toBeNull();
  }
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

test("the invite prompt stays hidden once dismissed, once another member joined, and for a player", async () => {
  const { bridge } = boundBridge();
  const alone = new Map([["u1", "Ada"]]);
  const withPlayer = new Map([["u1", "Ada"], ["u2", "Bo"]]);
  // Positive control: the same setup with nothing suppressing the card shows it.
  const control = promptSeam();
  render(TopBar, { props: { invitePrompt: control }, context: setAppContextForTest({ role: "gm", panels: bridge, members: alone }) });
  expect(await screen.findByTestId("invite-prompt")).toBeTruthy();
  cleanup();

  const dismissed = promptSeam(true);
  render(TopBar, { props: { invitePrompt: dismissed }, context: setAppContextForTest({ role: "gm", panels: bridge, members: alone }) });
  await guidanceSettled(dismissed);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  cleanup();

  const joined = promptSeam();
  render(TopBar, { props: { invitePrompt: joined }, context: setAppContextForTest({ role: "gm", panels: bridge, members: withPlayer }) });
  await guidanceSettled(joined);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  cleanup();

  const asPlayer = promptSeam();
  render(TopBar, { props: { invitePrompt: asPlayer }, context: setAppContextForTest({ role: "player", panels: bridge, members: alone }) });
  await guidanceSettled(asPlayer);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt yields while the settings panel is open", async () => {
  const { bridge } = boundBridge((id) => id === "settings:panel");
  const seam = promptSeam();
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  await guidanceSettled(seam);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt stays hidden while the roster is still empty and shows once the GM is listed", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam();
  const members = new SvelteMap<string, string>();
  render(TopBar, { props: { invitePrompt: seam }, context: setAppContextForTest({ role: "gm", panels: bridge, members }) });
  await guidanceSettled(seam);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  members.set("u1", "Ada");
  expect(await screen.findByTestId("invite-prompt")).toBeTruthy();
});

test("the Invite players button dismisses the invite prompt", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam();
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  expect(await screen.findByTestId("invite-prompt")).toBeTruthy();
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

test("the invite card is placed on screen by the shared card placement", async () => {
  const { bridge } = boundBridge();
  render(TopBar, {
    props: { invitePrompt: promptSeam() },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  const card = await screen.findByTestId("invite-prompt");
  expect(card.style.left).not.toBe("");
  expect(card.style.top).not.toBe("");
});

test("the invite prompt stays hidden when the server turned first-run guidance off", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam(false, false);
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, members: new Map([["u1", "Ada"]]) }),
  });
  await guidanceSettled(seam);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
});

test("the invite prompt waits while a tour offer or tour is pending and shows once it clears", async () => {
  const { bridge } = boundBridge();
  const seam = promptSeam();
  const tours = new ToursBridge();
  tours.report(true);
  render(TopBar, {
    props: { invitePrompt: seam },
    context: setAppContextForTest({ role: "gm", panels: bridge, tours, members: new Map([["u1", "Ada"]]) }),
  });
  await guidanceSettled(seam);
  expect(screen.queryByTestId("invite-prompt")).toBeNull();
  tours.report(false);
  expect(await screen.findByTestId("invite-prompt")).toBeTruthy();
});
