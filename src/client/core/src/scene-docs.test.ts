import { test, expect, describe, it } from "vitest";
import { buildSceneDoc, buildTokenDoc, buildActorDoc, buildTokenFromActor, setNameHidden, buildItemDoc, ITEM_DOC_TYPE, deterministicId, type TokenEngine, type ActorEngine, type Faction, type Condition, type SceneEngine, type SceneDimensions, type TokenVisual, type FaceVisual, type AnimatedSource } from "./scene-docs";
import {
  resolveSessionPause,
  sessionFreezes,
  resolveSceneSettings,
  resolveViewedScene,
  queryScenesInCreationOrder,
  DEFAULT_WORLD_SETTINGS,
  DEFAULT_SCENE_BOUNDS,
  MAX_SCENE_PADDING_CELLS,
  boundsForPicture,
  boundsEditForPicture,
  drawnPictureBounds,
  type WireDocument,
  type WorldSettingsEngine,
} from "./scene-docs";
import { resolveGradation, DEFAULT_GRADATION, resolveVisionModes, SEED_VISION_MODES, buildLightDoc, type LightEngine } from "./scene-docs";
import { buildRegionDoc, setRegionVisibility, type RegionEngine, type AmbientLightMode, type AmbientLightOverride } from "./scene-docs";
import {
  buildCombatDoc,
  buildCombatantDoc,
  buildEffectDoc,
  COMBAT_DOC_TYPE,
  COMBATANT_DOC_TYPE,
  RESOURCE_REGISTRY_DOC_TYPE,
  EFFECT_DOC_TYPE,
  COMBAT_HISTORY_DOC_TYPE,
  newCombatEngine,
  ENGINE_COMBAT_DEFAULTS,
  type CombatEngine,
  type CombatantEngine,
  type ResourceRegistryEngine,
  type Resource,
  type EffectEngine,
  type EffectOrigin,
} from "./scene-docs";
import { readFileSync } from "node:fs";
import {
  resolveSettingProvenance,
  type SystemDefaultsEngine,
  type CombatDefaults,
  type SettingPath,
  type SettingSource,
} from "./scene-docs";
import { DocumentStore } from "./store";
import { resolveTokenActor, resolveTokenBox } from "./actor";
import { EMPTY_FOOTPRINTS, type FootprintLookup } from "./footprints";
import { AUTHOR_CAPS, grantAuthor, envelope, isDoorWall } from "./scene-docs";
import type { DoorState } from "@shadowcat/types";
import { buildFactionRegistryDoc, buildConditionRegistryDoc, buildWorldSettingsDoc, buildLightGradationDoc, buildVisionModesDoc, buildResourceRegistryDoc, buildCombatHistoryDoc, buildSystemDefaultsDoc } from "./__fixtures__";

function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

describe("drawnPictureBounds", () => {
  const grid = { kind: "square", size: 100 };
  it("covers the picture's pixel size times its scale plus its offset", () => {
    expect(drawnPictureBounds(1400, 1050, { offsetX: 0, offsetY: 0, scale: 1 }, grid)).toEqual({ width: 14, height: 11 });
    expect(drawnPictureBounds(1400, 1050, { offsetX: 10, offsetY: 0, scale: 2 }, grid)).toEqual({ width: 29, height: 21 });
  });
  it("is null when the picture's far edge is not right of and below the origin", () => {
    expect(drawnPictureBounds(100, 100, { offsetX: -100, offsetY: 0, scale: 1 }, grid)).toBeNull();
  });
});

describe("boundsForPicture", () => {
  it("a square grid rounds each axis up to whole cells so the picture fits inside", () => {
    expect(boundsForPicture(1400, 1050, { kind: "square", size: 100 })).toEqual({ width: 14, height: 11 });
    expect(boundsForPicture(1400, 1000, { kind: "square", size: 100 })).toEqual({ width: 14, height: 10 });
    expect(boundsForPicture(10, 10, { kind: "square", size: 70 })).toEqual({ width: 1, height: 1 });
  });

  it("a hex grid reaches the picture's right and bottom edges, at least one cell per axis", () => {
    const s = 50;
    const b = boundsForPicture(1000, 775, { kind: "hex", size: s });
    // The outline's absolute edges (`Grid.authoredOutline`; render's grid test pins these to it).
    expect(1.5 * s * b.height - 0.5 * s).toBeGreaterThanOrEqual(775);
    expect(Math.sqrt(3) * s * (b.width + (b.height - 1) / 2 - 0.5)).toBeGreaterThanOrEqual(1000);
    expect(boundsForPicture(1, 1, { kind: "hex", size: s })).toEqual({ width: 1, height: 1 });
  });

  it("boundsEditForPicture sizes against the scene's grid and carries the stored bounds as the pre-image", () => {
    const scene = buildSceneDoc("w1", { bounds: { width: 5, height: 6 } }, "s1");
    const eng = scene.engine as SceneEngine;
    expect(boundsEditForPicture(eng, 1400, 1000)).toEqual({ path: "/engine/bounds", old: { width: 5, height: 6 }, value: boundsForPicture(1400, 1000, eng.grid) });
  });
});

describe("resolveSceneSettings", () => {
  it("falls back to built-in defaults when no world-settings doc and no scene overrides", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.losRestriction).toBe(DEFAULT_WORLD_SETTINGS.scene.losRestriction);
    expect(r.movementRestriction).toBe("visible");
    expect(r.diagonalRule).toBe("chebyshev");
    expect(r.gridDistance).toEqual({ perCell: 5, unit: "ft" });
  });

  it("falls back to individual pooling, then folds system < world < scene", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const bare = resolveSceneSettings(scene, storeWith(scene));
    expect(bare.fogPooling).toBe("individual");

    const sd = buildSystemDefaultsDoc("w1", { scene: { fogPooling: "shared" } });
    const system = resolveSceneSettings(scene, storeWith(sd, scene));
    expect(system.fogPooling).toBe("shared");

    const ws = buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), scene: { ...DEFAULT_WORLD_SETTINGS.scene, fogPooling: "individual" } }, "ws1");
    const world = resolveSceneSettings(scene, storeWith(sd, ws, scene));
    expect(world.fogPooling).toBe("individual");

    const overridden = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: "shared" } }, "scene1");
    const withScene = resolveSceneSettings(overridden, storeWith(sd, ws, overridden));
    expect(withScene.fogPooling).toBe("shared");
  });

  it("absent bounds resolves to DEFAULT_SCENE_BOUNDS", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.bounds).toEqual({ width: 100, height: 100 });
  });

  it("explicit bounds pass through", () => {
    const scene = buildSceneDoc("w1", { bounds: { width: 40, height: 25 } }, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.bounds).toEqual({ width: 40, height: 25 });
  });

  it("malformed bounds fail closed to the default", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    // Non-positive on either axis is degenerate for a navmesh rectangle → default.
    (scene.engine as SceneEngine).bounds = { width: 0, height: -5 } as SceneDimensions;
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.bounds).toEqual(DEFAULT_SCENE_BOUNDS);
  });

  it("absent padding resolves to 0 and an authored padding passes through", () => {
    const bare = buildSceneDoc("w1", {}, "scene1");
    expect(resolveSceneSettings(bare, storeWith(bare)).padding).toBe(0);
    const padded = buildSceneDoc("w1", { padding: 2.5 }, "scene2");
    expect(resolveSceneSettings(padded, storeWith(padded)).padding).toBe(2.5);
  });

  it("malformed padding fails closed to 0, the server's sanitize_padding_cells rule", () => {
    // Each of these would WIDEN the envelope if passed through; every one must resolve to no margin.
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "3"]) {
      const scene = buildSceneDoc("w1", {}, "scene1");
      (scene.engine as SceneEngine).padding = bad as unknown as number;
      expect(resolveSceneSettings(scene, storeWith(scene)).padding).toBe(0);
    }
    // 0 and values up to the server cap are kept as authored (the server rejects only > the cap
    // at ingress; the resolver does not clamp).
    for (const ok of [0, 1.5, MAX_SCENE_PADDING_CELLS]) {
      const scene = buildSceneDoc("w1", { padding: ok }, "scene1");
      expect(resolveSceneSettings(scene, storeWith(scene)).padding).toBe(ok);
    }
  });

  it("uses world-settings defaults over built-ins", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const ws = buildWorldSettingsDoc("w1", {
      ...DEFAULT_WORLD_SETTINGS,
      scene: { ...DEFAULT_WORLD_SETTINGS.scene, movementRestriction: "unrestricted" },
      pathfinding: { diagonalRule: "alternating" },
    }, "ws1");
    const r = resolveSceneSettings(scene, storeWith(scene, ws));
    expect(r.movementRestriction).toBe("unrestricted");
    expect(r.diagonalRule).toBe("alternating");
  });

  it("scene overrides win over world defaults", () => {
    const scene = buildSceneDoc("w1", {
      vision: { movementRestriction: "revealed", losRestriction: false, fog: null, observerVision: null, movementModel: null, fogPooling: null },
      lighting: { enabled: false, mode: null, environment: null },
      grid: { kind: "square", size: 100, distance: { perCell: 1.5, unit: "m" } },
    }, "scene1");
    const ws = buildWorldSettingsDoc("w1", DEFAULT_WORLD_SETTINGS, "ws1");
    const r = resolveSceneSettings(scene, storeWith(scene, ws));
    expect(r.movementRestriction).toBe("revealed");
    expect(r.losRestriction).toBe(false);
    expect(r.lightingEnabled).toBe(false);
    expect(r.gridDistance).toEqual({ perCell: 1.5, unit: "m" });
  });

  it("builds a world-settings doc with world scope, null parent, and the empty overlay", () => {
    const ws = buildWorldSettingsDoc("w1");
    expect(ws.doc_type).toBe("world-settings");
    expect(ws.parent_id).toBeNull();
    // The default engine body authors NO leaf: every setting falls through
    // the chain until a GM writes an override.
    expect(ws.engine).toEqual({});
  });

  it("fail-closed: partial world-settings wire doc (missing scene/pathfinding/animation) falls back to built-in defaults and does not throw", () => {
    // The overlay's ordinary shape: an engine object authoring no leaf
    // resolves every setting through the chain, never throwing.
    const scene = buildSceneDoc("w1", {}, "scene-partial");
    const partialWs: WireDocument = {
      ...buildWorldSettingsDoc("w1", DEFAULT_WORLD_SETTINGS, "ws-partial"),
      engine: {} as unknown, // missing scene, pathfinding, animation
    };
    const r = resolveSceneSettings(scene, storeWith(scene, partialWs));
    // Must not throw and must return built-in defaults, not access undefined fields.
    expect(r.movementRestriction).toBe("visible");
    expect(r.diagonalRule).toBe("chebyshev");
    expect(r.losRestriction).toBe(true);
    expect(r.fog).toBe(true);
  });

  it("movementModel defaults to grid-stepped", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const r = resolveSceneSettings(scene, storeWith());
    expect(r.movementModel).toBe("grid-stepped");
  });

  it("movementModel: world override applies", () => {
    const ws = buildWorldSettingsDoc("w1", {
      ...DEFAULT_WORLD_SETTINGS,
      scene: { ...DEFAULT_WORLD_SETTINGS.scene, movementModel: "continuous" },
    }, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    const r = resolveSceneSettings(scene, storeWith(ws));
    expect(r.movementModel).toBe("continuous");
  });

  it("movementModel: scene override beats world", () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {
      vision: { movementModel: "continuous", losRestriction: null, fog: null, observerVision: null, movementRestriction: null, fogPooling: null },
    }, "scene1");
    const r = resolveSceneSettings(scene, storeWith(ws));
    expect(r.movementModel).toBe("continuous");
  });

  it("movementModel: null scene override inherits world", () => {
    const ws = buildWorldSettingsDoc("w1", {
      ...DEFAULT_WORLD_SETTINGS,
      scene: { ...DEFAULT_WORLD_SETTINGS.scene, movementModel: "continuous" },
    }, "ws1");
    const scene = buildSceneDoc("w1", {
      vision: { movementModel: null, losRestriction: null, fog: null, observerVision: null, movementRestriction: null, fogPooling: null },
    }, "scene1");
    const r = resolveSceneSettings(scene, storeWith(ws));
    expect(r.movementModel).toBe("continuous");
  });

  it("autoRotateTokens: off by default, world beats the default, scene beats world, null inherits", () => {
    const bare = resolveSceneSettings(buildSceneDoc("w1", {}, "scene1"), storeWith());
    expect(bare.autoRotateTokens).toBe(false);

    const ws = buildWorldSettingsDoc("w1", {
      ...DEFAULT_WORLD_SETTINGS,
      scene: { ...DEFAULT_WORLD_SETTINGS.scene, autoRotateTokens: true },
    }, "ws1");
    expect(resolveSceneSettings(buildSceneDoc("w1", {}, "scene1"), storeWith(ws)).autoRotateTokens).toBe(true);

    const off = buildSceneDoc("w1", {
      vision: { autoRotateTokens: false, losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null },
    }, "scene1");
    expect(resolveSceneSettings(off, storeWith(ws)).autoRotateTokens).toBe(false);

    const inherit = buildSceneDoc("w1", {
      vision: { autoRotateTokens: null, losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null },
    }, "scene1");
    expect(resolveSceneSettings(inherit, storeWith(ws)).autoRotateTokens).toBe(true);
  });

  it("snapToGrid defaults to true for a grid-stepped scene", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.movementModel).toBe("grid-stepped");
    expect(r.snapToGrid).toBe(true);
  });

  it("snapToGrid defaults to false for a continuous scene (derived default)", () => {
    const scene = buildSceneDoc("w1", { vision: { movementModel: "continuous", losRestriction: null, fog: null, observerVision: null, movementRestriction: null, fogPooling: null } }, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.movementModel).toBe("continuous");
    expect(r.snapToGrid).toBe(false);
  });

  it("snapToGrid: an explicit true overrides the continuous default", () => {
    const scene = buildSceneDoc(
      "w1",
      { vision: { movementModel: "continuous", losRestriction: null, fog: null, observerVision: null, movementRestriction: null, fogPooling: null }, snapToGrid: true },
      "scene1",
    );
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.snapToGrid).toBe(true);
  });

  it("snapToGrid: an explicit false overrides the grid-stepped default", () => {
    const scene = buildSceneDoc("w1", { snapToGrid: false }, "scene1");
    const r = resolveSceneSettings(scene, storeWith(scene));
    expect(r.movementModel).toBe("grid-stepped");
    expect(r.snapToGrid).toBe(false);
  });
});

const actorEngine: ActorEngine = {
  displayName: "Goblin",
  visual: { kind: "image", asset: "a1" },
  size: { w: 1, h: 1 },
  shape: "square",
  faction: null,
  conditions: [],
  prototype: true,
  vision: null,
  light: null,
  movement: [],
  aura: null,
  sound: null,
  vfx: null,
};

test("buildSceneDoc makes a top-level world scene with a default square grid", () => {
  const doc = buildSceneDoc("w1");
  expect(doc.doc_type).toBe("scene");
  expect(doc.parent_id).toBeNull();
  expect(doc.scope).toEqual({ kind: "world", world_id: "w1" });
  expect(doc.system).toEqual({});
  expect(doc.engine).toEqual({
    grid: { kind: "square", size: 100, distance: null },
    background: null,
    bounds: null,
    padding: null,
    snapToGrid: null,
    vision: null,
    lighting: null,
    combat: null,
    levels: [],
    backgroundAudio: [],
  });
  expect(typeof doc.id).toBe("string");
  expect(doc.id.length).toBeGreaterThan(0);
  expect(typeof doc.created_at).toBe("number");
});

test("buildSceneDoc honors a partial engine override and an explicit id", () => {
  const doc = buildSceneDoc("w1", { grid: { kind: "hex", size: 50, distance: null } }, "scene-fixed");
  expect(doc.id).toBe("scene-fixed");
  expect((doc.engine as SceneEngine).grid).toEqual({ kind: "hex", size: 50, distance: null });
  expect((doc.engine as SceneEngine).background).toBeNull();
});

test("buildSceneDoc persists an explicit snapToGrid:false (not omitted as falsy)", () => {
  const doc = buildSceneDoc("w1", { snapToGrid: false });
  expect((doc.engine as SceneEngine).snapToGrid).toBe(false);
});

it("buildSceneDoc's combat chain is unset by default and persists an authored override", () => {
  const scene = buildSceneDoc("world-1");
  expect((scene.engine as SceneEngine).combat).toBeNull();
  const ship = buildSceneDoc("world-1", { combat: { movementResource: "ship", enforcement: "hard" } });
  expect((ship.engine as SceneEngine).combat).toEqual({ movementResource: "ship", enforcement: "hard" });
});

test("buildTokenDoc parents to the scene and preserves the token engine body", () => {
  const eng: TokenEngine = { x: 140, y: 160, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "img-1" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false };
  const doc = buildTokenDoc("w1", "scene-1", eng);
  expect(doc.doc_type).toBe("token");
  expect(doc.parent_id).toBe("scene-1");
  expect(doc.scope).toEqual({ kind: "world", world_id: "w1" });
  expect(doc.engine).toEqual(eng);
  expect(doc.system).toEqual({});
  expect(doc.permissions.default).toBe("observer");
});

test("buildActorDoc makes a top-level, parentless actor document with the name on the envelope", () => {
  const doc = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  expect(doc.doc_type).toBe("actor");
  expect(doc.parent_id).toBeNull();
  expect(doc.scope).toEqual({ kind: "world", world_id: "w1" });
  expect(doc.name).toBe("Goblin");
  expect(doc.engine).toEqual(actorEngine);
  expect(doc.id).toBe("act1");
});

test("buildTokenFromActor link mode references the actor by id, no embedded copy", () => {
  const actor = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  const t = buildTokenFromActor("w1", "scene1", actor, "link", { x: 50, y: 50 }, { w: 100, h: 100 });
  expect(t.doc_type).toBe("token");
  expect(t.parent_id).toBe("scene1");
  expect((t.engine as TokenEngine).actor_id).toBe("act1");
  expect((t.engine as TokenEngine).overrides).toBeNull();
  expect(t.embedded.actor).toBeUndefined();
});

test("buildTokenFromActor instance mode embeds an independent copy with provenance", () => {
  const actor = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  const t = buildTokenFromActor("w1", "scene1", actor, "instance", { x: 0, y: 0 }, { w: 100, h: 100 });
  expect((t.engine as TokenEngine).actor_id).toBeNull();
  expect(t.embedded.actor).toHaveLength(1);
  const copy = t.embedded.actor[0];
  expect(copy.id).not.toBe(actor.id);
  expect(copy.source).toEqual({ id: "act1", pack: null, version: 1 });
  expect(copy.name).toBe("Goblin");
  expect(copy.engine).toEqual(actorEngine);
  expect(copy.engine).not.toBe(actor.engine); // independent by value, not aliased
});

test("buildTokenFromActor stamps the scene's unit footprint, which stands until the server states this token's own", () => {
  const actor = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 50, h: 50 }, "tok1");
  expect((token.engine as TokenEngine).w).toBe(50);
  expect((token.engine as TokenEngine).h).toBe(50);

  // The server's own resolved extent, once stated, wins over the stamped unit footprint.
  const store = storeWith(actor, token);
  const resolved: FootprintLookup = { token: () => ({ w: 100, h: 100 }), unit: () => null, level: () => null };
  expect(resolveTokenBox(token, store, resolved, resolveTokenActor(token, store)).w).toBe(100);

  // Until then — and permanently for a token no actor sizes — the stamped extent is the box.
  expect(resolveTokenBox(token, store, EMPTY_FOOTPRINTS, resolveTokenActor(token, store)).w).toBe(50);
});

test("buildTokenFromActor stamps a zero extent when the scene's unit footprint is not yet known", () => {
  // No `"footprints"` frame has arrived, so there is no authoritative unit extent to stamp and
  // none is invented here. The token draws at nothing until the server states its own.
  const actor = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, null, "tok1");
  expect((token.engine as TokenEngine).w).toBe(0);
  expect((token.engine as TokenEngine).h).toBe(0);
});

test("setNameHidden sets and clears the OwnerOrGm override on /name", () => {
  const d = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  setNameHidden(d, true);
  expect(d.permissions.property_overrides["/name"]).toBe("owner_or_gm");
  setNameHidden(d, false);
  expect(d.permissions.property_overrides["/name"]).toBeUndefined();
});

test("buildFactionRegistryDoc builds a world-scoped, parentless registry with an id-keyed map", () => {
  const factions: Record<string, Faction> = { hostile: { name: "Hostile", color: "#f85149", stance: "hostile", movement: [] } };
  const d = buildFactionRegistryDoc("w1", factions, "reg1");
  expect(d.doc_type).toBe("faction-registry");
  expect(d.parent_id).toBeNull();
  expect(d.scope).toEqual({ kind: "world", world_id: "w1" });
  expect((d.engine as { factions: unknown }).factions).toEqual(factions);
});

test("buildConditionRegistryDoc builds a world-scoped, parentless registry with an id-keyed map", () => {
  const conditions: Record<string, Condition> = { dead: { name: "Dead", icon: "💀", overlay: false } };
  const d = buildConditionRegistryDoc("w1", conditions, "creg1");
  expect(d.doc_type).toBe("condition-registry");
  expect(d.parent_id).toBeNull();
  expect(d.scope).toEqual({ kind: "world", world_id: "w1" });
  expect((d.engine as { conditions: unknown }).conditions).toEqual(conditions);
  expect(d.id).toBe("creg1");
});

describe("deterministicId", () => {
  const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  test("produces a full 36-character UUIDv5-shaped string, not a truncated one", () => {
    const id = deterministicId("world-1", "faction-registry");
    expect(id).toHaveLength(36);
    expect(id).toMatch(UUID_SHAPE);
  });

  test("is stable across calls with the same inputs", () => {
    expect(deterministicId("world-1", "faction-registry")).toBe(deterministicId("world-1", "faction-registry"));
  });

  test("differs across namespaces and names", () => {
    expect(deterministicId("world-1", "faction-registry")).not.toBe(deterministicId("world-2", "faction-registry"));
    expect(deterministicId("world-1", "faction-registry")).not.toBe(deterministicId("world-1", "condition-registry"));
  });
});

describe("light-gradation registry", () => {
  it("seeds bright/dim/dark sorted descending by minIllumination", () => {
    const g = resolveGradation(storeWith(buildLightGradationDoc("w1")));
    expect(g.map((b) => b.name)).toEqual(["bright", "dim", "dark"]);
    expect(g[0].minIllumination).toBeGreaterThan(g[1].minIllumination);
  });
  it("falls back to DEFAULT_GRADATION when no doc present", () => {
    expect(resolveGradation(storeWith())).toEqual([...DEFAULT_GRADATION.bands].sort((a, b) => b.minIllumination - a.minIllumination));
  });
  it("DEFAULT_GRADATION is frozen (immutable shared constant)", () => {
    expect(Object.isFrozen(DEFAULT_GRADATION)).toBe(true);
    expect(Object.isFrozen(DEFAULT_GRADATION.bands)).toBe(true);
  });
  it("buildLightGradationDoc engine is value-independent of DEFAULT_GRADATION", () => {
    const doc = buildLightGradationDoc("w1");
    // Must not alias the constant — a fresh clone so set_pointer edits do not mutate the seed.
    expect(doc.engine).not.toBe(DEFAULT_GRADATION);
    expect((doc.engine as { bands: unknown }).bands).not.toBe(DEFAULT_GRADATION.bands);
    // Values must be preserved.
    expect(doc.engine).toEqual(DEFAULT_GRADATION);
  });
});

describe("vision-modes registry", () => {
  it("seeds normal + darkvision + tremorsense with their locked values", () => {
    const m = resolveVisionModes(storeWith(buildVisionModesDoc("w1")));
    expect(Object.keys(m).sort()).toEqual(["darkvision", "normal", "tremorsense"]);
    expect(m.normal).toEqual({ id: "normal", name: "Normal", illuminationFloor: "dim", defaultRange: 0, perceives: "terrain", requiresLos: true, renderHint: null });
    expect(m.darkvision).toEqual({ id: "darkvision", name: "Darkvision", illuminationFloor: "dark", defaultRange: 12, perceives: "terrain", requiresLos: true, renderHint: { kind: "desaturate" } });
    // A creature sense: perceives tokens, ignores walls (requiresLos false); its
    // illuminationFloor is inert (creature perception never reads it).
    expect(m.tremorsense).toEqual({ id: "tremorsense", name: "Tremorsense", illuminationFloor: "dark", defaultRange: 12, perceives: "creatures", requiresLos: false, renderHint: null });
  });
  it("falls back to SEED_VISION_MODES when no doc present", () => {
    expect(resolveVisionModes(storeWith())).toEqual(SEED_VISION_MODES);
  });
  it("SEED_VISION_MODES is frozen (immutable shared constant)", () => {
    expect(Object.isFrozen(SEED_VISION_MODES)).toBe(true);
    expect(Object.isFrozen(SEED_VISION_MODES.normal)).toBe(true);
  });
  it("buildVisionModesDoc engine.modes is value-independent of SEED_VISION_MODES", () => {
    const doc = buildVisionModesDoc("w1");
    const modes = (doc.engine as { modes: Record<string, unknown> }).modes;
    // Must not alias the constant — a fresh clone so set_pointer edits do not mutate the seed.
    expect(modes).not.toBe(SEED_VISION_MODES);
    // Values must be preserved.
    expect(modes).toEqual(SEED_VISION_MODES);
  });
});

it("builds a light doc parented to its scene", () => {
  const l = buildLightDoc("w1", "scene1", {
    x: 10,
    y: 20,
    elevation: null,
    emission: { color: "#ffd9a0", intensity: 1, brightRadius: 4, dimRadius: 8, falloff: null, enabled: true, rotation: 0, followTokenRotation: false },
  });
  expect(l.doc_type).toBe("light");
  expect(l.parent_id).toBe("scene1");
  expect((l.engine as LightEngine).emission.brightRadius).toBe(4);
  expect(l.system).toEqual({});
});

describe("buildRegionDoc", () => {
  it("builds a region doc parented to the scene with the given engine body", () => {
    const eng: RegionEngine = {
      shape: { kind: "rect", points: [0, 0, 100, 100] },
      behavior: "terrain",
      cost: 2,
      cost_by_tag: { flying: 1, swimming: 3 },
      enabled: true,
      triggers: [
        { on: "enter", effect: { type: "condition_add", condition: "prone" } },
        { on: "arrest", effect: { type: "resource_delta", resource: "hp", amount: -3 } },
      ],
      elevation: null,
      ambient_override: null,
      occludes: null,
      anchor: null,
    };
    const doc = buildRegionDoc("world1", "scene1", eng);
    expect(doc.doc_type).toBe("region");
    expect(doc.parent_id).toBe("scene1");
    expect(doc.engine).toEqual(eng);
    expect(doc.system).toEqual({});
    expect(doc.permissions.property_overrides).toEqual({});
  });

  it("setRegionVisibility(true) declares /engine as gm_only; false clears it", () => {
    const doc = buildRegionDoc("world1", "scene1", {
      shape: { kind: "circle", points: [50, 50, 25] },
      behavior: "arrest",
      cost: 1,
      cost_by_tag: {},
      enabled: true,
      triggers: [],
      elevation: null,
      ambient_override: null,
      occludes: null,
      anchor: null,
    });
    setRegionVisibility(doc, true);
    expect(doc.permissions.property_overrides["/engine"]).toBe("gm_only");
    setRegionVisibility(doc, false);
    expect(doc.permissions.property_overrides["/engine"]).toBeUndefined();
  });

  it("round-trips both region geometry wire forms through JSON byte-identically", () => {
    // The untagged `RegionGeometry` union's client contract, mirroring the server-side
    // serde round-trip (the docs-permissions "ts-rs + Zod mirror" invariant's honest
    // form here — region engine bodies carry NO client Zod schema; the generated union
    // type plus this JSON round-trip is the parity surface): a legacy singular shape
    // object and a compound parts array each survive a store/JSON cycle unchanged, and
    // the array form is distinguishable from the object form by Array.isArray alone.
    const legacy: RegionEngine = {
      shape: { kind: "rect", points: [0, 0, 100, 100] },
      behavior: "terrain",
      cost: 1,
      cost_by_tag: {},
      enabled: true,
      triggers: [],
      elevation: null,
      ambient_override: null,
      occludes: null,
      anchor: null,
    };
    const compound: RegionEngine = {
      shape: [
        { shape: { kind: "rect", points: [0, 0, 100, 100] }, hole: false },
        { shape: { kind: "circle", points: [50, 50, 25] }, hole: true },
      ],
      behavior: "impassable",
      cost: 1,
      cost_by_tag: {},
      enabled: true,
      triggers: [],
      elevation: null,
      ambient_override: null,
      occludes: null,
      anchor: null,
    };
    for (const engine of [legacy, compound]) {
      const revived = JSON.parse(JSON.stringify(buildRegionDoc("world1", "scene1", engine))) as { engine: RegionEngine };
      expect(revived.engine).toEqual(engine);
    }
    const shape = (JSON.parse(JSON.stringify(compound.shape)) as RegionEngine["shape"]);
    expect(Array.isArray(shape)).toBe(true);
    if (Array.isArray(shape)) {
      expect(shape.map((p) => p.hole)).toEqual([false, true]);
      expect(shape.map((p) => p.shape.kind)).toEqual(["rect", "circle"]);
    }
  });

  it("admits every AmbientLightMode and round-trips ambient_override through JSON", () => {
    // Mirrors the geometry round-trip test above: region engine bodies carry no client Zod
    // schema (validation is server-side, `RegionEngine::validate`), so the generated union type
    // plus this JSON round-trip is the parity surface for `ambient_override` too. Mutation: a
    // round-trip that dropped `ambient_override` (e.g. omitted from `buildRegionDoc`'s envelope
    // spread) would fail `toEqual` here.
    const modes: AmbientLightMode[] = ["darken", "brighten", "override"];
    for (const mode of modes) {
      const override: AmbientLightOverride = { mode, level: mode === "override" ? 0.2 : 0.5 };
      const eng: RegionEngine = {
        shape: { kind: "rect", points: [0, 0, 10, 10] },
        behavior: "ambient_light",
        cost: 1,
        cost_by_tag: {},
        enabled: true,
        triggers: [],
        elevation: null,
        ambient_override: override,
        occludes: null,
        anchor: null,
      };
      const doc = buildRegionDoc("world1", "scene1", eng);
      expect(doc.engine).toEqual(eng);
      const revived = JSON.parse(JSON.stringify(doc)) as { engine: RegionEngine };
      expect(revived.engine.ambient_override).toEqual(override);
    }
  });
});

describe("TokenVisual union", () => {
  it("admits a plain image visual", () => {
    const v: TokenVisual = { kind: "image", asset: "a1" };
    expect(v.kind).toBe("image");
  });

  it("admits an animated visual with a frame-list source", () => {
    const v: TokenVisual = { kind: "animated", source: { type: "frames", frames: ["a1", "a2"] }, fps: 8, loop: true };
    expect(v).toMatchObject({ kind: "animated", fps: 8, loop: true });
  });

  it("admits an animated visual with a grid-sheet source", () => {
    const source: AnimatedSource = { type: "sheet", asset: "sheet1", rows: 2, cols: 4, count: 7 };
    const v: TokenVisual = { kind: "animated", source, fps: 12, loop: false };
    expect(v.kind).toBe("animated");
  });

  it("admits a faces visual whose face values are themselves RenderVisuals (image or animated)", () => {
    const bloodied: FaceVisual = { kind: "animated", source: { type: "frames", frames: ["b1"] }, fps: 4, loop: true };
    const v: TokenVisual = {
      kind: "faces",
      faces: { normal: { kind: "image", asset: "n1" }, bloodied },
      default: "normal",
      faceMap: { bleeding: "bloodied" },
    };
    expect(Object.keys(v.faces)).toEqual(["normal", "bloodied"]);
  });
});

describe("buildItemDoc", () => {
  it("builds a top-level client-only item document with the name on the envelope", () => {
    const doc = buildItemDoc("w1", "Sword", { damage: "1d8" });
    expect(doc.doc_type).toBe(ITEM_DOC_TYPE);
    expect(doc.parent_id).toBeNull();
    expect(doc.name).toBe("Sword");
    expect((doc.system as { damage: string }).damage).toBe("1d8");
    // "item" is not engine-defined — no `engine` key is written on the wire.
    expect(doc.engine).toBeUndefined();
  });
});

function store(docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}
function ws(activeScene: string | null): WireDocument {
  return buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene } as WorldSettingsEngine);
}

describe("session pause", () => {
  const withSession = (session: WorldSettingsEngine["session"]): DocumentStore =>
    store([buildWorldSettingsDoc("w1", { session } as WorldSettingsEngine)]);

  it("reads not paused with no world-settings doc or no session block", () => {
    expect(resolveSessionPause(store([]))).toEqual({ paused: false, message: null, pauseAudio: false });
    expect(resolveSessionPause(store([buildWorldSettingsDoc("w1")])).paused).toBe(false);
  });

  it("reads the stored flag, message and audio switch", () => {
    const s = withSession({ paused: true, message: "Back in 5", pauseAudio: true });
    expect(resolveSessionPause(s)).toEqual({ paused: true, message: "Back in 5", pauseAudio: true });
  });

  it("freezes every role but the GM while paused, and nobody while not", () => {
    const paused = withSession({ paused: true, pauseAudio: false });
    expect(sessionFreezes(paused, "player")).toBe(true);
    expect(sessionFreezes(paused, "gm")).toBe(false);
    expect(sessionFreezes(withSession({ paused: false, pauseAudio: false }), "player")).toBe(false);
  });
});

describe("scene creation order", () => {
  const sceneAt = (id: string, createdAt: number): WireDocument => ({ ...buildSceneDoc("w1", {}, id), created_at: createdAt });

  it("lists scenes by created_at, then id, whatever order the store holds them in", () => {
    const newest = sceneAt("a-newest", 300);
    const oldest = sceneAt("z-oldest", 100);
    const tieB = sceneAt("m-tie-b", 200);
    const tieA = sceneAt("b-tie-a", 200);
    const s = storeWith(newest, tieB, oldest, tieA);
    expect(queryScenesInCreationOrder(s).map((d) => d.id)).toEqual(["z-oldest", "b-tie-a", "m-tie-b", "a-newest"]);
  });

  it("resolveViewedScene falls back to the oldest scene even when it has the larger id", () => {
    const newerSmallId = sceneAt("a-newer", 200);
    const olderLargeId = sceneAt("z-older", 100);
    expect(resolveViewedScene(storeWith(newerSmallId, olderLargeId))).toBe("z-older");
    expect(resolveViewedScene(storeWith(olderLargeId, newerSmallId))).toBe("z-older");
  });
});

describe("resolveViewedScene", () => {
  it("returns null when no scene exists", () => {
    expect(resolveViewedScene(store([]))).toBeNull();
    expect(resolveViewedScene(store([ws(null)]))).toBeNull();
  });

  it("falls back to the first scene when activeScene is absent/null (legacy behavior)", () => {
    const s0 = buildSceneDoc("w1", {}, "s0");
    const s1 = buildSceneDoc("w1", {}, "s1");
    expect(resolveViewedScene(store([s0, s1]))).toBe("s0");
    expect(resolveViewedScene(store([s0, s1, ws(null)]))).toBe("s0");
  });

  it("follows a resolvable activeScene (players)", () => {
    const s0 = buildSceneDoc("w1", {}, "s0");
    const s1 = buildSceneDoc("w1", {}, "s1");
    expect(resolveViewedScene(store([s0, s1, ws("s1")]))).toBe("s1");
  });

  it("falls back to the first scene when activeScene dangles (deleted target)", () => {
    const s0 = buildSceneDoc("w1", {}, "s0");
    expect(resolveViewedScene(store([s0, ws("gone")]))).toBe("s0");
  });

  it("gmViewedScene overrides activeScene when it resolves", () => {
    const s0 = buildSceneDoc("w1", {}, "s0");
    const s1 = buildSceneDoc("w1", {}, "s1");
    const s = store([s0, s1, ws("s1")]);
    expect(resolveViewedScene(s, { gmViewedScene: "s0" })).toBe("s0");
  });

  it("ignores a dangling gmViewedScene and falls through to activeScene", () => {
    const s0 = buildSceneDoc("w1", {}, "s0");
    const s1 = buildSceneDoc("w1", {}, "s1");
    const s = store([s0, s1, ws("s1")]);
    expect(resolveViewedScene(s, { gmViewedScene: "gone" })).toBe("s1");
    expect(resolveViewedScene(s, { gmViewedScene: null })).toBe("s1");
  });
});

describe("combat document builders", () => {
  const combatEngine: CombatEngine = {
    scene_id: "scene-1", active: false, round: 0, turn: null, turn_control: "owner_may_end", order: [],
    movement: { resource: null, interpretation: "per_cell", enforcement: "none" },
    effect_cleanup: true, rewind_restore: true, forward_restore: false,
    turns_taken: 0,
    effect_link: "turn",
    effect_lifecycle: { onCombatEnd: null, onTurnEnd: null, onAdvance: null },
  };

  it("ENGINE_COMBAT_DEFAULTS matches the shared fixture the Rust side pins byte-equal", () => {
    const fixture = JSON.parse(
      readFileSync(new URL("./__fixtures__/engine-combat-defaults.json", import.meta.url), "utf8"),
    );
    expect(ENGINE_COMBAT_DEFAULTS).toEqual(fixture);
  });

  it("newCombatEngine builds a placeholder clock at the engine defaults", () => {
    const e = newCombatEngine("scene-1");
    expect(e).toEqual({
      scene_id: "scene-1",
      active: false,
      round: 0,
      turn: null,
      order: [],
      turn_control: "owner_may_end",
      movement: { resource: null, interpretation: "per_cell", enforcement: "none" },
      effect_cleanup: true,
      rewind_restore: true,
      forward_restore: false,
      turns_taken: 0,
      effect_lifecycle: { onCombatEnd: null, onTurnEnd: null, onAdvance: null },
      effect_link: "turn",
    });
  });

  it("buildCombatDoc is a parentless engine doc", () => {
    const d = buildCombatDoc("world-1", combatEngine);
    expect(d.doc_type).toBe(COMBAT_DOC_TYPE);
    expect(d.parent_id).toBeNull();
    expect(d.engine).toEqual(combatEngine);
    expect(d.system).toEqual({});
  });

  it("buildCombatantDoc parents to the combat and encodes hidden as an unreadable default role", () => {
    const eng: CombatantEngine = {
      kind: { type: "actor", token_id: "tok-1", actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {},
    };
    const visible = buildCombatantDoc("world-1", "combat-1", eng, { owner: "user-1" });
    expect(visible.doc_type).toBe(COMBATANT_DOC_TYPE);
    expect(visible.parent_id).toBe("combat-1");
    expect(visible.owner).toBe("user-1");
    expect(visible.permissions.default).toBe("observer");
    expect(visible.permissions.users).toEqual({ "user-1": "owner" });
    // Stored resource numbers default to owner-or-GM disclosure; a GM widens
    // deliberately by overwriting the entry after building.
    expect(visible.permissions.property_overrides["/engine/resources"]).toBe("owner_or_gm");
    const hidden = buildCombatantDoc("world-1", "combat-1", eng, { owner: "user-1", hidden: true });
    expect(hidden.permissions.property_overrides["/engine/resources"]).toBe("owner_or_gm");
    expect(hidden.permissions.default).toBe("none");
    // While hidden the owner is not listed either: hidden means unreadable to every non-GM.
    expect(hidden.permissions.users).toEqual({});
    expect(hidden.owner).toBe("user-1");
  });

  it("buildResourceRegistryDoc is deterministic over an explicit id", () => {
    const seed: Record<string, Resource> = {
      movement: { name: "Movement", order: 0, binding: { kind: "tracked", max: "speed",
        recover: { turn_start: "speed", turn_end: 0, round_start: 0, round_end: 0 } } },
    };
    const id = deterministicId("world-1", RESOURCE_REGISTRY_DOC_TYPE);
    const doc = buildResourceRegistryDoc("world-1", seed, id);
    expect(doc.doc_type).toBe(RESOURCE_REGISTRY_DOC_TYPE);
    expect(doc.id).toBe(id);
    expect((doc.engine as ResourceRegistryEngine).resources.movement.binding.kind).toBe("tracked");
  });

  it("buildEffectDoc carries the engine band and the system body", () => {
    const eng: EffectEngine = { active: true, transfer: true, duration: null };
    const d = buildEffectDoc("world-1", eng, { mechanics: { modifiers: {} } }, undefined, "Bless");
    expect(d.doc_type).toBe(EFFECT_DOC_TYPE);
    expect(d.engine).toEqual(eng);
    expect(d.name).toBe("Bless");
    expect(d.system).toEqual({ mechanics: { modifiers: {} } });
  });

  it("buildEffectDoc round-trips an origin through the engine band untouched", () => {
    const origin: EffectOrigin = { source: "item-1", label: "Aldric's blessing" };
    const eng: EffectEngine = { active: true, transfer: false, duration: null, origin };
    const d = buildEffectDoc("world-1", eng, {}, undefined, "Bless");
    expect((d.engine as EffectEngine).origin).toEqual(origin);
    const labelOnly = buildEffectDoc("world-1", { ...eng, origin: { label: "Spider Queen" } }, {});
    expect((labelOnly.engine as EffectEngine).origin).toEqual({ label: "Spider Queen" });
    const unrecorded = buildEffectDoc("world-1", { active: true, transfer: false, duration: null }, {});
    expect((unrecorded.engine as EffectEngine).origin).toBeUndefined();
  });

  it("buildCombatHistoryDoc parents to the combat and is GM-only", () => {
    const d = buildCombatHistoryDoc("world-1", "combat-1");
    expect(d.doc_type).toBe(COMBAT_HISTORY_DOC_TYPE);
    expect(d.parent_id).toBe("combat-1");
    expect(d.permissions.default).toBe("none");
    expect(d.engine).toEqual({ records: [], cursor: 0, dropped: 0 });
  });
});

describe("system defaults", () => {
  it("resolveSceneSettings folds engine < system < world < scene per field", () => {
    const sd = buildSystemDefaultsDoc("w1", { scene: { fog: false, observerVision: true }, animation: { speedCellsPerSec: 3 } });
    const ws = buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), scene: { ...DEFAULT_WORLD_SETTINGS.scene, fog: true } }, "ws1");
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: false, movementRestriction: null, movementModel: null, fogPooling: null } }, "s1");
    const r = resolveSceneSettings(scene, storeWith(sd, ws, scene));
    expect(r.fog).toBe(true);
    expect(r.observerVision).toBe(false);
    expect(r.animation.speedCellsPerSec).toBe(6);
  });

  it("resolveSceneSettings folds facingVision and facingTurnRule engine < system < scene", () => {
    expect(resolveSceneSettings(undefined, storeWith())).toMatchObject({ facingVision: false, facingTurnRule: "free" });
    const sd = buildSystemDefaultsDoc("w1", { scene: { facingVision: true, facingTurnRule: "own_turn" } });
    expect(resolveSceneSettings(undefined, storeWith(sd))).toMatchObject({ facingVision: true, facingTurnRule: "own_turn" });
    const scene = buildSceneDoc("w1", {
      vision: { facingVision: false, facingTurnRule: "free", losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null },
    }, "s1");
    expect(resolveSceneSettings(scene, storeWith(sd, scene))).toMatchObject({ facingVision: false, facingTurnRule: "free" });
  });

  it("resolveSettingProvenance names the layer that supplied the value", () => {
    const sd: SystemDefaultsEngine = { scene: { fog: false }, pathfinding: { diagonalRule: "manhattan" } };
    const sdDoc = buildSystemDefaultsDoc("w1", sd);
    // World-settings values below are deliberately chosen to DIFFER from the system/engine
    // default beneath them, so the "world" source is a genuine override, not a coincidental match.
    const ws = buildWorldSettingsDoc(
      "w1",
      {
        ...structuredClone(DEFAULT_WORLD_SETTINGS),
        scene: { ...DEFAULT_WORLD_SETTINGS.scene, losRestriction: false },
        pathfinding: { diagonalRule: "chebyshev" },
      },
      "ws1",
    );
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: true, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null } }, "s1");
    const storeWithWorld = storeWith(sdDoc, ws, scene);
    expect(resolveSettingProvenance(storeWithWorld, scene, "scene.fog")).toEqual({
      value: true, source: "scene", systemOrEngine: { value: false, source: "system" },
    });
    expect(resolveSettingProvenance(storeWithWorld, undefined, "scene.losRestriction")).toEqual({
      value: false, source: "world",
      systemOrEngine: { value: DEFAULT_WORLD_SETTINGS.scene.losRestriction, source: "engine" },
    });
    expect(resolveSettingProvenance(storeWithWorld, undefined, "pathfinding.diagonalRule")).toEqual({
      value: "chebyshev", source: "world", systemOrEngine: { value: "manhattan", source: "system" },
    });
    // No world doc: the system layer is what supplies scene.fog.
    const storeNoWorld = storeWith(sdDoc, scene);
    expect(resolveSettingProvenance(storeNoWorld, undefined, "scene.fog")).toEqual({
      value: false, source: "system", systemOrEngine: { value: false, source: "system" },
    });
  });

  it("resolveSettingProvenance resolves facingTurnRule and facingVision through scene, world and system", () => {
    const sdDoc = buildSystemDefaultsDoc("w1", { scene: { facingTurnRule: "own_turn", facingVision: true } });
    const bare = storeWith(sdDoc);
    expect(resolveSettingProvenance(bare, undefined, "scene.facingTurnRule")).toEqual({
      value: "own_turn", source: "system", systemOrEngine: { value: "own_turn", source: "system" },
    });
    expect(resolveSettingProvenance(bare, undefined, "scene.facingVision").value).toBe(true);

    const scene = buildSceneDoc("w1", {
      vision: { facingTurnRule: "free", losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null },
    }, "s1");
    expect(resolveSettingProvenance(storeWith(sdDoc, scene), scene, "scene.facingTurnRule")).toEqual({
      value: "free", source: "scene", systemOrEngine: { value: "own_turn", source: "system" },
    });
    expect(resolveSettingProvenance(storeWith(), undefined, "scene.facingTurnRule")).toEqual({
      value: "free", source: "engine", systemOrEngine: { value: "free", source: "engine" },
    });
  });

  it("resolveSettingProvenance is STRUCTURAL: a present world leaf is a world override even when its value equals the layer beneath; an absent leaf reports the deeper layer", () => {
    // The world layer is an overlay: presence IS the override signal, so a
    // stored leaf reports "world" even when its value coincides with the
    // system layer — no equality guessing.
    const sdDoc = buildSystemDefaultsDoc("w1", { scene: { fog: false } });
    const wsAuthoredFog = buildWorldSettingsDoc("w1", { scene: { fog: false } }, "ws1");
    const scene = buildSceneDoc("w1", {}, "s1");
    const store = storeWith(sdDoc, wsAuthoredFog, scene);
    expect(resolveSettingProvenance(store, undefined, "scene.fog")).toEqual({
      value: false, source: "world", systemOrEngine: { value: false, source: "system" },
    });
    // An empty world doc authors nothing: the leaf reports the engine layer.
    const wsEmpty = buildWorldSettingsDoc("w1", undefined, "ws2");
    const storeNoSystem = storeWith(wsEmpty, scene);
    expect(resolveSettingProvenance(storeNoSystem, undefined, "scene.fog")).toEqual({
      value: DEFAULT_WORLD_SETTINGS.scene.fog, source: "engine",
      systemOrEngine: { value: DEFAULT_WORLD_SETTINGS.scene.fog, source: "engine" },
    });
  });

  it("resolveSettingProvenance treats a scene's explicit combat.movementResource null as a terminal clear, not a fall-through", () => {
    const sdDoc = buildSystemDefaultsDoc("w1", { combat: { movementResource: "gold" } });
    const scene = buildSceneDoc("w1", { combat: { movementResource: null } }, "s1");
    const store = storeWith(sdDoc, scene);
    // The scene's explicit clear wins over the system's supplied "gold" — mirrors
    // resolve_combat_rules's outer-Option-first pick, not a nullish coalesce.
    expect(resolveSettingProvenance(store, scene, "combat.movementResource")).toEqual({
      value: null, source: "scene", systemOrEngine: { value: "gold", source: "system" },
    });
  });

  it("resolveSettingProvenance falls through to the system layer when the scene has no combat.movementResource key at all", () => {
    const sdDoc = buildSystemDefaultsDoc("w1", { combat: { movementResource: "gold" } });
    const scene = buildSceneDoc("w1", {}, "s1");
    const store = storeWith(sdDoc, scene);
    expect(resolveSettingProvenance(store, scene, "combat.movementResource")).toEqual({
      value: "gold", source: "system", systemOrEngine: { value: "gold", source: "system" },
    });
  });

  it("resolveSettingProvenance resolves the boolean combat leaves at every tier", () => {
    const sdDoc = buildSystemDefaultsDoc("w1", { combat: { effectCleanup: false, rewindRestore: false, forwardRestore: true } });
    const scene = buildSceneDoc("w1", {}, "s1");
    const storeSystemOnly = storeWith(sdDoc, scene);
    expect(resolveSettingProvenance(storeSystemOnly, scene, "combat.effectCleanup")).toEqual({
      value: false, source: "system", systemOrEngine: { value: false, source: "system" },
    });
    expect(resolveSettingProvenance(storeSystemOnly, scene, "combat.rewindRestore")).toEqual({
      value: false, source: "system", systemOrEngine: { value: false, source: "system" },
    });
    expect(resolveSettingProvenance(storeSystemOnly, scene, "combat.forwardRestore")).toEqual({
      value: true, source: "system", systemOrEngine: { value: true, source: "system" },
    });

    const ws = buildWorldSettingsDoc("w1", { combat: { effectCleanup: true, rewindRestore: true, forwardRestore: false } }, "ws1");
    const storeWithWorldLayer = storeWith(sdDoc, ws, scene);
    expect(resolveSettingProvenance(storeWithWorldLayer, scene, "combat.effectCleanup")).toEqual({
      value: true, source: "world", systemOrEngine: { value: false, source: "system" },
    });
    expect(resolveSettingProvenance(storeWithWorldLayer, scene, "combat.rewindRestore")).toEqual({
      value: true, source: "world", systemOrEngine: { value: false, source: "system" },
    });
    expect(resolveSettingProvenance(storeWithWorldLayer, scene, "combat.forwardRestore")).toEqual({
      value: false, source: "world", systemOrEngine: { value: true, source: "system" },
    });

    const overriddenScene = buildSceneDoc("w1", { combat: { effectCleanup: false, rewindRestore: false, forwardRestore: true } }, "s2");
    const storeWithScene = storeWith(sdDoc, ws, overriddenScene);
    expect(resolveSettingProvenance(storeWithScene, overriddenScene, "combat.effectCleanup")).toEqual({
      value: false, source: "scene", systemOrEngine: { value: false, source: "system" },
    });

    // No system/world doc at all: falls through to the engine defaults.
    const bareScene = buildSceneDoc("w1", {}, "s3");
    const storeBare = storeWith(bareScene);
    expect(resolveSettingProvenance(storeBare, bareScene, "combat.effectCleanup")).toEqual({
      value: ENGINE_COMBAT_DEFAULTS.effectCleanup, source: "engine",
      systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.effectCleanup, source: "engine" },
    });
    expect(resolveSettingProvenance(storeBare, bareScene, "combat.rewindRestore")).toEqual({
      value: ENGINE_COMBAT_DEFAULTS.rewindRestore, source: "engine",
      systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.rewindRestore, source: "engine" },
    });
    expect(resolveSettingProvenance(storeBare, bareScene, "combat.forwardRestore")).toEqual({
      value: ENGINE_COMBAT_DEFAULTS.forwardRestore, source: "engine",
      systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.forwardRestore, source: "engine" },
    });
  });

  it("resolveSettingProvenance resolves the effectLifecycle leaves at every tier, an engine null meaning built-in behaviour", () => {
    const sdDoc = buildSystemDefaultsDoc("w1", { combat: { effectLifecycle: { onCombatEnd: "1", onTurnEnd: null, onAdvance: null } } });
    const scene = buildSceneDoc("w1", {}, "s1");
    const storeSystemOnly = storeWith(sdDoc, scene);
    // System supplies a value for onCombatEnd...
    expect(resolveSettingProvenance(storeSystemOnly, scene, "combat.effectLifecycle.onCombatEnd")).toEqual({
      value: "1", source: "system", systemOrEngine: { value: "1", source: "system" },
    });
    // ...but its onTurnEnd/onAdvance leaves are explicitly null, which is NOT the same as
    // absent: the resolver's `lifecycle_field` reads `Option<Formula>` per leaf, so a present
    // `effectLifecycle` object with a null leaf still falls through past the system tier because
    // `and_then(f)` on a `None` leaf yields `None`, not a terminal `Some(None)` value.
    expect(resolveSettingProvenance(storeSystemOnly, scene, "combat.effectLifecycle.onTurnEnd")).toEqual({
      value: ENGINE_COMBAT_DEFAULTS.effectLifecycle.onTurnEnd, source: "engine",
      systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.effectLifecycle.onTurnEnd, source: "engine" },
    });

    const worldScene = buildSceneDoc("w1", {}, "s2");
    const ws = buildWorldSettingsDoc("w1", { combat: { effectLifecycle: { onCombatEnd: null, onTurnEnd: "max(hp, 0)", onAdvance: null } } }, "ws1");
    const storeWithWorld = storeWith(sdDoc, ws, worldScene);
    expect(resolveSettingProvenance(storeWithWorld, worldScene, "combat.effectLifecycle.onTurnEnd")).toEqual({
      value: "max(hp, 0)", source: "world",
      systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.effectLifecycle.onTurnEnd, source: "engine" },
    });
    // onCombatEnd still falls through the world's null leaf to the system value.
    expect(resolveSettingProvenance(storeWithWorld, worldScene, "combat.effectLifecycle.onCombatEnd")).toEqual({
      value: "1", source: "system", systemOrEngine: { value: "1", source: "system" },
    });

    const overriddenScene = buildSceneDoc("w1", { combat: { effectLifecycle: { onCombatEnd: null, onTurnEnd: null, onAdvance: 2 } } }, "s3");
    const storeWithScene = storeWith(sdDoc, ws, overriddenScene);
    expect(resolveSettingProvenance(storeWithScene, overriddenScene, "combat.effectLifecycle.onAdvance")).toEqual({
      value: 2, source: "scene", systemOrEngine: { value: ENGINE_COMBAT_DEFAULTS.effectLifecycle.onAdvance, source: "engine" },
    });
  });

  it("resolveSettingProvenance matches the shared cross-language fixture for every new combat leaf", () => {
    interface Case {
      name: string;
      system?: CombatDefaults;
      world?: CombatDefaults;
      scene?: CombatDefaults;
      path: SettingPath;
      expect: { value: unknown; source: SettingSource };
    }
    const cases: Case[] = JSON.parse(
      readFileSync(new URL("./__fixtures__/combat-provenance-cases.json", import.meta.url), "utf8"),
    );
    for (const c of cases) {
      const sdDoc = buildSystemDefaultsDoc("w1", { combat: c.system });
      const ws = buildWorldSettingsDoc("w1", { combat: c.world }, "ws1");
      const scene = buildSceneDoc("w1", c.scene ? { combat: c.scene } : {}, "s1");
      const store = storeWith(sdDoc, ws, scene);
      const r = resolveSettingProvenance(store, scene, c.path);
      expect(r.value, c.name).toEqual(c.expect.value);
      expect(r.source, c.name).toBe(c.expect.source);
    }
  });
});

describe("grantAuthor", () => {
  it("grants the owner DocRole and AUTHOR_CAPS without touching doc.owner", () => {
    const doc = envelope("w1", "note", null, {});
    grantAuthor(doc, "u1");
    expect(doc.permissions.users.u1).toBe("owner");
    for (const cap of AUTHOR_CAPS) {
      expect(doc.permissions.capabilities.by_role.owner).toContain(cap);
    }
    expect(doc.owner).toBeNull();
  });

  it("unions AUTHOR_CAPS with any pre-existing owner grant rather than replacing it", () => {
    const doc = envelope("w1", "note", null, {});
    doc.permissions.capabilities.by_role.owner = ["module:custom"];
    grantAuthor(doc, "u1");
    expect(doc.permissions.capabilities.by_role.owner).toEqual(
      expect.arrayContaining(["module:custom", ...AUTHOR_CAPS]),
    );
  });

  it("returns the same document instance, mutated", () => {
    const doc = envelope("w1", "note", null, {});
    expect(grantAuthor(doc, "u1")).toBe(doc);
  });
});

describe("isDoorWall", () => {
  // A `Record` over `DoorState` fails typecheck when a state is added without a key here, and the
  // loop then proves the new state is read as a door.
  const states: Record<DoorState, true> = { closed: true, open: true, locked: true };

  it("is true for every door state", () => {
    for (const state of Object.keys(states) as DoorState[]) {
      expect(isDoorWall({ door: state }), state).toBe(true);
    }
  });

  it("is true for a state it does not list, so a new door state needs no edit", () => {
    expect(isDoorWall({ door: "ajar" as DoorState })).toBe(true);
  });

  it("is false without a door", () => {
    expect(isDoorWall({ door: null })).toBe(false);
    expect(isDoorWall({})).toBe(false);
    expect(isDoorWall(undefined)).toBe(false);
  });
});
