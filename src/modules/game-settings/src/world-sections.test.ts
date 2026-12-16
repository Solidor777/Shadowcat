import { describe, it, expect, vi } from "vitest";
import { tick } from "svelte";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import {
  ContributionRegistry,
  DocumentStore,
  SETTINGS_SECTION_CONTRACT,
  SYSTEM_CONTRACT,
  type ModuleManifest,
  type WireDocument,
} from "@shadowcat/core";
import { SettingsNav } from "@shadowcat/ui-kit";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import MockSection from "./__fixtures__/MockSection.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

/** A store holding `docs`.
 * @returns The seeded store.
 * @example
 * storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
 */
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

/** A manifest with no requirements.
 * @returns The manifest.
 * @example
 * manifest("mock-mod", "Mock module");
 */
function manifest(id: string, name: string, provides: ModuleManifest["provides"] = []): ModuleManifest {
  return { id, version: "0.1.0", name, dependencies: {}, requires: [], provides };
}

/** Contributes one world-scope section under `module`.
 * @example
 * contribute(registry, "mock-mod", "mock:flag", "Mock flag");
 */
function contribute(registry: ContributionRegistry, module: string, id: string, label: string): void {
  registry.contribute(
    { id, contract: SETTINGS_SECTION_CONTRACT, component: MockSection, props: { label }, settingsSection: { labelKey: label, scope: "world" } },
    { module },
  );
}

/** Renders the panel for a GM over a world-settings document.
 * @returns The nav and the render result.
 * @example
 * renderPanel(new ContributionRegistry(), []);
 */
function renderPanel(contributions: ContributionRegistry, manifests: ModuleManifest[], settingsNav = new SettingsNav()) {
  const documents = storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
  const view = render(GameSettingsPanel, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents, contributions, settingsNav, activeModuleManifests: () => manifests }),
  });
  return { view, settingsNav };
}

describe("GameSettingsPanel world sections follow contributions, not documents", () => {
  /** Applies one unrelated document change to `documents`. */
  function changeDocuments(documents: DocumentStore): void {
    documents.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws2") }] });
  }

  it("keeps a module field mounted, with its typed text, when a document changes", async () => {
    const contributions = new ContributionRegistry();
    contribute(contributions, "mock-mod", "mock:flag", "Mock flag");
    const documents = storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents, contributions, activeModuleManifests: () => [manifest("mock-mod", "Mock module")] }),
    });
    const input = screen.getByLabelText("Mock flag") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "half typed" } });
    const entries = vi.spyOn(contributions, "entriesFor");
    changeDocuments(documents);
    await tick();
    expect(screen.getByLabelText("Mock flag")).toBe(input);
    expect(input.value).toBe("half typed");
    expect(entries).not.toHaveBeenCalled();
  });

  it("shows a module's section enabled while the panel is open and drops it when the module is disabled", async () => {
    const contributions = new ContributionRegistry();
    const { view } = renderPanel(contributions, [manifest("mock-mod", "Mock module")]);
    expect(view.container.querySelector("[data-category='module:mock-mod']")).toBeNull();
    contribute(contributions, "mock-mod", "mock:flag", "Mock flag");
    await tick();
    expect(view.container.querySelector("[data-category='module:mock-mod']")?.textContent?.trim()).toBe("Mock module");
    contributions.removeModule("mock-mod");
    await tick();
    expect(view.container.querySelector("[data-category='module:mock-mod']")).toBeNull();
  });
});

describe("GameSettingsPanel world sections", () => {
  it("lists a module's world section as its own category under Modules", () => {
    const contributions = new ContributionRegistry();
    contribute(contributions, "mock-mod", "mock:flag", "Mock flag");
    const { view } = renderPanel(contributions, [manifest("mock-mod", "Mock module")]);
    const button = view.container.querySelector("[data-category='module:mock-mod']");
    expect(button?.textContent?.trim()).toBe("Mock module");
    expect(screen.getByRole("heading", { level: 3, name: "settings.group.modules" })).toBeTruthy();
    expect(screen.getByLabelText("Mock flag")).toBeTruthy();
  });

  it("lists the game system module's world section under Game system", () => {
    const contributions = new ContributionRegistry();
    contribute(contributions, "mock-system", "mock:rule", "Mock rule");
    const { view } = renderPanel(contributions, [
      manifest("mock-system", "Mock system", [{ contract: SYSTEM_CONTRACT, cardinality: "singleton" }]),
    ]);
    expect(view.container.querySelector("[data-category='module:mock-system']")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "gameSettings.group.system" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 3, name: "settings.group.modules" })).toBeNull();
  });

  it("leaves user-scope sections out", () => {
    const contributions = new ContributionRegistry();
    contributions.contribute(
      { id: "mock:user", contract: SETTINGS_SECTION_CONTRACT, component: MockSection, props: { label: "User flag" }, settingsSection: { labelKey: "User flag" } },
      { module: "mock-mod" },
    );
    renderPanel(contributions, [manifest("mock-mod", "Mock module")]);
    expect(screen.queryByLabelText("User flag")).toBeNull();
  });

  it("opens the requested category and clears the request", async () => {
    const settingsNav = new SettingsNav();
    settingsNav.open("game-settings:panel", "combat");
    const { view } = renderPanel(new ContributionRegistry(), [], settingsNav);
    await tick();
    expect(view.container.querySelector("[data-category='combat']")!.getAttribute("aria-current")).toBe("page");
    expect(settingsNav.pending("game-settings:panel")).toBeNull();
  });

  it("opens a category requested after mount", async () => {
    const { view, settingsNav } = renderPanel(new ContributionRegistry(), []);
    await fireEvent.click(view.container.querySelector("[data-category='all']")!);
    settingsNav.open("game-settings:panel", "audio");
    await tick();
    expect(view.container.querySelector("[data-category='audio']")!.getAttribute("aria-current")).toBe("page");
    expect(settingsNav.pending("game-settings:panel")).toBeNull();
  });
});
