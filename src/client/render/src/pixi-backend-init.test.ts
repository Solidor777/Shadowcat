// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { AccessibilitySystem, Application, Container, extensions } from "pixi.js";
import { createPixiBackend } from "./pixi-backend";

describe("createPixiBackend renderer options", () => {
  it("keeps the drawing buffer, so a canvas WebKit recomposites while the engine is idle still shows its last frame", async () => {
    const init = vi.spyOn(Application.prototype, "init").mockImplementation(async function (this: Application) {
      Object.assign(this, { stage: new Container(), ticker: { remove: () => undefined } });
    });
    await createPixiBackend({} as HTMLCanvasElement, { background: 0 });
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ preserveDrawingBuffer: true }));
    init.mockRestore();
  });

  it("unregisters Pixi's accessibility system before init, so no untranslated touch-activation button is inserted", async () => {
    const order: string[] = [];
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
    expect(order).toEqual(["remove", "init"]);
    init.mockRestore();
    remove.mockRestore();
  });
});
