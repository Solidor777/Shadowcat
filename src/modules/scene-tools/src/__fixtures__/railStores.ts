import { type SceneTool } from "@shadowcat/render";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import { fakeSceneHost } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc } from "@shadowcat/core";

/** A scene bridge together with the tools its host was asked to activate. */
export interface CapturedScene {
  /** The bridge with an attached host. */
  scene: SceneInteractionBridge;
  /** Every tool passed to `setActiveTool`, in call order; `null` is a deactivation. */
  tools: (SceneTool | null)[];
}

/** Builds a bridge with an attached host that records every setActiveTool call.
 * @returns The bridge and the recorded tools.
 * @example
 * ```
 * const { scene, tools } = captureScene();
 * ```
 */
export function captureScene(): CapturedScene {
  const tools: (SceneTool | null)[] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ setActiveTool: (t) => tools.push(t) }));
  return { scene, tools };
}

/** Builds a DocumentStore seeded with one scene doc carrying `system`.
 * @param system - The scene's system body.
 * @returns The seeded store.
 * @example
 * ```
 * const docs = sceneStore({ snapToGrid: true });
 * ```
 */
export function sceneStore(system: Record<string, unknown> = {}): DocumentStore {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", system, "s1") }],
  });
  return docs;
}
