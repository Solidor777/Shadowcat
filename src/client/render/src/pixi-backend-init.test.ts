// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { AccessibilitySystem, Application, Container, extensions } from "pixi.js";
import { createPixiBackend } from "./pixi-backend";

const loadOrder: string[] = [];
// Wraps the real environment loader so a test can see when it runs relative to the unregistration.
vi.mock("pixi.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("pixi.js")>();
  return {
    ...original,
    loadEnvironmentExtensions: vi.fn(async (skip: boolean) => {
      loadOrder.push("load");
      await original.loadEnvironmentExtensions(skip);
    }),
  };
});

describe("createPixiBackend renderer options", () => {
  it("keeps the drawing buffer, so a canvas WebKit recomposites while the engine is idle still shows its last frame", async () => {
    const init = vi.spyOn(Application.prototype, "init").mockImplementation(async function (this: Application) {
      Object.assign(this, { stage: new Container(), ticker: { remove: () => undefined } });
    });
    await createPixiBackend({} as HTMLCanvasElement, { background: 0 });
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ preserveDrawingBuffer: true }));
    init.mockRestore();
  });

  it("unregisters Pixi's accessibility system after the environment load and before init, so no untranslated touch-activation button is inserted", async () => {
    const order: string[] = loadOrder;
    order.length = 0;
    const remove = vi.spyOn(extensions, "remove").mockImplementation(() => {
      order.push("remove");
      return extensions;
    });
    const init = vi.spyOn(Application.prototype, "init").mockImplementation(async function (this: Application) {
      order.push("init");
      Object.assign(this, { stage: new Container(), ticker: { remove: () => undefined } });
    });
    await createPixiBackend({} as HTMLCanvasElement, { background: 0 });
    expect(remove).toHaveBeenCalledWith(AccessibilitySystem);
    expect(order).toEqual(["load", "remove", "init"]);
    init.mockRestore();
    remove.mockRestore();
  });
});
