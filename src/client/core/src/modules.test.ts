import { expect, test, vi } from "vitest";
import { ModuleRegistry, checkSatisfiability, type Module } from "./modules";
import type { ModuleManifest } from "./manifest";
import { HookBus } from "./hooks";
import { ServiceRegistry } from "./services";
import { MiddlewareChain } from "./middleware";
import { DocumentStore } from "./store";
import { OptimisticClient } from "./optimistic";
import { ContributionRegistry } from "./contributions";
import { silentLogger } from "./logger";
import { I18n } from "./i18n";
import { KeybindingsController } from "./keybindings";
import { UserModuleSettings } from "./module-settings";
import { TabToolRegistry } from "./tab-tools";
import type { WireOperation } from "./wire";

function deps() {
  const hooks = new HookBus(silentLogger);
  return {
    keybindings: new KeybindingsController(hooks),
    hooks,
    services: new ServiceRegistry(),
    middleware: new MiddlewareChain(),
    store: new DocumentStore(),
    client: new OptimisticClient(),
    logger: silentLogger,
    contributions: new ContributionRegistry(),
    i18n: new I18n("en", { en: {} }),
    dispatchIntent: (_ops: WireOperation[]) => true,
    userSettings: new UserModuleSettings({}, async () => {}),
    tabTools: new TabToolRegistry(),
  };
}

function mod(id: string, dependencies: Record<string, string>, register = vi.fn()): Module {
  return { manifest: { id, version: "1.0.0", dependencies }, register };
}

test("activates a contract provider before a requirer (topological by contract)", async () => {
  const order: string[] = [];
  const r = new ModuleRegistry(deps());
  r.add({
    manifest: { id: "combat", version: "1.0.0", dependencies: {}, requires: ["s:sidebar"] },
    register: vi.fn(() => {
      order.push("combat");
    }),
  });
  r.add({
    manifest: {
      id: "sidebar", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }],
    },
    register: vi.fn(() => {
      order.push("sidebar");
    }),
  });
  await r.activate();
  expect(order).toEqual(["sidebar", "combat"]);
});

test("does not activate a module whose required contract has no provider", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add({
    manifest: { id: "combat", version: "1.0.0", dependencies: {}, requires: ["s:missing"] },
    register: reg,
  });
  await r.activate();
  expect(reg).not.toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "combat")!.active).toBe(false);
});

test("a bare-string requires entry activates once any active provider exists, regardless of version", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add({
    manifest: { id: "combat", version: "1.0.0", dependencies: {}, requires: ["s:sidebar"] },
    register: reg,
  });
  r.add({
    manifest: {
      id: "sidebar", version: "0.0.1", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }],
    },
    register: vi.fn(),
  });
  await r.activate();
  expect(reg).toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "combat")!.active).toBe(true);
});

test("a version-ranged requires entry activates when the active provider's version satisfies it", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add({
    manifest: {
      id: "combat", version: "1.0.0", dependencies: {},
      requires: [{ contract: "s:sidebar", version: "^2.0.0" }],
    },
    register: reg,
  });
  r.add({
    manifest: {
      id: "sidebar", version: "2.3.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }],
    },
    register: vi.fn(),
  });
  await r.activate();
  expect(reg).toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "combat")!.active).toBe(true);
});

test("a version-ranged requires entry does not activate when no active provider's version satisfies it", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add({
    manifest: {
      id: "combat", version: "1.0.0", dependencies: {},
      requires: [{ contract: "s:sidebar", version: "^2.0.0" }],
    },
    register: reg,
  });
  r.add({
    manifest: {
      id: "sidebar", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }],
    },
    register: vi.fn(),
  });
  await r.activate();
  expect(reg).not.toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "combat")!.active).toBe(false);
});

test("a version-ranged requires entry activates when at least one of multiple providers satisfies it", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add({
    manifest: {
      id: "combat", version: "1.0.0", dependencies: {},
      requires: [{ contract: "s:sidebar", version: "^2.0.0" }],
    },
    register: reg,
  });
  r.add({
    manifest: {
      id: "sidebar-old", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "multi" }],
    },
    register: vi.fn(),
  });
  r.add({
    manifest: {
      id: "sidebar-new", version: "2.1.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "multi" }],
    },
    register: vi.fn(),
  });
  await r.activate();
  expect(reg).toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "combat")!.active).toBe(true);
});

test("a singleton contract collision is reported but does not abort activation of other modules", async () => {
  const warnings: string[] = [];
  const logger = { ...silentLogger, warn: (m: string) => warnings.push(m) };
  const r = new ModuleRegistry({ ...deps(), logger });
  const registerA = vi.fn();
  const registerB = vi.fn();
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: registerA,
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: registerB,
  });
  r.add({ manifest: { id: "c", version: "1.0.0", dependencies: {} }, register: vi.fn() });
  await expect(r.activate()).resolves.toBeDefined();
  expect(r.list().find((m) => m.id === "a")!.active).toBe(true);
  // b loses the collision (a activated first in insertion/topological order), but still
  // activates in full — only its claim to the contested contract is demoted.
  expect(r.list().find((m) => m.id === "b")!.active).toBe(true);
  expect(registerB).toHaveBeenCalled();
  // An unrelated sibling module is unaffected by b's collision.
  expect(r.list().find((m) => m.id === "c")!.active).toBe(true);
  expect(warnings.some((w) => w.includes("singleton") && w.includes("s:sidebar"))).toBe(true);
});

test("priority decides the singleton winner regardless of registration order", async () => {
  const r = new ModuleRegistry(deps());
  let aIsSingletonProvider = false;
  let bIsSingletonProvider = false;
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: (ctx) => {
      aIsSingletonProvider = ctx.isSingletonProvider("s:sidebar");
    },
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton", priority: 10 }] },
    register: (ctx) => {
      bIsSingletonProvider = ctx.isSingletonProvider("s:sidebar");
    },
  });
  await r.activate();
  expect(aIsSingletonProvider).toBe(false);
  expect(bIsSingletonProvider).toBe(true);
});

test("an already-active provider is stable against a later higher-priority latecomer", async () => {
  const r = new ModuleRegistry(deps());
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: vi.fn(),
  });
  await r.activate();
  expect(r.list().find((m) => m.id === "a")!.active).toBe(true);

  const registerB = vi.fn();
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton", priority: 100 }] },
    register: registerB,
  });
  await r.activate();
  // a remains the active provider: activation never unseats a live provider's
  // registrations, regardless of a later-registered higher-priority latecomer.
  expect(r.list().find((m) => m.id === "b")!.active).toBe(true);
  expect(registerB).toHaveBeenCalled();
  expect(r.declarations().find((d) => d.module_id === "a")!.provides).toEqual([
    { contract: "s:sidebar", cardinality: "singleton" },
  ]);
  expect(r.declarations().find((d) => d.module_id === "b")!.provides).toEqual([]);
});

test("isSingletonProvider reflects the outcome, including for an unclaimed contract", async () => {
  const r = new ModuleRegistry(deps());
  let winnerUnclaimed = false;
  let loserClaimed = false;
  let loserUnclaimed = false;
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: (ctx) => {
      winnerUnclaimed = ctx.isSingletonProvider("s:other");
    },
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: (ctx) => {
      loserClaimed = ctx.isSingletonProvider("s:sidebar");
      loserUnclaimed = ctx.isSingletonProvider("s:other");
    },
  });
  await r.activate();
  expect(winnerUnclaimed).toBe(true);
  expect(loserClaimed).toBe(false);
  expect(loserUnclaimed).toBe(true);
});

test("declarations() excludes a demoted contract from the losing module's provides", async () => {
  const r = new ModuleRegistry(deps());
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: vi.fn(),
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:sidebar", cardinality: "singleton" }] },
    register: vi.fn(),
  });
  await r.activate();
  const decls = r.declarations();
  expect(decls.find((d) => d.module_id === "a")!.provides).toEqual([
    { contract: "s:sidebar", cardinality: "singleton" },
  ]);
  expect(decls.find((d) => d.module_id === "b")!.provides).toEqual([]);
});

test("a module whose register() throws is left inactive but a sibling module still activates (containment)", async () => {
  const warnings: string[] = [];
  const logger = { ...silentLogger, warn: (m: string) => warnings.push(m) };
  const r = new ModuleRegistry({ ...deps(), logger });
  const sibling = vi.fn();
  r.add({
    manifest: { id: "broken", version: "1.0.0", dependencies: {} },
    register: () => {
      throw new Error("boom");
    },
  });
  r.add({ manifest: { id: "sibling", version: "1.0.0", dependencies: {} }, register: sibling });
  await expect(r.activate()).resolves.toBeDefined();
  expect(r.list().find((m) => m.id === "broken")!.active).toBe(false);
  expect(r.list().find((m) => m.id === "sibling")!.active).toBe(true);
  expect(sibling).toHaveBeenCalledOnce();
  expect(warnings.some((w) => w.includes("broken") && w.includes("boom"))).toBe(true);
});

test("activate() containment survives unload() itself throwing during rollback", async () => {
  const warnings: string[] = [];
  const logger = { ...silentLogger, warn: (m: string) => warnings.push(m) };
  const contributions = new ContributionRegistry();
  vi.spyOn(contributions, "removeModule").mockImplementation(() => {
    throw new Error("unload boom");
  });
  const r = new ModuleRegistry({ ...deps(), logger, contributions });
  const after = vi.fn();
  r.add({
    manifest: { id: "broken", version: "1.0.0", dependencies: {} },
    register: () => {
      throw new Error("register boom");
    },
  });
  r.add({ manifest: { id: "after", version: "1.0.0", dependencies: {} }, register: after });
  await expect(r.activate()).resolves.toBeDefined();
  expect(r.list().find((m) => m.id === "broken")!.active).toBe(false);
  expect(r.list().find((m) => m.id === "after")!.active).toBe(true);
  expect(after).toHaveBeenCalledOnce();
});

test("ctx.keybindings stamps the module id and unload removes the module's bindings", async () => {
  const d = deps();
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "kb", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.keybindings.register("go", { defaultCombo: "KeyG", labelKey: "kb.go", action: () => {} });
    },
  });
  await r.activate();
  expect(d.keybindings.bindingsFor("kb").map((b) => b.bindingId)).toEqual(["go"]);
  await r.unload("kb");
  expect(d.keybindings.allBindings()).toEqual([]);
});

test("activate() rolls back partial side effects when register() throws after contributing", async () => {
  const reg = new ContributionRegistry();
  const d = { ...deps(), contributions: reg };
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "throwing-module", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.contributions.contribute({ id: "p", contract: "s:sidebar", component: {} });
      throw new Error("boom mid-register");
    },
  });
  await expect(r.activate()).resolves.toBeDefined();
  expect(r.list().find((m) => m.id === "throwing-module")!.active).toBe(false);
  expect(reg.contributionsFor("s:sidebar")).toHaveLength(0);
});

test("allows two providers of a multi contract", async () => {
  const r = new ModuleRegistry(deps());
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:panel", cardinality: "multi" }] },
    register: vi.fn(),
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: {},
      provides: [{ contract: "s:panel", cardinality: "multi" }] },
    register: vi.fn(),
  });
  await r.activate();
  expect(r.list().every((m) => m.active)).toBe(true);
});

test("removes a module's contributions on unload", async () => {
  const reg = new ContributionRegistry();
  const d = { ...deps(), contributions: reg };
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "m", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.contributions.contribute({ id: "p", contract: "s:sidebar", component: {} });
    },
  });
  await r.activate();
  expect(reg.contributionsFor("s:sidebar")).toHaveLength(1);
  await r.unload("m");
  expect(reg.contributionsFor("s:sidebar")).toHaveLength(0);
});

test("ctx.i18n.addMessages merges into the shared I18n instance", async () => {
  const i18n = new I18n("en", { en: {} });
  const d = { ...deps(), i18n };
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "m", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.i18n.addMessages("en", { "m.greeting": "Hi!" });
    },
  });
  await r.activate();
  expect(i18n.t("m.greeting")).toBe("Hi!");
});

test("unload removes a module's i18n messages", async () => {
  const i18n = new I18n("en", { en: {} });
  const d = { ...deps(), i18n };
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "m", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.i18n.addMessages("en", { "m.greeting": "Hi!" });
    },
  });
  await r.activate();
  expect(i18n.t("m.greeting")).toBe("Hi!");
  await r.unload("m");
  expect(i18n.t("m.greeting")).toBe("m.greeting");
});

test("a dropped module can be added again, and its cascaded dependent comes back with it", async () => {
  const r = new ModuleRegistry(deps());
  const needed = mod("a", {});
  const dependent = vi.fn();
  r.add(needed);
  r.add(mod("b", { a: "^1.0.0" }, dependent));
  await r.activate();
  expect(() => r.add(needed)).toThrow(/already added/);
  await r.unload("a", { cascade: true, drop: true });
  r.add(needed);
  await r.activate();
  expect(dependent).toHaveBeenCalledTimes(2);
  expect(r.list().every((m) => m.active)).toBe(true);
});

test("activate calls register in dependency order", async () => {
  const order: string[] = [];
  const r = new ModuleRegistry(deps());
  r.add(mod("b", { a: "^1.0.0" }, vi.fn(() => order.push("b"))));
  r.add(mod("a", {}, vi.fn(() => order.push("a"))));
  await r.activate();
  expect(order).toEqual(["a", "b"]);
});

test("missing dependency skips the module and its dependents", async () => {
  const r = new ModuleRegistry(deps());
  const reg = vi.fn();
  r.add(mod("needs-missing", { ghost: "^1.0.0" }, reg));
  await r.activate();
  expect(reg).not.toHaveBeenCalled();
  expect(r.list().find((m) => m.id === "needs-missing")!.active).toBe(false);
});

test("incompatible dependency version is rejected", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("a", {})); // a@1.0.0
  const reg = vi.fn();
  r.add(mod("b", { a: "^2.0.0" }, reg));
  await r.activate();
  expect(reg).not.toHaveBeenCalled();
});

test("dependency cycle throws with the cycle path", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("a", { b: "^1.0.0" }));
  r.add(mod("b", { a: "^1.0.0" }));
  await expect(r.activate()).rejects.toThrow(/cycle/i);
});

test("invalid manifest is rejected at add()", () => {
  const r = new ModuleRegistry(deps());
  expect(() =>
    r.add({ manifest: { id: "", version: "1.0.0", dependencies: {} }, register: vi.fn() }),
  ).toThrow();
});

test("collectRequirements unions active modules' requirements", async () => {
  const r = new ModuleRegistry(deps());
  r.add({
    manifest: {
      id: "vision",
      version: "1.0.0",
      dependencies: {},
      requirements: [{ path_prefix: "/system/vision", caps: ["dnd5e:gm_vision"] }],
    },
    register: vi.fn(),
  });
  await r.activate();
  expect(r.collectRequirements()).toEqual([
    { path_prefix: "/system/vision", caps: ["dnd5e:gm_vision"] },
  ]);
});

test("unload removes the module's registrations and refuses depended-upon unless cascade", async () => {
  const d = deps();
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "a", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.hooks.defineHook("a:evt", { version: "1.0.0", kind: "info" });
      ctx.hooks.on("a:evt", () => {});
      ctx.services.provide("a:svc", {}, { version: "1.0.0" });
    },
  });
  r.add({
    manifest: { id: "b", version: "1.0.0", dependencies: { a: "^1.0.0" } },
    register: vi.fn(),
  });
  await r.activate();

  await expect(r.unload("a")).rejects.toThrow(/depend/i);
  await r.unload("a", { cascade: true });
  expect(d.services.has("a:svc")).toBe(false);
  expect(r.list().find((m) => m.id === "a")!.active).toBe(false);
  expect(r.list().find((m) => m.id === "b")!.active).toBe(false);
});

test("activate() returns one outcome per module, classified activated, skipped-deps-unmet and failed", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("ok", {}));
  r.add({
    manifest: { id: "needy", version: "1.0.0", dependencies: {}, requires: ["s:missing"] },
    register: vi.fn(),
  });
  r.add(
    mod(
      "boom",
      {},
      vi.fn(() => {
        throw new Error("register exploded");
      }),
    ),
  );
  const result = await r.activate();
  const byId = new Map(result.outcomes.map((o) => [o.id, o]));
  expect(result.outcomes).toHaveLength(3);
  expect(byId.get("ok")).toEqual({ id: "ok", status: "activated" });
  expect(byId.get("needy")).toEqual({ id: "needy", status: "skipped-deps-unmet" });
  expect(byId.get("boom")).toEqual({ id: "boom", status: "failed", error: "register exploded" });
});

test("activate() outcomes follow the dependency order the pass processed", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("late", { early: "*" }));
  r.add(mod("early", {}));
  const result = await r.activate();
  expect(result.outcomes.map((o) => o.id)).toEqual(["early", "late"]);
});

test("a module already active is not reported again by a later activate() pass", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("ok", {}));
  await r.activate();
  r.add(mod("second", {}));
  const result = await r.activate();
  expect(result.outcomes.map((o) => o.id)).toEqual(["second"]);
});

/** A catalog entry for `checkSatisfiability` tests. */
function entry(
  id: string,
  extra: Partial<ModuleManifest> = {},
): { id: string; manifest: ModuleManifest } {
  return { id, manifest: { id, version: "1.0.0", dependencies: {}, ...extra } };
}

test("checkSatisfiability is empty for a satisfiable set", () => {
  const catalog = [
    entry("a", { dependencies: { b: "^1.0.0" }, requires: ["ui:x"] }),
    entry("b", { provides: [{ contract: "ui:x", cardinality: "multi" }] }),
    entry("c", { conflicts: ["zzz"] }),
  ];
  expect(checkSatisfiability(["a", "b", "c"], catalog)).toEqual([]);
});

test("checkSatisfiability reports a conflict between two checked modules, and not when one is unchecked", () => {
  const catalog = [entry("a", { conflicts: ["b"] }), entry("b")];
  expect(checkSatisfiability(["a", "b"], catalog)).toEqual([
    { kind: "conflict", moduleId: "a", target: "b" },
  ]);
  expect(checkSatisfiability(["a"], catalog)).toEqual([]);
  expect(checkSatisfiability(["b"], catalog)).toEqual([]);
});

test("checkSatisfiability reports an unmet dependency: absent, unchecked and out of range", () => {
  const catalog = [
    entry("a", { dependencies: { b: "^1.0.0" } }),
    entry("b", { version: "2.0.0" }),
  ];
  const unmet = { kind: "dependency-unmet", moduleId: "a", target: "b" };
  expect(checkSatisfiability(["a"], catalog)).toEqual([unmet]);
  expect(checkSatisfiability(["a", "b"], catalog)).toEqual([unmet]);
  expect(checkSatisfiability(["a"], [entry("a", { dependencies: { gone: "*" } })])).toEqual([
    { kind: "dependency-unmet", moduleId: "a", target: "gone" },
  ]);
});

test("checkSatisfiability reports an unmet required contract, honouring a version range", () => {
  const catalog = [
    entry("a", { requires: [{ contract: "ui:x", version: "^2.0.0" }] }),
    entry("p", { provides: [{ contract: "ui:x", cardinality: "multi" }] }),
  ];
  expect(checkSatisfiability(["a", "p"], catalog)).toEqual([
    { kind: "contract-unmet", moduleId: "a", target: "ui:x" },
  ]);
  expect(checkSatisfiability(["a"], [entry("a", { requires: ["ui:x"] })])).toEqual([
    { kind: "contract-unmet", moduleId: "a", target: "ui:x" },
  ]);
});

test("checkSatisfiability collects every problem rather than stopping at the first", () => {
  const catalog = [
    entry("a", { conflicts: ["b"], dependencies: { gone: "*" }, requires: ["ui:x"] }),
    entry("b"),
  ];
  expect(checkSatisfiability(["a", "b"], catalog)).toHaveLength(3);
});

test("checkSatisfiability counts a running manifest outside the catalog, but not one the catalog owns", () => {
  const firstParty: ModuleManifest = {
    id: "core-ui",
    version: "1.0.0",
    dependencies: {},
    provides: [{ contract: "ui:x", cardinality: "multi" }],
  };
  const catalog = [entry("a", { dependencies: { "core-ui": "^1.0.0" }, requires: ["ui:x"] })];
  expect(checkSatisfiability(["a"], catalog, [firstParty])).toEqual([]);
  const owned = [...catalog, entry("core-ui")];
  expect(checkSatisfiability(["a"], owned, [firstParty])).toEqual([
    { kind: "dependency-unmet", moduleId: "a", target: "core-ui" },
    { kind: "contract-unmet", moduleId: "a", target: "ui:x" },
  ]);
});

test("ModuleRegistry.activeManifests lists only active modules", async () => {
  const r = new ModuleRegistry(deps());
  r.add(mod("on", {}));
  await r.activate();
  r.add(mod("off", { missing: "*" }));
  expect(r.activeManifests().map((m) => m.id)).toEqual(["on"]);
});

test("a module's tab tool is called <id>__<name> and goes when the module is unloaded", async () => {
  const d = deps();
  const r = new ModuleRegistry(d);
  r.add({
    manifest: { id: "dice", version: "1.0.0", dependencies: {} },
    register: (ctx) => {
      ctx.tabTools.register({ name: "roll", description: "Rolls.", input: {}, changes: false, handler: () => 4 });
    },
  });
  await r.activate();
  expect(d.tabTools.list().map((t) => t.name)).toEqual(["dice__roll"]);
  await r.unload("dice");
  expect(d.tabTools.list()).toEqual([]);
});
