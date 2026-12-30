// Undo and redo at the agent door: a program takes back and repeats the changes of its own key.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildItemDoc } from "../../scene-docs";
import { startToolWorld, type ToolWorld } from "./support";

let w: ToolWorld;
beforeAll(async () => {
  w = await startToolWorld();
});
afterAll(() => w?.stop());

/** Makes an item with the program's key and returns its id. */
async function made(): Promise<string> {
  const item = buildItemDoc(w.world, "Rope", { weight: 1 });
  await w.create(item);
  return item.id;
}

describe("tool change_undo", () => {
  it("refuses: a key that has changed nothing", async () => {
    const refused = await w.agent.refuse("change_undo", {});
    expect(refused.reason).toBe("invalid");
  });

  it("does: takes back the key's newest change, also as a dry run", async () => {
    const id = await made();
    await w.agent.call("change_undo", { dry_run: true });
    expect(await w.read(id)).toBeDefined();
    await w.agent.call("change_undo", {});
    expect(await w.read(id)).toBeUndefined();
  });
});

describe("tool change_redo", () => {
  it("does: repeats what was taken back, also as a dry run", async () => {
    const id = await made();
    await w.agent.call("change_undo", {});
    await w.agent.call("change_redo", { dry_run: true });
    expect(await w.read(id)).toBeUndefined();
    await w.agent.call("change_redo", {});
    expect(await w.read(id)).toBeDefined();
  });

  it("refuses: after a new change there is nothing to repeat", async () => {
    await made();
    await w.agent.call("change_undo", {});
    await made();
    const refused = await w.agent.refuse("change_redo", {});
    expect(refused.reason).toBe("invalid");
  });
});
