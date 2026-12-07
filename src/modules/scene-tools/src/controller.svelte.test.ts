// @vitest-environment node
// Exercises plain controller state and pure functions: no component render and no DOM API
// use, so the package-default jsdom environment would be constructed per file and never
// touched.
import { test, expect, it } from "vitest";
import { DocumentStore, AssetResolver, type SceneToolMeta } from "@shadowcat/core";
import type { SceneTool } from "@shadowcat/render";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import { fakeSceneHost } from "@shadowcat/ui-kit/test";
import { ToolController, GM_ONLY_TOOLS, toolAllowed, type ToolContext, type ToolId } from "./controller.svelte";

const ev = {} as PointerEvent;

/** A controller over a bridge that records `setActiveTool`, plus the recording list. */
function makeController(role: ToolContext["role"] = "gm"): { controller: ToolController; tools: (SceneTool | null)[] } {
  const tools: (SceneTool | null)[] = [];
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({ setActiveTool: (t) => tools.push(t) }));
  const ctx: ToolContext = {
    scene: bridge,
    dispatchIntent: () => {},
    documents: new DocumentStore(),
    t: (k) => k,
    assets: new AssetResolver(),
    world: "w1",
    role,
    sendPing: () => {},
  };
  return { controller: new ToolController(ctx), tools };
}

function fakeMeta(id: string, clicks: Array<{ x: number; y: number }>): SceneToolMeta {
  return { id, icon: "i", labelKey: `tool.${id}`, onSceneClick: (x, y) => clicks.push({ x, y }) };
}

test("toggleContributed activates a contributed tool whose clicks forward the scene point", () => {
  const { controller, tools } = makeController();
  const clicks: Array<{ x: number; y: number }> = [];
  controller.toggleContributed(fakeMeta("fx", clicks));
  expect(controller.activeContributedId).toBe("fx");
  const tool = tools.at(-1);
  expect(tool).not.toBeNull();
  expect(tool!.onPointerDown({ x: 42, y: 7 }, ev)).toBe(true); // claims the gesture
  expect(clicks).toEqual([{ x: 42, y: 7 }]);
});

test("re-selecting the active contributed tool clears it back to camera", () => {
  const { controller, tools } = makeController();
  const meta = fakeMeta("fx", []);
  controller.toggleContributed(meta);
  controller.toggleContributed(meta);
  expect(controller.activeContributedId).toBeNull();
  expect(tools.at(-1)).toBeNull();
});

test("built-in and contributed activations are mutually exclusive in both directions", () => {
  const { controller, tools } = makeController();
  controller.toggleContributed(fakeMeta("fx", []));
  expect(controller.activeContributedId).toBe("fx");
  // A built-in toggle clears the contributed tool.
  controller.toggle("ping");
  expect(controller.activeContributedId).toBeNull();
  expect(controller.active).toBe("ping");
  // A contributed activation clears the built-in tool.
  controller.toggleContributed(fakeMeta("fx", []));
  expect(controller.active).toBeNull();
  expect(controller.activeContributedId).toBe("fx");
  expect(tools.at(-1)).not.toBeNull();
});

it.each(["gm", "player"] as const)("%s starts with the select tool", (role) => {
  const { controller, tools } = makeController(role);
  expect(controller.active).toBe("select");
  expect(tools).toHaveLength(1);
  expect(tools[0]).not.toBeNull();
});

test("toggling select while it is the start tool deactivates to the camera", () => {
  const { controller, tools } = makeController();
  controller.toggle("select");
  expect(controller.active).toBeNull();
  expect(tools.at(-1)).toBeNull();
});

const ALL_TOOL_IDS: ToolId[] = ["select", "place", "draw", "template", "measure", "ping", "wall", "region", "light", "levels", "grid"];

test("toolAllowed lets a GM use every tool and bars a player from exactly the GM-only set", () => {
  for (const id of ALL_TOOL_IDS) {
    expect(toolAllowed(id, "gm")).toBe(true);
    expect(toolAllowed(id, "player")).toBe(!GM_ONLY_TOOLS.has(id));
  }
  expect([...GM_ONLY_TOOLS].sort()).toEqual(["draw", "grid", "levels", "light", "place", "region", "template", "wall"]);
});

test("a GM's requestTool activates the tool and a repeat request leaves it active", () => {
  const { controller, tools } = makeController("gm");
  expect(controller.requestTool("wall")).toBe(true);
  expect(controller.active).toBe("wall");
  expect(tools.at(-1)).not.toBeNull();
  expect(controller.requestTool("wall")).toBe(true);
  expect(controller.active).toBe("wall");
});

test("a GM's requestTool turns the levels tool on, and a player's is refused with the active tool unchanged", () => {
  const gm = makeController("gm");
  expect(gm.controller.requestTool("levels")).toBe(true);
  expect(gm.controller.active).toBe("levels");
  const player = makeController("player");
  expect(player.controller.requestTool("levels")).toBe(false);
  expect(player.controller.active).toBe("select");
});

test("requestTool clears a contributed tool and the editing selection like toggle", () => {
  const { controller } = makeController("gm");
  controller.toggleContributed(fakeMeta("fx", []));
  controller.editingEntity = { kind: "light", id: "l1" };
  expect(controller.requestTool("ping")).toBe(true);
  expect(controller.activeContributedId).toBeNull();
  expect(controller.editingEntity).toBeNull();
});

test("a player's requestTool refuses every GM-only tool and leaves the active tool unchanged", () => {
  const { controller } = makeController("player");
  for (const id of GM_ONLY_TOOLS) {
    expect(controller.requestTool(id)).toBe(false);
    expect(controller.active).toBe("select");
  }
  expect(controller.requestTool("measure")).toBe(true);
  expect(controller.active).toBe("measure");
});

test("requestTool(\"grid\") activates the grid tool for a GM and refuses a player", () => {
  const gm = makeController("gm");
  expect(gm.controller.requestTool("grid")).toBe(true);
  expect(gm.controller.active).toBe("grid");
  const player = makeController("player");
  expect(player.controller.requestTool("grid")).toBe(false);
  expect(player.controller.active).toBe("select");
});

test("requestTool refuses an id that names no tool", () => {
  const { controller } = makeController("gm");
  expect(controller.requestTool("nope")).toBe(false);
  expect(controller.requestTool("toString")).toBe(false);
  expect(controller.active).toBe("select");
});
