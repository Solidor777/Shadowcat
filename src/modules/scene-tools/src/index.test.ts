import { afterEach, describe, it, expect, vi } from "vitest";
import { ContributionRegistry, HookBus, KeybindingsController, SETTINGS_SECTION_CONTRACT, silentLogger, type KeybindingOptions } from "@shadowcat/core";
import { sceneTools } from "./index";
import { toolControllerHost } from "./toolControllerHost.svelte";

describe("scene-tools module", () => {
  it("requires the settings section contract", () => {
    expect(sceneTools.manifest.requires).toContain(SETTINGS_SECTION_CONTRACT);
  });

  it("registers scene-tools.toolLabels as a user appearance select of names and hold, names by default", () => {
    const contributions = new ContributionRegistry();
    sceneTools.register({ contributions, keybindings: { register: () => ({ dispose() {}, conflictsWith: null }) } } as never);
    const section = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT).find((c) => c.id === "scene-tools.toolLabels");
    expect(section).toBeDefined();
    expect(section!.settingsSection).toMatchObject({ labelKey: "tools.labels", category: "appearance", scope: "user" });
    const field = (section!.props as { field: { kind: string; get: () => string; options: { value: string; labelKey: string }[] } }).field;
    expect(field.kind).toBe("select");
    expect(field.get()).toBe("names");
    expect(field.options).toEqual([
      { value: "names", labelKey: "tools.labelsNames" },
      { value: "hold", labelKey: "tools.labelsHold" },
    ]);
  });

  it("declares the Options panel docked for a GM and closed by default for every non-GM role", () => {
    const contributions = new ContributionRegistry();
    sceneTools.register({ contributions, keybindings: { register: () => ({ dispose() {}, conflictsWith: null }) } } as never);
    const options = contributions.contributionsFor("shadowcat.panel").find((c) => c.id === "scene-tools:options");
    const placement = options!.panel!.defaultPlacement as { kind: "docked"; startClosed: readonly string[] };
    expect(placement.kind).toBe("docked");
    expect(placement.startClosed).toEqual(["player", "spectator"]);
    expect(placement.startClosed).not.toContain("gm");
  });

  it("registers the grid edit keys, and each one steps the mounted controller's grid draft", () => {
    const registered = new Map<string, { defaultCombo: string; labelKey: string; action: () => void; when?: () => boolean }>();
    const keybindings = { register: (id: string, opts: { defaultCombo: string; labelKey: string; action: () => void; when?: () => boolean }) => (registered.set(id, opts), { dispose() {}, conflictsWith: null }) };
    sceneTools.register({ contributions: new ContributionRegistry(), keybindings } as never);
    expect(registered.size).toBe(17);
    expect(registered.get("grid-right")?.defaultCombo).toBe("ArrowRight");
    expect(registered.get("grid-sizeUp-big")?.defaultCombo).toBe("Shift+Equal");
    expect(registered.get("grid-keep")?.defaultCombo).toBe("Enter");
    const stepGrid = vi.fn();
    const keepGrid = vi.fn();
    toolControllerHost.current = { stepGrid, keepGrid, active: "select" } as never;
    expect(registered.get("grid-right")!.when!()).toBe(false);
    toolControllerHost.current = { stepGrid, keepGrid, active: "grid" } as never;
    expect(registered.get("grid-right")!.when!()).toBe(true);
    registered.get("grid-scaleDown-big")!.action();
    registered.get("grid-keep")!.action();
    toolControllerHost.current = null;
    expect(stepGrid).toHaveBeenCalledWith("scaleDown", true);
    expect(keepGrid).toHaveBeenCalledTimes(1);
  });

  describe("Enter while the grid tool is active, through the real keybindings controller", () => {
    /** Registers the module on a real controller, mounts a stub grid controller, and returns what the tests press keys against. */
    function mount() {
      const controller = new KeybindingsController(new HookBus(silentLogger), window);
      // The module sees a registrar already scoped to its own id.
      const keybindings = { register: (id: string, opts: KeybindingOptions) => controller.register("scene-tools", id, opts) };
      sceneTools.register({ contributions: new ContributionRegistry(), keybindings } as never);
      const keepGrid = vi.fn();
      const cancelGrid = vi.fn();
      toolControllerHost.current = { stepGrid: vi.fn(), keepGrid, cancelGrid, active: "grid" } as never;
      const cancel = document.createElement("button");
      cancel.addEventListener("click", () => cancelGrid());
      const tab = document.createElement("div");
      tab.setAttribute("role", "tab");
      tab.tabIndex = 0;
      const plain = document.createElement("div");
      document.body.append(cancel, tab, plain);
      return { controller, keepGrid, cancelGrid, cancel, tab, plain };
    }

    /** Presses Enter on `el` and lets the async hook dispatch settle; returns the event. */
    async function pressEnter(el: Element): Promise<KeyboardEvent> {
      const event = new KeyboardEvent("keydown", { code: "Enter", key: "Enter", bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 0));
      return event;
    }

    afterEach(() => {
      toolControllerHost.current = null;
      document.body.replaceChildren();
    });

    it("keeps the draft on the document body", async () => {
      const m = mount();
      const event = await pressEnter(document.body);
      expect(m.keepGrid).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      m.controller.dispose();
    });

    it("keeps the draft on a non-interactive element", async () => {
      const m = mount();
      await pressEnter(m.plain);
      expect(m.keepGrid).toHaveBeenCalledTimes(1);
      m.controller.dispose();
    });

    it("leaves Enter on a focused Cancel button to the button, so the draft is not kept", async () => {
      const m = mount();
      const event = await pressEnter(m.cancel);
      expect(m.keepGrid).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
      m.controller.dispose();
    });

    it("leaves Enter on another interactive widget, such as a tab, to that widget", async () => {
      const m = mount();
      const event = await pressEnter(m.tab);
      expect(m.keepGrid).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
      m.controller.dispose();
    });
  });
});
